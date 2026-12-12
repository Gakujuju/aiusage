import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import Database from 'better-sqlite3'
import * as zlib from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, rmSync, unlinkSync, existsSync, mkdtempSync } from 'node:fs'
import type { ParseResult } from '@aiusage/core'
import { initializeDatabase } from '../../src/db/index.js'
import { newResultsOnly, readLogText, originalRolloutPath, isCompressedRollout, type StoredTurn } from '../../src/commands/codex-rollouts.js'

const testDir = join(tmpdir(), 'aiusage-compressed-rollout-test')

vi.mock('node:os', async () => {
  const actual = await vi.importActual('node:os')
  return { ...actual, homedir: () => join(tmpdir(), 'aiusage-compressed-rollout-test') }
})

const { runParse: runParseIn } = await import('../../src/commands/parse.js')

// ── fixtures ──────────────────────────────────────────────────────────────

const iso = (ms: number) => new Date(ms).toISOString()
const T0 = Date.parse('2026-11-22T12:00:00.000Z')

function meta(): string {
  return JSON.stringify({ timestamp: iso(T0), type: 'session_meta', payload: { id: 'abc', cwd: '/work/project' } })
}
function turnContext(): string {
  return JSON.stringify({ timestamp: iso(T0), type: 'turn_context', payload: { model: 'gpt-5' } })
}
function call(name: string, at: number): string {
  return JSON.stringify({ timestamp: iso(at), type: 'response_item', payload: { type: 'function_call', name } })
}
function tokens(at: number, input: number, output: number, cumulative: number): string {
  return JSON.stringify({
    timestamp: iso(at),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        last_token_usage: { input_tokens: input, output_tokens: output, cached_input_tokens: 0, total_tokens: input + output },
        total_token_usage: { input_tokens: cumulative, output_tokens: 0, total_tokens: cumulative },
      },
    },
  })
}
/** Something Codex might put in front of lines already read: it moves every offset after it. */
function filler(bytes: number): string {
  return JSON.stringify({ timestamp: iso(T0), type: 'event_msg', payload: { type: 'item_completed', note: 'x'.repeat(bytes) } })
}

const turnA = tokens(T0 + 1000, 100, 10, 110)
const turnB = tokens(T0 + 2000, 200, 20, 330)
const turnC = tokens(T0 + 3000, 300, 30, 660)

const zst = (text: string) => zlib.zstdCompressSync(Buffer.from(text))
const text = (lines: string[]) => lines.join('\n') + '\n'

// ── the matching rule ─────────────────────────────────────────────────────

function result(id: string, ts: number, input: number, toolCalls = 0): ParseResult {
  return {
    record: { id, ts, inputTokens: input, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } as ParseResult['record'] & object,
    toolCalls: Array.from({ length: toolCalls }, (_, i) => ({ id: `${id}-tc${i}`, recordId: id, name: 'x', ts, callIndex: i })),
  }
}
const stored = (id: string, ts: number, input: number): StoredTurn =>
  ({ id, ts, input_tokens: input, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0 })

describe('newResultsOnly', () => {
  it('keeps everything when the file has nothing stored', () => {
    const rs = [result('a', 1, 10), result('b', 2, 20)]
    expect(newResultsOnly(rs, [])).toEqual(rs)
  })

  it('drops a turn stored under the same id, with its tool calls', () => {
    expect(newResultsOnly([result('a', 1, 10, 2)], [stored('a', 1, 10)])).toEqual([])
  })

  it('drops a turn stored under another id: the same timestamp and tokens, its bytes moved', () => {
    expect(newResultsOnly([result('moved', 1, 10, 1)], [stored('old-offset', 1, 10)])).toEqual([])
  })

  it('keeps a turn that is genuinely new', () => {
    const fresh = result('c', 3, 30)
    expect(newResultsOnly([result('a', 1, 10), fresh], [stored('a', 1, 10)])).toEqual([fresh])
  })

  it('lets each stored row stand for one turn only', () => {
    // Two separate turns with the same numbers; the database has one of them.
    const second = result('n2', 5, 50)
    expect(newResultsOnly([result('n1', 5, 50), second], [stored('s1', 5, 50)])).toEqual([second])
  })

  it('matches ids before contents, so an unmoved turn never takes another turn\'s place', () => {
    // Stored: one turn, at its current offset. Read: a new turn with the same
    // numbers comes first in the file, then the stored one at its own id.
    const newcomer = result('new', 5, 50)
    expect(newResultsOnly([newcomer, result('same', 5, 50)], [stored('same', 5, 50)])).toEqual([newcomer])
  })

  it('lets results without a record through', () => {
    const orphan: ParseResult = { record: null, toolCalls: [{ id: 'o', recordId: null, name: 'x', ts: 1, callIndex: 0 }] }
    expect(newResultsOnly([orphan], [stored('a', 1, 10)])).toEqual([orphan])
  })
})

describe('paths', () => {
  it('knows a compressed rollout only for Codex', () => {
    expect(isCompressedRollout('codex', '/s/rollout-x.jsonl.zst')).toBe(true)
    expect(isCompressedRollout('codex', '/s/rollout-x.jsonl')).toBe(false)
    expect(isCompressedRollout('claude-code', '/s/rollout-x.jsonl.zst')).toBe(false)
  })

  it('files a compressed rollout under its .jsonl name', () => {
    expect(originalRolloutPath('/s/rollout-x.jsonl.zst')).toBe('/s/rollout-x.jsonl')
  })
})

// ── end to end, through runParse ──────────────────────────────────────────

describe('runParse over Codex rollouts, compressed or not', () => {
  const sessions = join(testDir, '.codex', 'sessions', '2026', '11', '22')
  const plain = join(sessions, 'rollout-2026-11-22T21-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001.jsonl')
  const packed = plain + '.zst'
  let db: Database.Database
  let home: string
  const runParse = (d: Database.Database) => runParseIn(d, 'codex', undefined, home)
  const rows = () => db.prepare("SELECT id, source_file, line_offset, session_id, input_tokens, cwd FROM records WHERE tool = 'codex' ORDER BY ts").all() as
    { id: string; source_file: string; line_offset: number; session_id: string; input_tokens: number; cwd: string }[]

  beforeEach(() => {
    rmSync(testDir, { recursive: true, force: true })
    mkdirSync(sessions, { recursive: true })
    home = mkdtempSync(join(tmpdir(), 'aiusage-parse-'))
    writeFileSync(join(home, 'state.json'), JSON.stringify({ deviceInstanceId: 'dev-1' }))
    writeFileSync(join(home, 'config.json'), JSON.stringify({ device: 'test' }))
    db = new Database(':memory:')
    initializeDatabase(db)
  })

  afterEach(() => {
    db.close()
    rmSync(testDir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('reads a rollout that only exists compressed, filed under its .jsonl name', async () => {
    writeFileSync(packed, zst(text([meta(), turnContext(), call('Read', T0 + 500), turnA, turnB])))
    const result = await runParse(db)
    expect(result.errors).toEqual([])
    const got = rows()
    expect(got.map((r) => r.input_tokens)).toEqual([100, 200])
    expect(new Set(got.map((r) => r.source_file))).toEqual(new Set([plain]))
    expect(got[0].session_id).toBe('2026-11-22T21-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001')
    expect(got[0].cwd).toBe('/work/project')
    expect((db.prepare('SELECT COUNT(*) n FROM tool_calls').get() as { n: number }).n).toBe(1)
  })

  it('gives a turn the id it had as .jsonl, when its bytes did not move', async () => {
    writeFileSync(plain, text([meta(), turnContext(), turnA, turnB]))
    await runParse(db)
    const before = rows().map((r) => r.id)
    expect(before).toHaveLength(2)

    // Codex compresses it: same bytes, new name, .jsonl gone.
    writeFileSync(packed, zst(text([meta(), turnContext(), turnA, turnB])))
    unlinkSync(plain)
    const second = await runParse(db)
    expect(second.parsedCount).toBe(0)
    expect(rows().map((r) => r.id)).toEqual(before)
  })

  it('does not file a turn twice when Codex put bytes in front of it before compressing', async () => {
    writeFileSync(plain, text([meta(), turnContext(), turnA, turnB]))
    await runParse(db)
    expect(rows()).toHaveLength(2)

    // What was measured on the hub: the same turns, further into the file.
    writeFileSync(packed, zst(text([meta(), filler(5000), turnContext(), filler(300), turnA, filler(700), turnB])))
    unlinkSync(plain)
    await runParse(db)
    expect(rows().map((r) => r.input_tokens)).toEqual([100, 200])
  })

  it('files a turn that was never read as .jsonl', async () => {
    writeFileSync(plain, text([meta(), turnContext(), turnA]))
    await runParse(db)

    writeFileSync(packed, zst(text([meta(), turnContext(), filler(400), turnA, turnB])))
    unlinkSync(plain)
    await runParse(db)
    expect(rows().map((r) => r.input_tokens)).toEqual([100, 200])
  })

  it('finds compressed rollouts in archived_sessions too, and only for Codex', async () => {
    const archived = join(testDir, '.codex', 'archived_sessions', '2026', '10', '01')
    mkdirSync(archived, { recursive: true })
    const old = join(archived, 'rollout-2026-10-01T09-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0002.jsonl.zst')
    writeFileSync(old, zst(text([meta(), turnContext(), turnA])))
    writeFileSync(packed, zst(text([meta(), turnContext(), turnB])))
    const { discoverLogFiles } = await import('../../src/discovery.js')
    const found = discoverLogFiles()
    expect(new Set(found.find((t) => t.tool === 'codex')?.paths)).toEqual(new Set([packed, old]))
    expect(found.filter((t) => t.tool !== 'codex').flatMap((t) => t.paths).filter((p) => p.endsWith('.zst'))).toEqual([])
  })

  it('reads every frame of a multi-frame rollout', async () => {
    writeFileSync(packed, Buffer.concat([
      zst(text([meta(), turnContext(), turnA])),
      zst(text([turnB])),
      zst(text([turnC])),
    ]))
    await runParse(db)
    expect(rows().map((r) => r.input_tokens)).toEqual([100, 200, 300])
  })

  it('reads an unchanged compressed rollout once', async () => {
    writeFileSync(packed, zst(text([meta(), turnContext(), turnA])))
    await runParse(db)
    db.prepare('DELETE FROM records').run()
    await runParse(db)
    expect(rows()).toHaveLength(0)
  })

  it('reports a damaged compressed rollout as an error and files nothing from it', async () => {
    const whole = zst(text([meta(), turnContext(), turnA, turnB]))
    writeFileSync(packed, whole.subarray(0, whole.length - 4))
    const result = await runParse(db)
    expect(result.errors.join('\n')).toMatch(/truncated|zstd/)
    expect(rows()).toHaveLength(0)
  })

  // ── plain .jsonl: the same rule, the same function ─────────────────────

  const toolCalls = () => (db.prepare('SELECT COUNT(*) n FROM tool_calls').get() as { n: number }).n

  it('does not file a turn twice when Codex moves it within a .jsonl, however often it is read', async () => {
    // What made the 47 pairs: the last turn moved further into the file,
    // the file's size changed, and the read resumed at the old offset.
    writeFileSync(plain, text([meta(), turnContext(), call('Read', T0 + 500), turnA, turnB]))
    await runParse(db)
    expect(rows()).toHaveLength(2)
    const calls = toolCalls()

    writeFileSync(plain, text([meta(), turnContext(), call('Read', T0 + 500), turnA, filler(900), turnB]))
    await runParse(db)
    await runParse(db)
    expect(rows().map((r) => r.input_tokens)).toEqual([100, 200])
    expect(toolCalls()).toBe(calls)
  })

  it('still files a turn appended to a .jsonl', async () => {
    writeFileSync(plain, text([meta(), turnContext(), turnA]))
    await runParse(db)
    writeFileSync(plain, text([meta(), turnContext(), turnA, turnB]))
    await runParse(db)
    expect(rows().map((r) => r.input_tokens)).toEqual([100, 200])
  })

  it('files a line that was half-written when it was first read', async () => {
    // Resuming from an offset lost this line for good: the offset was set
    // past the half, and the finished line began before it.
    writeFileSync(plain, text([meta(), turnContext(), turnA]) + turnB.slice(0, 40))
    await runParse(db)
    expect(rows()).toHaveLength(1)
    writeFileSync(plain, text([meta(), turnContext(), turnA, turnB]))
    await runParse(db)
    expect(rows().map((r) => r.input_tokens)).toEqual([100, 200])
  })

  it('does not read an unchanged .jsonl again', async () => {
    writeFileSync(plain, text([meta(), turnContext(), turnA]))
    await runParse(db)
    db.prepare('DELETE FROM records').run()
    await runParse(db)
    expect(rows()).toHaveLength(0)
  })

  it('does not rewrite a stored row when the file is read again', async () => {
    writeFileSync(plain, text([meta(), turnContext(), turnA]))
    await runParse(db)
    const before = db.prepare('SELECT id, ingested_at, updated_at FROM records').all()
    writeFileSync(plain, text([meta(), turnContext(), turnA, turnB]))
    await runParse(db)
    const after = db.prepare('SELECT id, ingested_at, updated_at FROM records').all() as Array<{ id: string }>
    expect(after.filter((r) => (before as Array<{ id: string }>).some((b) => b.id === r.id))).toEqual(before)
  })
})

describe('readLogText', () => {
  const dir = join(tmpdir(), 'aiusage-readlogtext-test')
  beforeEach(() => { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads the .jsonl while it exists, and the .zst once Codex has compressed it', () => {
    const p = join(dir, 'rollout-x.jsonl')
    writeFileSync(p, 'plain\n')
    expect(readLogText(p)).toBe('plain\n')
    writeFileSync(p + '.zst', zst('packed\n'))
    unlinkSync(p)
    expect(existsSync(p)).toBe(false)
    expect(readLogText(p)).toBe('packed\n')
  })
})
