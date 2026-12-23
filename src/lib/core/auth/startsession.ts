import { authAdapter } from '#lib/config/auth.js'
import { TokenAuthAdapter } from '#lib/core/auth/token.js'
import { takeSessionEnded } from '#lib/core/auth/sessionended.js'
import { userCache } from '#lib/core/stores/user-cache.svelte.js'

/**
 * Ends each sign-in way that succeeds. The tab can hold the tokens and the data of another user.
 * The old tokens go first, because a token wins over the new cookies. The stores are module state,
 * so only a full page load empties all of them.
 */
export function startSession(tokens?: { token: string; refreshToken?: string }) {
  if (authAdapter instanceof TokenAuthAdapter) {
    authAdapter.clearTokens()
    if (tokens) authAdapter.storeTokens(tokens.token, tokens.refreshToken)
  }
  takeSessionEnded()
  userCache.clear()
  window.location.replace('/')
}
