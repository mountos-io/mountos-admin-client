import { toUserInfo, type AuthAdapter, type UserInfo } from './adapter.js'
import type { Account } from '#lib/core/api/types.js'
import { ApiError } from '#lib/core/api/errors.js'

export interface TokenAuthConfig {
  loginUrl: string
  logoutUrl: string
  userEndpoint: string
  tokenKey?: string
  refreshKey?: string
}

export class TokenAuthAdapter implements AuthAdapter {
  private readonly tokenKey: string
  private readonly refreshKey: string
  private _bootstrapAccount: Account | null = null

  constructor(private config: TokenAuthConfig) {
    this.tokenKey = config.tokenKey ?? 'mountos_token'
    this.refreshKey = config.refreshKey ?? 'mountos_refresh'
  }

  isAuthenticated(): boolean {
    return !!sessionStorage.getItem(this.tokenKey)
  }

  storeTokens(token: string, refreshToken?: string) {
    sessionStorage.setItem(this.tokenKey, token)
    if (refreshToken) sessionStorage.setItem(this.refreshKey, refreshToken)
  }

  clearTokens() {
    sessionStorage.removeItem(this.tokenKey)
    sessionStorage.removeItem(this.refreshKey)
  }

  getBootstrapAccount(): Account | null {
    return this._bootstrapAccount
  }

  private cacheBootstrapData(data: Record<string, unknown>) {
    this._bootstrapAccount = (data.account as Account | undefined) ?? null
  }

  async signIn(): Promise<void> {
    window.location.href = this.config.loginUrl
  }

  async signOut(): Promise<void> {
    // The cookies can belong to the user of another tab, so the server needs the tokens of this one.
    const headers = { 'Content-Type': 'application/json', ...await this.getRequestHeaders() }
    const refreshToken = sessionStorage.getItem(this.refreshKey) ?? undefined
    this.clearTokens()
    this._bootstrapAccount = null
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify({ refreshToken }) })
      if (!res.ok) console.warn(`Logout request failed (${res.status})`)
    } catch (e) {
      console.warn('Logout request failed:', e)
    }
    window.location.href = this.config.logoutUrl
  }

  async getUser(): Promise<UserInfo | null> {
    if (!sessionStorage.getItem(this.tokenKey)) return this.bootstrapFromCookie()
    const user = await this.fetchUser()
    if (user) return user
    if (!await this.tryRefreshToken()) return null
    const renewed = await this.fetchUser()
    if (!renewed) this.clearTokens()
    return renewed
  }

  private async bootstrapFromCookie(): Promise<UserInfo | null> {
    const data = await this.readUser({ credentials: 'same-origin' })
    if (!data) return null
    if (data.token) this.storeTokens(data.token as string, data.refreshToken as string | undefined)
    return toUserInfo(data)
  }

  private async fetchUser(): Promise<UserInfo | null> {
    const data = await this.readUser({ headers: await this.getRequestHeaders() })
    return data && toUserInfo(data)
  }

  // Returns null on a 401 only. Any other failure throws, because the session can still be valid.
  private async readUser(init: RequestInit): Promise<Record<string, unknown> | null> {
    const res = await fetch(this.config.userEndpoint, init)
    if (res.status === 401) return null
    if (!res.ok) throw new ApiError(`session check failed (${res.status})`, res.status)
    const data = await res.json() as Record<string, unknown>
    this.cacheBootstrapData(data)
    return data
  }

  async getRequestHeaders(): Promise<Record<string, string>> {
    const token = sessionStorage.getItem(this.tokenKey)
    if (!token) return {}
    return { Authorization: `Bearer ${token}` }
  }

  // Returns false when the server refuses the session. Any other failure throws and keeps the
  // tokens, because the session can still be valid.
  async tryRefreshToken(): Promise<boolean> {
    const refreshToken = sessionStorage.getItem(this.refreshKey)
    if (!refreshToken) return false
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    })
    if (res.status === 401) {
      this.clearTokens()
      return false
    }
    const data = await res.json().catch(() => ({})) as { token?: string; refreshToken?: string; message?: string }
    if (!res.ok || !data.token) {
      throw new ApiError(data.message ?? `session refresh failed (${res.status})`, res.status)
    }
    this.storeTokens(data.token, data.refreshToken)
    return true
  }
}
