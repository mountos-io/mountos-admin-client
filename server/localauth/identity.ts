import type { AdminUser } from '../types'
import type { PortalUser } from './types'

// The session username of a portal user. It keys refresh-token tracking and revocation only. It
// is not an appserv login name. A fixed-length value from the user id keeps the token small for
// any email length.
export const portalUsername = (user: PortalUser) => `local:${user.id}`

export function portalUserToAdmin(user: PortalUser): AdminUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    username: portalUsername(user),
    accountId: user.accountId ?? undefined,
    userId: user.appservUserId ?? undefined,
  }
}
