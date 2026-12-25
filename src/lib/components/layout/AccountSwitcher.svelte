<script lang="ts">
  import { cn, isMacPlatform } from '#lib/utils.js'
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import { Button } from '#lib/components/ui/button/index.js'
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import Input from '#lib/components/ui/input/input.svelte'
  import AccountIcon from '#lib/components/shared/AccountIcon.svelte'
  import Check from '@lucide/svelte/icons/check'
  import Plus from '@lucide/svelte/icons/plus'

  let { collapsed = false }: { collapsed?: boolean } = $props()

  const store = useAccounts()
  const auth = useAuth()
  const shortcutPrefix = isMacPlatform() ? '⌘⌥' : 'Ctrl+Alt+'
  let dialogOpen = $state(false)
  let search = $state('')

  const filtered = $derived(
    search
      ? store.accounts.filter(a => a.name.toLowerCase().includes(search.toLowerCase()))
      : store.accounts
  )

  function select(id: number) {
    store.selectAccount(id)
    dialogOpen = false
    search = ''
  }
</script>

{#if auth.isUserRole}
  <div class={cn("flex items-center rounded-md border px-3 py-2", collapsed && "justify-center px-2")}>
    {#if collapsed}
      {#if store.selectedAccount}
        <AccountIcon account={store.selectedAccount} size={24} />
        <span class="sr-only">{store.selectedAccount.name}</span>
      {/if}
    {:else}
      <span class="flex items-center gap-2 truncate">
        {#if store.selectedAccount}
          <AccountIcon account={store.selectedAccount} size={20} />
        {/if}
        <span class="truncate text-sm font-medium" title={store.selectedAccount?.name}>{store.selectedAccount?.name ?? ''}</span>
      </span>
    {/if}
  </div>
{:else}
  <Button
    variant="outline"
    class={cn("w-full justify-between text-left", collapsed && "justify-center px-0")}
    onclick={() => dialogOpen = true}
    aria-haspopup="dialog"
    aria-label={collapsed ? `Account: ${store.selectedAccount?.name ?? 'none selected'}` : undefined}
  >
    {#if collapsed}
      {#if store.selectedAccount}
        <AccountIcon account={store.selectedAccount} size={24} />
      {:else}
        <span class="text-sm font-bold">?</span>
      {/if}
    {:else}
      <span class="flex items-center gap-2 truncate">
        {#if store.selectedAccount}
          <AccountIcon account={store.selectedAccount} size={20} />
        {/if}
        <span class="truncate text-sm" title={store.selectedAccount?.name}>{store.selectedAccount?.name ?? 'Select account'}</span>
      </span>
      <svg class="h-4 w-4 shrink-0 opacity-50" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    {/if}
  </Button>

  <Dialog.Dialog bind:open={dialogOpen} onOpenChange={(o) => { if (!o) search = '' }}>
    <Dialog.DialogContent class="sm:max-w-md p-0 gap-0">
      <Dialog.DialogHeader class="p-4 pb-2">
        <Dialog.DialogTitle class="text-base">Switch Account</Dialog.DialogTitle>
        <Dialog.DialogDescription class="sr-only">Select an account</Dialog.DialogDescription>
      </Dialog.DialogHeader>
      <div class="px-4 pb-2">
        <Input
          placeholder="Search accounts..."
          aria-label="Search accounts"
          bind:value={search}
          class="h-9"
        />
      </div>
      <div class="max-h-[280px] overflow-y-auto px-2 pb-2">
        {#each filtered as account, i}
          <button
            type="button"
            aria-current={account.id === store.selectedAccountId || undefined}
            class={cn(
              'flex w-full items-center gap-3 rounded-sm px-3 py-2 text-sm transition-colors hover:bg-accent',
              account.id === store.selectedAccountId && 'bg-accent'
            )}
            onclick={() => select(account.id)}
          >
            <AccountIcon {account} size={20} />
            <span class="flex-1 text-left truncate">{account.name}</span>
            {#if account.id === store.selectedAccountId}
              <Check class="h-4 w-4 text-primary" />
            {/if}
            {#if !search && i < 9}
              <kbd class="ml-auto rounded border bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                {shortcutPrefix}{i + 1}
              </kbd>
            {/if}
          </button>
        {/each}
        {#if store.error}
          <div class="p-2"><LoadError compact message="The accounts did not load. {store.error}" onRetry={() => { store.fetchAccounts().catch(() => { /* the store has the error */ }) }} /></div>
        {:else if filtered.length === 0}
          <p class="px-3 py-4 text-center text-sm text-muted-foreground">No accounts found</p>
        {/if}
      </div>
      <div class="border-t p-2">
        <a
          href="/accounts/create"
          class="flex w-full items-center gap-2 rounded-sm px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onclick={() => { dialogOpen = false }}
        >
          <Plus class="h-4 w-4" />
          Create Account
        </a>
      </div>
    </Dialog.DialogContent>
  </Dialog.Dialog>
{/if}
