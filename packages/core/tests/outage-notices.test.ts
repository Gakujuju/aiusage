import { describe, it, expect } from 'vitest'
import {
  outageNoticeWeek, formatElapsedJa, formatQuotaOutageMessage, formatSpokeSilentMessage,
  OUTAGE_RENOTIFY_MS, QUOTA_OUTAGE_NOTIFY_MS, SPOKE_SILENCE_NOTIFY_MS,
} from '../src/notification-rules.js'

const HOUR = 3600_000
const DAY = 24 * HOUR

describe('outageNoticeWeek', () => {
  it('is null until the condition has lasted long enough', () => {
    expect(outageNoticeWeek(0, SPOKE_SILENCE_NOTIFY_MS - 1, SPOKE_SILENCE_NOTIFY_MS)).toBeNull()
  })

  it('is 0 from then for a week, then 1, and so on', () => {
    expect(outageNoticeWeek(0, SPOKE_SILENCE_NOTIFY_MS, SPOKE_SILENCE_NOTIFY_MS)).toBe(0)
    expect(outageNoticeWeek(0, SPOKE_SILENCE_NOTIFY_MS + OUTAGE_RENOTIFY_MS - 1, SPOKE_SILENCE_NOTIFY_MS)).toBe(0)
    expect(outageNoticeWeek(0, SPOKE_SILENCE_NOTIFY_MS + OUTAGE_RENOTIFY_MS, SPOKE_SILENCE_NOTIFY_MS)).toBe(1)
  })

  it('uses the thresholds the instruction approved', () => {
    expect(SPOKE_SILENCE_NOTIFY_MS).toBe(14 * DAY)
    expect(QUOTA_OUTAGE_NOTIFY_MS).toBe(DAY)
    expect(OUTAGE_RENOTIFY_MS).toBe(7 * DAY)
  })

  it('is null for a start it cannot use', () => {
    expect(outageNoticeWeek(Number.NaN, 10 * DAY, DAY)).toBeNull()
  })
})

describe('formatElapsedJa', () => {
  it('speaks in days past two days, hours past one, minutes below', () => {
    expect(formatElapsedJa(37 * DAY + 5 * HOUR)).toBe('37日')
    expect(formatElapsedJa(26 * HOUR)).toBe('26時間')
    expect(formatElapsedJa(40 * 60_000)).toBe('40分')
  })
})

describe('formatSpokeSilentMessage', () => {
  const at = Date.parse('2026-11-05T12:30:00Z')
  it('does not number its notices: a late first notice would claim ones nobody received', () => {
    const first = formatSpokeSilentMessage({ spokeDevice: 'pc', lastHeartbeatAt: at, week: 0, now: at + 15 * DAY })
    const third = formatSpokeSilentMessage({ spokeDevice: 'pc', lastHeartbeatAt: at, week: 2, now: at + 29 * DAY })
    expect(first.body).not.toContain('回目')
    expect(third.body).not.toContain('回目')
    expect(third.body).toContain('週に1回')
  })
})

describe('formatQuotaOutageMessage', () => {
  it('names an unknown kind as it is rather than inventing a label', () => {
    const at = Date.parse('2026-09-26T01:20:00Z')
    const m = formatQuotaOutageMessage({ device: 'hub', tool: 'codex', kind: 'mystery', lastSuccessAt: at, week: 0, now: at + 2 * DAY })
    expect(m.body).toContain('mystery')
  })
})
