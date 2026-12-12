/**
 * Codex rollouts after Codex has compressed them.
 *
 * What happens, measured on the hub (2026-12-12): a session is written as
 * plain rollout-<ts>-<id>.jsonl, and serve reads it as such. Later, in
 * batches at Codex start-up, each one is replaced by
 * rollout-<ts>-<id>.jsonl.zst and the .jsonl is removed. All 22 on the hub
 * were created at two moments, 2026-10-18 21:09 and 2026-12-05 18:54, weeks
 * after their sessions; their modified times kept the sessions' own. New
 * sessions are still read as .jsonl - nothing here changes that. What the
 * compression takes away is any later reading: a rebuild, a recalculation,
 * a machine that never saw the .jsonl.
 *
 * What makes reading them back harder than decompressing: Codex rewrites
 * rollouts in place. Measured, not inferred - on 2026-09-22 serve found the
 * last turn of an 08-27 session 115,499 bytes further into the file than it
 * had been on 08-31, the file's modified time unchanged, and filed it a
 * second time; the database holds both rows. Two sessions were rewritten
 * again between being read (11-20, 11-22) and being compressed (12-05): the
 * same single turn, more bytes in front of it. Who rewrites them and why
 * was not identified.
 *
 * Codex record ids are built from (device, source file, byte offset), so a
 * byte offset is only an identity for as long as nobody rewrites the file.
 * Hence the rules below, for every Codex rollout, compressed or not:
 *
 *  - it is read whole, every time it changes, and a turn the database
 *    already holds - by id, or failing that by the same timestamp and token
 *    counts in the same file - is not written again. A turn that is
 *    genuinely new is. One function decides this for both kinds of file;
 *  - a compressed rollout is filed under the name it had as .jsonl, so a
 *    turn whose bytes did not move gets its old id back.
 *
 * Resuming from a byte offset, which is what .jsonl did until 2026-12-12,
 * is what filed the same turn twice: 47 pairs on the hub. It also lost any
 * line caught half-written - the offset was set past it, and the finished
 * line began before the offset. Reading whole has neither problem.
 *
 * Not written again also means not rewritten: insertRecord is INSERT OR
 * REPLACE, which deletes the row first. The upstream project found that
 * this drops a row's tool calls and sync state (5d19e95), and this schema
 * has the same two cascading references (tool_calls, sync_record_state).
 * Skipping a turn that is already stored never goes near it.
 */
import { existsSync, readFileSync } from 'node:fs'
import type { ParseResult, Tool } from '@aiusage/core'
import { decompressZstdFrames } from './zstd-frames.js'

const SUFFIX = '.zst'

/*
 * Near V8's ceiling for a single string (about 512 MiB), which is what the
 * decoded text becomes; past it the conversion would fail anyway, only less
 * clearly. The largest rollout on the hub decodes to 52 MB.
 */
const MAX_DECODED_BYTES = 500 * 1024 * 1024

export function isCompressedRollout(tool: Tool | string, filePath: string): boolean {
  return tool === 'codex' && filePath.endsWith('.jsonl' + SUFFIX)
}

/** The name the rollout had before Codex compressed it: what its records are filed under. */
export function originalRolloutPath(filePath: string): string {
  return filePath.endsWith(SUFFIX) ? filePath.slice(0, -SUFFIX.length) : filePath
}

/** The decoded text of a compressed rollout, every frame of it. */
export function readCompressedRollout(filePath: string): string {
  return decompressZstdFrames(readFileSync(filePath), MAX_DECODED_BYTES).toString('utf8')
}

/**
 * Read a log by the path a record was filed under, wherever it lives now.
 *
 * For the code that goes back to a record's source file later - the model
 * and tool-call backfills. Those read source_file as stored, which for every
 * Codex row is a .jsonl that may since have become .jsonl.zst; they used to
 * fail on the missing file inside a try and move on, so the backfill simply
 * stopped happening for any compressed session.
 */
export function readLogText(sourceFile: string): string {
  if (!existsSync(sourceFile) && existsSync(sourceFile + SUFFIX)) {
    return readCompressedRollout(sourceFile + SUFFIX)
  }
  return readFileSync(sourceFile, 'utf-8')
}

/** A stored row, as much of it as it takes to recognise the same turn again. */
export interface StoredTurn {
  id: string
  ts: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
}

function turnKey(t: { ts: number; input: number; output: number; cacheRead: number; cacheWrite: number }): string {
  return `${t.ts}|${t.input}|${t.output}|${t.cacheRead}|${t.cacheWrite}`
}

/**
 * The results of reading one compressed rollout, less the turns the database
 * already holds for that file. A dropped record takes its tool calls with it:
 * they are stored already, under the row that was kept.
 *
 * Each stored row stands for one turn and is used at most once, so two
 * genuinely separate turns with the same numbers are both kept. Ids are
 * matched first and timestamps-with-tokens second, so a turn whose bytes
 * did not move is matched to its own row and never takes the place of
 * another turn's.
 *
 * Results without a record (Codex's orphan tool calls) pass through: their
 * ids are built from content, not position, so writing them again changes
 * nothing.
 */
export function newResultsOnly(results: ParseResult[], stored: StoredTurn[]): ParseResult[] {
  const storedIds = new Set(stored.map((s) => s.id))
  const unclaimed = new Map<string, number>()
  for (const s of stored) {
    const key = turnKey({ ts: s.ts, input: s.input_tokens, output: s.output_tokens, cacheRead: s.cache_read_tokens, cacheWrite: s.cache_write_tokens })
    unclaimed.set(key, (unclaimed.get(key) ?? 0) + 1)
  }
  const keyOf = (r: NonNullable<ParseResult['record']>) =>
    turnKey({ ts: r.ts, input: r.inputTokens, output: r.outputTokens, cacheRead: r.cacheReadTokens, cacheWrite: r.cacheWriteTokens })

  // First pass: a record with a stored id is that row. It claims its own turn.
  const known = new Set<ParseResult>()
  for (const result of results) {
    if (result.record && storedIds.has(result.record.id)) {
      known.add(result)
      const key = keyOf(result.record)
      const left = unclaimed.get(key) ?? 0
      if (left > 0) unclaimed.set(key, left - 1)
    }
  }
  // Second pass: what is left matches by timestamp and tokens, one row each.
  const out: ParseResult[] = []
  for (const result of results) {
    if (!result.record) { out.push(result); continue }
    if (known.has(result)) continue
    const key = keyOf(result.record)
    const left = unclaimed.get(key) ?? 0
    if (left > 0) { unclaimed.set(key, left - 1); continue }
    out.push(result)
  }
  return out
}
