import { afterEach, expect, it, vi } from 'vitest'
import { useStepUp } from '#lib/core/stores/stepup.svelte.js'
import { localAuthApi } from './localauth'

afterEach(() => { vi.unstubAllGlobals() })

it.each([
  ['switchAdminRole', () => localAuthApi.switchAdminRole({ email: 'e', role: 'l2admin' })],
  ['inviteAdmin', () => localAuthApi.inviteAdmin({ email: 'e', name: 'n', role: 'l2admin' })],
])('%s sends the request again with the token of the step-up', async (_, send) => {
  const fetchMock = vi.fn(async (_path: string, init: RequestInit) => new Headers(init.headers).get('X-StepUp-Token') === 't'
    ? new Response('{"status":"ok"}')
    : new Response('{"status":"step-up-required"}', { status: 403 }))
  vi.stubGlobal('fetch', fetchMock)
  const answer = send()
  await vi.waitFor(() => expect(useStepUp().request).not.toBeNull())
  useStepUp().complete('t')
  expect(await answer).toEqual({ status: 'ok' })
  const [first, second] = fetchMock.mock.calls
  expect([second[0], second[1].body]).toEqual([first[0], first[1].body])
})

it('a rotation of the authenticator replaces the tokens of the tab', async () => {
  sessionStorage.setItem('mountos_token', 'old')
  vi.stubGlobal('fetch', async () => new Response('{"status":"ok","backupCodes":["a"],"token":"new","refreshToken":"r"}'))
  await localAuthApi.totpEnrollVerify('123456')
  expect([sessionStorage.getItem('mountos_token'), sessionStorage.getItem('mountos_refresh')]).toEqual(['new', 'r'])
  sessionStorage.clear()
})
