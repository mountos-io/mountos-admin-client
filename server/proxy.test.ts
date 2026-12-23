import { describe, it, expect, beforeAll, vi } from 'vitest'

let mod: typeof import('./proxy')

const CREATE = '/api/v1/volumes/create'
const EDIT = '/api/v1/volumes/7/edit'

describe('user-role checks of a request body', () => {
  beforeAll(async () => {
    const seed = new Uint8Array(32).fill(7)
    process.env.MOUNTOS_SDK_SIGNING_KEY = 'mldsa44:' + Buffer.from(seed).toString('base64')
    process.env.DASHBOARD_USER_HMAC_KEY = 'k'.repeat(32)
    mod = await import('./proxy')
  })

  it.each([
    ['{"name":"v","retention":{"graceDays":0}}', 'retention.graceDays'],
    ['{"name":"v","Retention":{"GRACEDAYS":0}}', 'retention.graceDays'],
    ['{"name":"v","retention":{"graceDay\u017f":0}}', 'retention.graceDays'],
    ['{"name":"v","retention":{"graceDay\\u017f":0}}', 'retention.graceDays'],
    ['{"name":"v","re\u017ftrictByLiveVolume":true}', 'restrictByLiveVolume'],
    ['{"name":"v","quotaLimit":5}', 'quotaLimit'],
    ['{"name":"v","QuotaLimit":5}', 'quotaLimit'],
    ['{"name":"v","restrictByLiveVolume":null}', 'restrictByLiveVolume'],
  ])('refuses %s', (body, field) => {
    for (const [path, method] of [[CREATE, 'POST'], [EDIT, 'PUT']]) {
      expect(mod.checkUserRoleVolumeBody(path, method, body)).toEqual({ error: `field not permitted for this role: ${field}`, status: 403 })
    }
  })

  it('refuses a body with text after the object', () => {
    expect(mod.checkUserRoleVolumeBody(CREATE, 'POST', '{"name":"v","quotaLimit":5} x').status).toBe(400)
  })

  it('forwards only the value that it checked for a repeated key', () => {
    const { body } = mod.checkUserRoleVolumeBody(CREATE, 'POST', '{"retention":{"graceDays":0},"retention":{"dataDays":3}}')
    expect(body).toBe('{"retention":{"dataDays":3}}')
  })

  it('accepts the fields that a user can set', () => {
    const body = '{"name":"v","description":"quotaLimit","retention":{"dataDays":3,"forkGraceDays":2}}'
    expect(mod.checkUserRoleVolumeBody(CREATE, 'POST', body)).toEqual({ body })
    expect(mod.checkUserRoleVolumeBody(EDIT, 'PUT', body)).toEqual({ body })
    expect(mod.checkUserRoleVolumeBody('/api/v1/volumes/7/forks/create', 'POST', '{"quotaLimit":5}').error).toBeUndefined()
  })

  // No refused field has a k, so the Kelvin sign is tested on the fold.
  it('folds the letters that appserv folds, and no other', async () => {
    const { foldName } = await import('./request')
    expect(foldName('ABCxyz\u017f\u212a_-9')).toBe('abcxyzsk_-9')
    for (const name of ['\u0131', '\u0130', '\u00df', '\ufb01', '\u00c9']) expect(foldName(name)).toBe(name)
  })

  it('replaces another spelling of an injected field', () => {
    const out = mod.setBodyField('{"USERID":5,"expirySeconds":60}', 'userId', 9)
    expect(JSON.parse(out)).toEqual({ expirySeconds: 60, userId: 9 })
    expect(out).not.toMatch(/USERID/)
    expect(JSON.parse(mod.setBodyField(undefined, 'userId', 9))).toEqual({ userId: 9 })
  })
})

it('gives a clear text when appserv does not answer', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
  const res = await mod.proxy.request('/api/v1/regions/list')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(res.status).toBe(502)
  expect((await res.json() as { message: string }).message).toBe('The mountOS service does not answer. Try again in a moment.')
})
