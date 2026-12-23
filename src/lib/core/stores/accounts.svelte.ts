import type { Account, CreateAccountRequest, EditAccountRequest, UpdateAccountQuotaRequest } from '#lib/core/api/types.js'
import { api } from './client.svelte'
import { errorText } from '#lib/core/utils/message.js'

let accounts = $state<Account[]>([])
let selectedAccountId = $state<number | null>(null)
let loading = $state(false)
let error = $state('')
let totalPages = $state(0)
let currentPage = $state(1)
let fetchCtrl: AbortController | null = null

const selectedAccount = $derived(accounts.find(a => a.id === selectedAccountId) ?? null)

async function fetchAccounts({ page = 1, limit = 20, isActive }: { page?: number; limit?: number; isActive?: boolean } = {}) {
  fetchCtrl?.abort()
  const ctrl = fetchCtrl = new AbortController()
  loading = true
  error = ''
  try {
    const res = await api.accounts.list({ page, limit, isActive }, ctrl.signal)
    accounts = res.items
    totalPages = res.pagination?.totalPages ?? 0
    currentPage = res.pagination?.page ?? 1
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    if (fetchCtrl === ctrl) error = errorText(e, 'Failed to load accounts')
    throw e
  } finally {
    if (fetchCtrl === ctrl) loading = false
  }
}

// Runs after a stored change, so a failure of the list is not a failure of the change.
async function refreshAccounts() {
  await fetchAccounts({ page: currentPage }).catch((e: unknown) => console.warn('Refresh of the account list failed:', e))
}

function selectAccount(id: number) {
  selectedAccountId = id
}

function setFixedAccount(account: Account) {
  accounts = [account]
  selectedAccountId = account.id
}

async function createAccount(req: CreateAccountRequest) {
  const res = await api.accounts.create(req)
  await refreshAccounts()
  return res
}

async function editAccount(id: number, req: EditAccountRequest) {
  const res = await api.accounts.edit(id, req)
  await refreshAccounts()
  return res
}

async function updateQuota(id: number, req: UpdateAccountQuotaRequest) {
  const res = await api.accounts.updateQuota(id, req)
  await refreshAccounts()
  return res
}

async function lockAccount(id: number) {
  await api.accounts.lock(id)
  await refreshAccounts()
}

async function unlockAccount(id: number) {
  await api.accounts.unlock(id)
  await refreshAccounts()
}

async function deactivateAccount(id: number) {
  await api.accounts.deactivate(id)
  await refreshAccounts()
}

async function getAccount(id: number) {
  return api.accounts.get(id)
}

export function useAccounts() {
  return {
    get accounts() { return accounts },
    get selectedAccountId() { return selectedAccountId },
    get selectedAccount() { return selectedAccount },
    get loading() { return loading },
    get error() { return error },
    get totalPages() { return totalPages },
    get currentPage() { return currentPage },
    fetchAccounts,
    selectAccount,
    setFixedAccount,
    createAccount,
    editAccount,
    updateQuota,
    lockAccount,
    unlockAccount,
    deactivateAccount,
    getAccount,
  }
}
