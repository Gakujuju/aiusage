import { describe, it, expect } from 'vitest'
import * as zlib from 'node:zlib'
import { decompressZstdFrames } from '../../src/commands/zstd-frames.js'

const LIMIT = 1024 * 1024
const frame = (text: string) => zlib.zstdCompressSync(Buffer.from(text))
function skippable(payload: Buffer): Buffer {
  const header = Buffer.alloc(8)
  header.writeUInt32LE(0x184d2a53, 0)
  header.writeUInt32LE(payload.length, 4)
  return Buffer.concat([header, payload])
}

describe('decompressZstdFrames', () => {
  it('returns one frame as zlib does', () => {
    expect(decompressZstdFrames(frame('a\nb\n'), LIMIT).toString()).toBe('a\nb\n')
  })

  it('returns every frame of a concatenated stream, in order', () => {
    const data = Buffer.concat([frame('first\n'), frame('second\n'), frame('third\n')])
    expect(decompressZstdFrames(data, LIMIT).toString()).toBe('first\nsecond\nthird\n')
  })

  it('steps over skippable frames, wherever they are', () => {
    const data = Buffer.concat([skippable(Buffer.from('meta')), frame('x\n'), skippable(Buffer.alloc(0)), frame('y\n')])
    expect(decompressZstdFrames(data, LIMIT).toString()).toBe('x\ny\n')
  })

  it('refuses a stream cut short inside a later frame, rather than returning the earlier ones', () => {
    const second = frame('second line that will be cut\n')
    const data = Buffer.concat([frame('first\n'), second.subarray(0, second.length - 3)])
    expect(() => decompressZstdFrames(data, LIMIT)).toThrow(/truncated/)
  })

  it('refuses bytes that are not zstd', () => {
    expect(() => decompressZstdFrames(Buffer.from('{"plain":"json"}\n'), LIMIT)).toThrow(/magic/)
  })

  it('refuses a stream of nothing but skippable frames', () => {
    expect(() => decompressZstdFrames(skippable(Buffer.from('meta')), LIMIT)).toThrow(/no standard frame/)
  })

  it('stops at the output limit across frames, not per frame', () => {
    const data = Buffer.concat([frame('a'.repeat(600)), frame('b'.repeat(600))])
    expect(() => decompressZstdFrames(data, 1000)).toThrow()
    expect(decompressZstdFrames(data, 1200).length).toBe(1200)
  })
})
