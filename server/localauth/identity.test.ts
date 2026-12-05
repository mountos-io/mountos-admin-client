import { describe, expect, it } from 'vitest'
import { portalSessionKeys, portalUserToAdmin } from './identity'
import type { PortalUser } from './types'

const user = { id: 'u1', email: 'a@example.com', name: 'A', role: 'admin' } as PortalUser

describe('portalSessionKeys', () => {
  it('covers the session username and the email', () => {
    expect(portalSessionKeys(user)).toEqual([portalUserToAdmin(user).username, 'a@example.com'])
    expect(portalUserToAdmin(user).username).toBe('local:u1')
  })
})
