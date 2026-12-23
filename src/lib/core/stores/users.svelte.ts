import type { User, AddUserRequest, EditUserRequest } from '#lib/core/api/types.js'
import { authAdapter } from '#lib/config/auth.js'
import { fetchWithStepUp } from '#lib/core/stores/stepup.svelte.js'
import { api } from './client.svelte'

let users = $state<User[]>([])
let loading = $state(false)
let totalPages = $state(0)
let currentPage = $state(1)
let fetchCtrl: AbortController | null = null

async function fetchUsers(accountId: number, page = 1, limit = 20, search?: string, isActive?: boolean) {
  fetchCtrl?.abort()
  const ctrl = fetchCtrl = new AbortController()
  loading = true
  try {
    const res = await api.users.list({ accountId, search, page, limit, isActive }, ctrl.signal)
    users = res.items
    totalPages = res.pagination?.totalPages ?? 0
    currentPage = res.pagination?.page ?? 1
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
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

async function getUser(id: number) {
  return api.users.get(id)
}

async function deactivateUser(id: number) {
  await api.users.deactivate(id)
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
