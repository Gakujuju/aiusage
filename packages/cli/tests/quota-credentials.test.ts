import { describe, it, expect } from 'vitest'
import { classifyQuotaError } from '@aiusage/core'
import { parseClaudeCredJson } from '../src/quota.js'

/*
 * What a Claude Code credentials file says, and what this reader takes it to
 * mean.
 *
 * The case that matters is the third one. On 2026-09-27 the hub's sign-in
 * lapsed and Claude Code blanked the two token fields, leaving the rest of
 * the entry in place. That was read as a file that could not be parsed, which
 * classifies as 'parse', which is not the kind the credential notification
 * fires on - so the quota fetch failed 20,699 times in a row, every five
 * minutes for 77 days, and nobody was told. The notification existed the
 * whole time.
 */
const HOUR = 3_600_000

function file(oauth: Record<string, unknown> | undefined, key = 'claudeAiOauth'): string {
  return JSON.stringify(oauth === undefined ? {} : { [key]: oauth })
}

describe('parseClaudeCredJson', () => {
  it('accepts a live token', () => {
    const r = parseClaudeCredJson(file({ accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + HOUR }))
    expect(r).toEqual({ token: 'tok', status: 'valid', message: null })
  })

  it('reports an access token past its expiry as expired, and still hands it over', () => {
    // The caller tries it anyway: the clock in the file is not the server's.
    const r = parseClaudeCredJson(file({ accessToken: 'tok', expiresAt: Date.now() - HOUR }))
    expect(r.status).toBe('expired')
    expect(r.token).toBe('tok')
  })

  it('reads blanked tokens as signed out - expired, not unparseable', () => {
    // The file exactly as the hub had it, values aside.
    const r = parseClaudeCredJson(file({
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      refreshTokenExpiresAt: Date.parse('2026-09-26T16:20:24.886Z'),
      scopes: ['a', 'b'],
      subscriptionType: 'max',
      rateLimitTier: 'default_claude_max_5x',
    }))
    expect(r.status).toBe('expired')
    expect(r.token).toBeNull()
    expect(r.message).toContain('signed out')
    // What to do about it, in the message itself.
    expect(r.message).toContain('/login')
    // And since when - the file knows. The exact day depends on the machine's
    // time zone (the 26th or the 27th), so only its shape is pinned.
    expect(r.message).toMatch(/lapsed on 2026-09-2[67]/)
  })

  it('does not claim a date the file does not have, or one still in the future', () => {
    const none = parseClaudeCredJson(file({ accessToken: '', refreshToken: '' }))
    expect(none.status).toBe('expired')
    expect(none.message).not.toContain('lapsed on')

    const future = parseClaudeCredJson(file({ accessToken: '', refreshTokenExpiresAt: Date.now() + 24 * HOUR }))
    expect(future.message).not.toContain('lapsed on')
  })

  it('keeps parse_error for a layout it genuinely does not know', () => {
    // No accessToken field at all is not a sign-out; it is a file this
    // version cannot read, and saying "sign in again" would send someone to
    // fix the wrong thing.
    expect(parseClaudeCredJson(file({ refreshToken: 'ref' })).status).toBe('parse_error')
    expect(parseClaudeCredJson(file({ accessToken: 42 })).status).toBe('parse_error')
    expect(parseClaudeCredJson(file(undefined)).status).toBe('parse_error')
    expect(parseClaudeCredJson('{ not json').status).toBe('parse_error')
  })

  it('still reads the older key name', () => {
    expect(parseClaudeCredJson(file({ accessToken: 'tok' }, 'claude.ai_oauth')).status).toBe('valid')
  })
})

describe('a signed-out credential reaches the notifier', () => {
  it('classifies as auth, which is the only kind the credential notification fires on', () => {
    const cred = parseClaudeCredJson(file({ accessToken: '', refreshToken: '', expiresAt: 0 }))
    // The shape queryClaudeCodeQuota builds from it (expiredError).
    const result = {
      tool: 'claude-code',
      credentialStatus: cred.status,
      credentialMessage: cred.message,
      success: false,
      tiers: [],
      error: cred.message,
      queriedAt: Date.now(),
    }
    expect(classifyQuotaError(result)).toBe('auth')
  })

  it('and the old reading would not have', () => {
    // Pinned so the reason for the change stays next to the change.
    expect(classifyQuotaError({ success: false, credentialStatus: 'parse_error', error: 'accessToken is empty or missing' })).toBe('parse')
  })
})
