import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import Database from 'better-sqlite3'
import { initializeDatabase } from '../../src/db/index.js'
import { recordHeartbeat } from '../../src/db/heartbeats.js'
import { recordQuotaSnapshot } from '../../src/db/quota-history.js'
import { notifyQuotaOutages, notifySilentSpokes } from '../../src/notify/enqueue.js'
import type { QuotaResult } from '../../src/quota.js'
import type { NotificationRulesConfig } from '@aiusage/core'

/**
 * Two things that go on for days without anybody noticing: a spoke that has
 * stopped reporting, and a quota that has stopped being readable. Both get
 * one message once they have lasted long enough, one more each week while
 * they last, and none after they end.
 */

const HOUR = 3600_000
const DAY = 24 * HOUR
const HUB_ID = 'hub-instance'
const CONFIG: NotificationRulesConfig = { enabled: true }
const T0 = Date.parse('2026-11-05T12:30:00Z')

let db: Database.Database
beforeEach(() => { db = new Database(':memory:'); initializeDatabase(db) })
afterEach(() => db.close())

const ctx = (now: number, config: NotificationRulesConfig = CONFIG) =>
  ({ db, config, isNotifier: true, deviceInstanceId: HUB_ID, device: 'hub', now })

const rows = (eventType: string) => db.prepare(
  'SELECT dedupe_key, title, body FROM notifications WHERE event_type = ? ORDER BY created_at, dedupe_key',
).all(eventType) as Array<{ dedupe_key: string; title: string; body: string }>

function beat(id: string, device: string, at: number) {
  recordHeartbeat(db, { deviceInstanceId: id, device, lastHeartbeatAt: at, lastRecordsSent: 0, lastParseOkAt: at, commit: null, commitTime: null })
}

describe('notifySilentSpokes', () => {
  it('says nothing for 14 days, then once', () => {
    beat('spoke-a', 'work-pc', T0)
    expect(notifySilentSpokes(ctx(T0 + 14 * DAY - HOUR))).toBe(0)
    expect(notifySilentSpokes(ctx(T0 + 14 * DAY + HOUR))).toBe(1)
    expect(notifySilentSpokes(ctx(T0 + 14 * DAY + 2 * HOUR))).toBe(0)
    expect(rows('spoke_silent')).toHaveLength(1)
  })

  it('says it again each week while the silence lasts, and stops when a heartbeat arrives', () => {
    beat('spoke-a', 'work-pc', T0)
    notifySilentSpokes(ctx(T0 + 15 * DAY))
    notifySilentSpokes(ctx(T0 + 20 * DAY))
    notifySilentSpokes(ctx(T0 + 22 * DAY))
    expect(rows('spoke_silent')).toHaveLength(2)

    beat('spoke-a', 'work-pc', T0 + 23 * DAY)
    expect(notifySilentSpokes(ctx(T0 + 30 * DAY))).toBe(0)
    expect(rows('spoke_silent')).toHaveLength(2)
  })

  it('first noticed late, sends this week\'s message only - no backlog', () => {
    beat('spoke-a', 'work-pc', T0)
    expect(notifySilentSpokes(ctx(T0 + 37 * DAY))).toBe(1)
    expect(rows('spoke_silent').map((r) => r.dedupe_key)).toEqual([`spokesilent:spoke-a:${T0}:w3`])
  })

  it('waits longer for a machine given more room in hubSilenceHours, never less', () => {
    beat('spoke-long', 'laptop', T0)
    beat('spoke-short', 'tablet', T0)
    const silenceHours = { 'spoke-long': 30 * 24, 'spoke-short': 24 }
    notifySilentSpokes(ctx(T0 + 20 * DAY), { silenceHours })
    expect(rows('spoke_silent').map((r) => r.dedupe_key)).toEqual([`spokesilent:spoke-short:${T0}:w0`])
    notifySilentSpokes(ctx(T0 + 31 * DAY), { silenceHours })
    expect(rows('spoke_silent').map((r) => r.dedupe_key)).toContain(`spokesilent:spoke-long:${T0}:w0`)
  })

  it('never reports the hub itself, nor a machine that has never sent a heartbeat', () => {
    beat(HUB_ID, 'hub', T0)
    expect(notifySilentSpokes(ctx(T0 + 60 * DAY))).toBe(0)
  })

  it('says the machine is quiet, and since when - never that it is broken', () => {
    beat('spoke-a', 'work-pc', T0)
    notifySilentSpokes(ctx(T0 + 37 * DAY))
    const [{ title, body }] = rows('spoke_silent')
    expect(title).toContain('work-pc')
    expect(title).toContain('37日間')
    const last = new Date(T0)
    expect(body).toContain(`${last.getMonth() + 1}/${last.getDate()}`)
    expect(`${title}\n${body}`).not.toMatch(/壊れ|故障|停止しました|エラー/)
  })

  it('does nothing while notifications are off', () => {
    beat('spoke-a', 'work-pc', T0)
    expect(notifySilentSpokes(ctx(T0 + 30 * DAY, { enabled: false }))).toBe(0)
  })
})

function ok(tool: string, at: number): QuotaResult {
  return { tool, credentialStatus: 'valid', credentialMessage: null, success: true, tiers: [{ name: 'five_hour', utilization: 10, resetsAt: null }], error: null, queriedAt: at }
}
function failing(tool: string, at: number, kind: 'network' | 'auth'): QuotaResult {
  return kind === 'auth'
    ? { tool, credentialStatus: 'expired', credentialMessage: 'signed out', success: false, tiers: [], error: null, queriedAt: at }
    : { tool, credentialStatus: 'valid', credentialMessage: null, success: false, tiers: [], error: 'Network error', queriedAt: at }
}
function round(at: number, results: QuotaResult[]) {
  recordQuotaSnapshot(db, results, { device: 'hub', deviceInstanceId: HUB_ID, now: at })
  return notifyQuotaOutages(ctx(at))
}

describe('notifyQuotaOutages', () => {
  it('says nothing for a day of failures, then once, whatever the kind', () => {
    round(T0, [ok('claude-code', T0), ok('codex', T0)])
    expect(round(T0 + 23 * HOUR, [failing('claude-code', T0 + 23 * HOUR, 'network'), failing('codex', T0 + 23 * HOUR, 'auth')])).toBe(0)
    expect(round(T0 + 25 * HOUR, [failing('claude-code', T0 + 25 * HOUR, 'network'), failing('codex', T0 + 25 * HOUR, 'auth')])).toBe(2)
    expect(round(T0 + 26 * HOUR, [failing('claude-code', T0 + 26 * HOUR, 'network'), failing('codex', T0 + 26 * HOUR, 'auth')])).toBe(0)
    expect(rows('quota_outage')).toHaveLength(2)
  })

  it('says it again a week later, and stops on the first good read', () => {
    round(T0, [ok('claude-code', T0)])
    round(T0 + 2 * DAY, [failing('claude-code', T0 + 2 * DAY, 'auth')])
    round(T0 + 8 * DAY + HOUR, [failing('claude-code', T0 + 8 * DAY + HOUR, 'auth')])
    expect(rows('quota_outage')).toHaveLength(2)
    round(T0 + 9 * DAY, [ok('claude-code', T0 + 9 * DAY)])
    expect(round(T0 + 30 * DAY, [ok('claude-code', T0 + 30 * DAY)])).toBe(0)
    expect(rows('quota_outage')).toHaveLength(2)
  })

  it('dates the outage from the last success, and names the kind', () => {
    round(T0, [ok('claude-code', T0)])
    round(T0 + 77 * DAY, [failing('claude-code', T0 + 77 * DAY, 'auth')])
    const [{ title, body, dedupe_key }] = rows('quota_outage')
    expect(dedupe_key).toBe(`quotaoutage:claude-code:${T0}:w10`)
    expect(title).toContain('77日間')
    expect(body).toContain('資格情報')
    expect(body).toContain('/login')
  })

  it('gives the login advice only when the credential is the problem', () => {
    round(T0, [ok('claude-code', T0)])
    round(T0 + 2 * DAY, [failing('claude-code', T0 + 2 * DAY, 'network')])
    const [{ body }] = rows('quota_outage')
    expect(body).toContain('通信')
    expect(body).not.toContain('/login')
  })

  it('stops once the tool answers again, even if a tier it no longer reports keeps its old failure', () => {
    // The hub after /login: three tiers came back, two tiers the API had
    // stopped sending stayed "auth since 9/27", and counting failed rows
    // alone announced the outage as still going.
    const withOld: QuotaResult = { ...ok('claude-code', T0), tiers: [
      { name: 'five_hour', utilization: 10, resetsAt: null },
      { name: 'retired_tier', utilization: 5, resetsAt: null },
    ] }
    round(T0, [withOld])
    round(T0 + 76 * DAY, [failing('claude-code', T0 + 76 * DAY, 'auth')])
    expect(rows('quota_outage')).toHaveLength(1)

    round(T0 + 76 * DAY + HOUR, [ok('claude-code', T0 + 76 * DAY + HOUR)])
    const stale = db.prepare("SELECT last_error_kind FROM quota_current WHERE tier = 'retired_tier'").get() as { last_error_kind: string }
    expect(stale.last_error_kind).toBe('auth')
    expect(notifyQuotaOutages(ctx(T0 + 90 * DAY))).toBe(0)
    expect(rows('quota_outage')).toHaveLength(1)
  })

  it('says nothing for a tool that has never answered here: there is no date to count from', () => {
    expect(round(T0 + 5 * DAY, [failing('claude-code', T0 + 5 * DAY, 'network')])).toBe(0)
  })
})
