import type { User, AddUserRequest, EditUserRequest } from '#lib/core/api/types.js'
import { authAdapter } from '#lib/config/auth.js'
import { fetchWithStepUp } from '#lib/core/stores/stepup.svelte.js'
import { ApiError } from '#lib/core/api/errors.js'
import { api } from './client.svelte'
import { errorText } from '#lib/core/utils/message.js'

let users = $state<User[]>([])
let loading = $state(false)
let error = $state('')
let totalPages = $state(0)
let currentPage = $state(1)
let fetchCtrl: AbortController | null = null

async function fetchUsers(accountId: number, page = 1, limit = 20, search?: string, isActive?: boolean) {
  fetchCtrl?.abort()
  const ctrl = fetchCtrl = new AbortController()
  loading = true
  error = ''
  try {
    const res = await api.users.list({ accountId, search, page, limit, isActive }, ctrl.signal)
    users = res.items
    totalPages = res.pagination?.totalPages ?? 0
    currentPage = res.pagination?.page ?? 1
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    if (fetchCtrl === ctrl) error = errorText(e, 'Failed to load users')
    throw e
  } finally {
    if (fetchCtrl === ctrl) loading = false
  }
}

async function addUser(req: AddUserRequest) {
  return api.users.add(req)
}

async function editUser(id: number, req: EditUserRequest) {
  return api.users.edit(id, req)
}

const isNotFound = (e: unknown) => e instanceof ApiError && e.status === 404

// The service gives 404 for a deactivated user, but its list has the row.
async function getUser(id: number): Promise<User> {
  try {
    return await api.users.get(id)
  } catch (e) {
    const row = isNotFound(e) && users.find(u => u.id === id && !u.isActive)
    if (row) return row
    throw e
  }
}

/**
 * Returns the user after the deactivation. error is set when the user is inactive, but the service did not
 * delete all of its volume API keys. The caller can then send the deactivation again. Throws when the user
 * is still active or its state is not known.
 */
async function deactivateUser(user: User): Promise<{ user: User; error?: string }> {
  const inactive = { ...user, isActive: false }
  try {
    await api.users.deactivate(user.id)
    return { user: inactive }
  } catch (e) {
    if ((e as Error).name === 'StepUpCancelledError') throw e
    const active = user.isActive && await api.users.get(user.id).then(u => u.isActive, (err: unknown) => !isNotFound(err))
    if (active) throw e
    return { user: inactive, error: e instanceof Error ? e.message : 'The deactivation is not complete' }
  }
}

let searchCtrl: AbortController | null = null

async function searchUsers(accountId: number, search: string, signal?: AbortSignal): Promise<User[]> {
  searchCtrl?.abort()
  const ctrl = searchCtrl = new AbortController()
  if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true })
  try {
    const res = await api.users.list({ accountId, search, limit: 20 }, ctrl.signal)
    return res.items
  } catch (e) {
    if ((e as Error).name === 'AbortError') return []
    throw e
  }
}

// Raw fetch; targets auth-layer endpoint, not the /api/v1/* proxy
const revokeAdminSessions = (target: { username: string; userId: number } | { email: string }) =>
  postAuth('/api/auth/revoke-user', target, 'Failed to revoke sessions')

// Also ends the sessions of the admin.
const removeAdminPasskeys = (target: { username: string } | { email: string }) =>
  postAuth('/api/auth/remove-passkeys', target, 'Failed to remove passkeys')

async function postAuth(path: string, target: object, failure: string) {
  const res = await fetchWithStepUp(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...await authAdapter.getRequestHeaders() },
    body: JSON.stringify(target),
    credentials: 'include',
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as Record<string, string>
    throw new Error(data.message ?? failure)
  }
  return res.json()
}

export function useUsers() {
  return {
    get users() { return users },
    get loading() { return loading },
    get error() { return error },
    get totalPages() { return totalPages },
    get currentPage() { return currentPage },
    fetchUsers,
    searchUsers,
    addUser,
    editUser,
    getUser,
    deactivateUser,
    revokeAdminSessions,
    removeAdminPasskeys,
  }
}
