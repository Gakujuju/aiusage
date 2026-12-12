/**
 * Listen on an address that may not exist yet, and keep asking until it does.
 *
 * serve binds loopback first and then every other address in config.host -
 * on the hub, its tailnet address. At logon that address is usually not on
 * the machine yet: Tailscale is still coming up, and listen() fails with
 * EADDRNOTAVAIL. The old code reported that once and never tried again, so a
 * hub that booted before its VPN stayed unreachable on that address until
 * somebody restarted serve by hand. The log said so on every boot, correctly,
 * and nobody was reading it.
 *
 * Only EADDRNOTAVAIL is retried. It is the one failure that means "not yet";
 * anything else - the port taken on that address, no permission - is a state
 * waiting will not change, and is reported once as before.
 */

/** The slice of http.Server this needs, so a test can stand in for it. */
export interface ListenableServer {
  listen(port: number, host: string): unknown
  on(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown
  on(event: 'listening', listener: () => void): unknown
}

/*
 * Not measured. Thirty seconds was chosen because being wrong about it costs
 * little in either direction: shorter is one failed bind a little more often,
 * longer is a dashboard that becomes reachable a little later. There is no
 * ceiling and no backoff - Tailscale may be started an hour after logon, and
 * one cheap syscall every thirty seconds is not worth a schedule to reason
 * about.
 */
export const SECONDARY_RETRY_MS = 30_000

export interface SecondaryListenerOptions {
  server: ListenableServer
  host: string
  port: number
  /** Called once, when the address is finally bound. */
  onListening: (info: { attempts: number; waitedMs: number }) => void
  warn: (message: string) => void
  retryMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void }
  clearTimer?: (handle: unknown) => void
}

export function listenWithRetry(options: SecondaryListenerOptions): { stop: () => void } {
  const retryMs = options.retryMs ?? SECONDARY_RETRY_MS
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))

  let attempts = 0
  let firstFailureAt: number | null = null
  let timer: unknown = null
  let stopped = false

  const attempt = (): void => {
    if (stopped) return
    attempts++
    options.server.listen(options.port, options.host)
  }

  options.server.on('error', (error) => {
    if (stopped) return
    const where = `${options.host}:${options.port}`

    if (error.code !== 'EADDRNOTAVAIL') {
      options.warn(
        `[serve] could not listen on ${where} (${error.code ?? error.message}); ` +
        'the other addresses are unaffected',
      )
      return
    }

    /*
     * Said once, at the first failure, with what happens next.
     *
     * Not on every retry: at this interval that is 2,880 identical lines a
     * day on a machine whose VPN is simply off, and a line that is always
     * there is a line nobody reads. The end of the wait is announced by
     * onListening, which says how long it took.
     */
    if (firstFailureAt === null) {
      firstFailureAt = now()
      options.warn(
        `[serve] ${where} is not on this machine yet (EADDRNOTAVAIL) - usually the VPN still starting. ` +
        `Trying again every ${Math.round(retryMs / 1000)}s; the other addresses are unaffected`,
      )
    }
    const handle = setTimer(attempt, retryMs)
    // The retry must never be the thing keeping the process alive.
    handle.unref?.()
    timer = handle
  })

  options.server.on('listening', () => {
    timer = null
    options.onListening({ attempts, waitedMs: firstFailureAt === null ? 0 : now() - firstFailureAt })
  })

  attempt()

  return {
    stop: () => {
      stopped = true
      if (timer !== null) clearTimer(timer)
      timer = null
    },
  }
}
