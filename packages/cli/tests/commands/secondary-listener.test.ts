import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { listenWithRetry, SECONDARY_RETRY_MS } from '../../src/commands/secondary-listener.js'

/*
 * A server whose address is "not there yet" for the first N attempts.
 * Stands in for http.Server bound to a tailnet address before Tailscale has
 * brought it up, which cannot be staged for real in a test.
 */
function fakeServer(failures: Array<string | null>) {
  const emitter = new EventEmitter()
  const calls: Array<{ port: number; host: string }> = []
  return {
    calls,
    on: emitter.on.bind(emitter) as any,
    listen(port: number, host: string) {
      calls.push({ port, host })
      const outcome = failures.length > 0 ? failures.shift() : null
      queueMicrotask(() => {
        if (outcome) emitter.emit('error', Object.assign(new Error(outcome), { code: outcome }))
        else emitter.emit('listening')
      })
    },
  }
}

/** Timers the test fires by hand, so no real waiting and no fake-timer setup. */
function manualTimers() {
  const pending: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  return {
    pending,
    setTimer: (fn: () => void, ms: number) => {
      const entry = { fn, ms, cleared: false }
      pending.push(entry)
      return Object.assign(entry, { unref: vi.fn() })
    },
    clearTimer: (handle: unknown) => { (handle as { cleared: boolean }).cleared = true },
    async fireNext() {
      const next = pending.shift()
      if (next && !next.cleared) next.fn()
      await Promise.resolve()
      await Promise.resolve()
    },
  }
}

const flush = async () => { await Promise.resolve(); await Promise.resolve() }

describe('listenWithRetry', () => {
  it('binds at once when the address is there, and says nothing', async () => {
    const server = fakeServer([])
    const warn = vi.fn()
    const onListening = vi.fn()
    listenWithRetry({ server, host: '10.0.0.1', port: 3847, onListening, warn, ...manualTimers() })
    await flush()

    expect(server.calls).toEqual([{ port: 3847, host: '10.0.0.1' }])
    expect(onListening).toHaveBeenCalledWith({ attempts: 1, waitedMs: 0 })
    expect(warn).not.toHaveBeenCalled()
  })

  it('keeps trying while the address is not on the machine, and binds when it appears', async () => {
    // This is the hub at logon: three attempts before Tailscale has an IP.
    const server = fakeServer(['EADDRNOTAVAIL', 'EADDRNOTAVAIL', 'EADDRNOTAVAIL'])
    const timers = manualTimers()
    const warn = vi.fn()
    const onListening = vi.fn()
    let clock = 1_000
    listenWithRetry({ server, host: '10.0.0.1', port: 3847, onListening, warn, now: () => clock, ...timers })
    await flush()

    expect(onListening).not.toHaveBeenCalled()
    expect(timers.pending).toHaveLength(1)
    expect(timers.pending[0].ms).toBe(SECONDARY_RETRY_MS)

    for (let i = 0; i < 3; i++) { clock += SECONDARY_RETRY_MS; await timers.fireNext() }

    expect(server.calls).toHaveLength(4)
    expect(onListening).toHaveBeenCalledTimes(1)
    expect(onListening).toHaveBeenCalledWith({ attempts: 4, waitedMs: 3 * SECONDARY_RETRY_MS })
  })

  it('warns once for the whole wait, not once per attempt', async () => {
    // A line on every retry is 2,880 a day on a machine whose VPN is off.
    const server = fakeServer(Array(10).fill('EADDRNOTAVAIL'))
    const timers = manualTimers()
    const warn = vi.fn()
    listenWithRetry({ server, host: '10.0.0.1', port: 3847, onListening: vi.fn(), warn, ...timers })
    await flush()
    for (let i = 0; i < 9; i++) await timers.fireNext()

    expect(server.calls).toHaveLength(10)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('EADDRNOTAVAIL')
    expect(warn.mock.calls[0][0]).toContain('Trying again every 30s')
  })

  it('does not retry a failure that waiting will not change', async () => {
    const server = fakeServer(['EADDRINUSE'])
    const timers = manualTimers()
    const warn = vi.fn()
    listenWithRetry({ server, host: '10.0.0.1', port: 3847, onListening: vi.fn(), warn, ...timers })
    await flush()

    expect(timers.pending).toHaveLength(0)
    expect(server.calls).toHaveLength(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('EADDRINUSE')
  })

  it('stops asking when told to', async () => {
    const server = fakeServer(['EADDRNOTAVAIL', 'EADDRNOTAVAIL'])
    const timers = manualTimers()
    const handle = listenWithRetry({ server, host: '10.0.0.1', port: 3847, onListening: vi.fn(), warn: vi.fn(), ...timers })
    await flush()
    const scheduled = timers.pending[0]

    handle.stop()
    expect(scheduled.cleared).toBe(true)
    await timers.fireNext()
    expect(server.calls).toHaveLength(1)
  })

  it('never keeps the process alive for the sake of a retry', async () => {
    const server = fakeServer(['EADDRNOTAVAIL'])
    const timers = manualTimers()
    listenWithRetry({ server, host: '10.0.0.1', port: 3847, onListening: vi.fn(), warn: vi.fn(), ...timers })
    await flush()
    expect((timers.pending[0] as any).unref).toHaveBeenCalled()
  })
})
