<script lang="ts">
  import { afterNavigate, goto } from '$app/navigation'
  import { MediaQuery } from 'svelte/reactivity'
  import Sidebar from './Sidebar.svelte'
  import Header from './Header.svelte'
  import LazyDialog from '#lib/components/shared/LazyDialog.svelte'
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import StepUpModal from '#lib/components/shared/StepUpModal.svelte'
  import { usePreferences } from '#lib/stores/preferences.svelte.js'
  import { useSettingsModal } from '#lib/stores/settings-modal.svelte.js'
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import { useLicense } from '#lib/core/stores/license.svelte.js'
  import { useAlerts } from '#lib/core/stores/alerts.svelte.js'
  import { features } from '#lib/config/features.js'
  import { visibleNavItems } from '#lib/config/navigation.js'
  import { isMacPlatform } from '#lib/utils.js'
  import X from '@lucide/svelte/icons/x'
  import type { Snippet } from 'svelte'

  let { children }: { children?: Snippet } = $props()

  const prefs = usePreferences()
  const settingsModal = useSettingsModal()
  const accountStore = useAccounts()
  const auth = useAuth()
  const licenseStore = useLicense()
  const alertStore = useAlerts()
  const hasAccount = $derived(accountStore.selectedAccountId !== null)
  const visibleNav = $derived(visibleNavItems(auth, hasAccount))
  let commandOpen = $state(false)
  let mobileOpen = $state(false)

  // rem in a media query ignores the font size setting of the app, so the setting scales the limit.
  const mobile = $derived(new MediaQuery(`width < ${48 * prefs.fontScale}rem`))
  const sidebarExpanded = $derived(mobile.current ? mobileOpen : !prefs.sidebarCollapsed)

  // The menu closes when it has done its work: a page change or a dialog on top of it.
  afterNavigate(() => { mobileOpen = false })
  $effect(() => { if (settingsModal.open || commandOpen) mobileOpen = false })

  function toggleSidebar() {
    if (mobile.current) mobileOpen = !mobileOpen
    else prefs.sidebarCollapsed = !prefs.sidebarCollapsed
  }

  $effect(() => {
    if (!auth.loading && !auth.isUserRole) licenseStore.fetchLicense()
  })

  $effect(() => {
    if (!auth.loading && !auth.isUserRole && features.alerts) {
      alertStore.startPolling()
      return () => alertStore.reset()
    }
  })

  // e.key for a digit key reflects the character the modifiers actually
  // produce (Shift+3 is '#', Option+3 is '£' on a US layout), so it can't
  // identify a number-row press once Shift or Alt is held. e.code names the
  // physical key instead and stays 'Digit0'..'Digit9' regardless of layout
  // or modifiers, which is what a digit shortcut needs.
  function digitFromCode(code: string): number | null {
    const m = /^Digit([0-9])$/.exec(code)
    return m ? parseInt(m[1], 10) : null
  }

  function handleKeydown(e: KeyboardEvent) {
    // e.metaKey is the Cmd key on macOS but the Windows/Super key elsewhere
    // (already claimed by the OS), so Windows/Linux users need ctrlKey for
    // this to reach them at all, swap which one counts as "the" modifier,
    // and which one disqualifies the combo, based on the actual platform.
    const mac = isMacPlatform()
    const modPressed = mac ? e.metaKey : e.ctrlKey
    const otherModifier = mac ? e.ctrlKey : e.metaKey
    if (!modPressed || otherModifier) return

    const target = e.target as HTMLElement
    const inInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable

    if (e.key === 'k' && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      commandOpen = !commandOpen
      return
    }

    if (inInput) return

    // Browsers reserve bare Cmd/Ctrl+1-9 for switching to browser tab N, and
    // Cmd/Ctrl+0 for resetting zoom; preventDefault cannot override either in
    // Chrome or Safari. Account switching and sidebar-item jumps each need
    // their own extra modifier to reach a combo the browser doesn't already
    // own: Option/Alt for accounts, Shift for sidebar items.
    if (e.altKey) {
      const digit = digitFromCode(e.code)
      if (!e.shiftKey && !auth.isUserRole && digit !== null && digit >= 1) {
        const idx = digit - 1
        if (idx < accountStore.accounts.length) {
          e.preventDefault()
          accountStore.selectAccount(accountStore.accounts[idx].id)
        }
      }
      return
    }

    if (e.shiftKey) {
      const digit = digitFromCode(e.code)
      if (digit !== null) {
        const idx = digit === 0 ? 9 : digit - 1
        if (idx < visibleNav.length) {
          e.preventDefault()
          goto(visibleNav[idx].href)
        }
      } else if (e.key.toLowerCase() === 'g') {
        e.preventDefault(); prefs.grayscale = !prefs.grayscale
      }
      return
    }

    switch (e.key) {
      case ',':
        e.preventDefault()
        if (!settingsModal.open) settingsModal.show()
        break
      case 'b':
        e.preventDefault(); toggleSidebar()
        break
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<a href="#main-content" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground">
  Skip to main content
</a>
<div class="app-shell h-dvh" class:sidebar-docked={!mobile.current} class:sidebar-collapsed={prefs.sidebarCollapsed}>
  <!-- Desktop sidebar -->
  {#if !mobile.current}
    <div class="overflow-hidden">
      <Sidebar collapsed={prefs.sidebarCollapsed} />
    </div>
  {/if}
  <!-- Mobile sidebar -->
  <Dialog.Root bind:open={() => mobileOpen && mobile.current, (v) => { mobileOpen = v }}>
    <Dialog.Content showCloseButton={false}
      class="left-0 top-0 flex h-dvh max-h-none w-60 max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 bg-sidebar p-0 sm:max-w-none sm:p-0 data-[state=open]:zoom-in-100 data-[state=closed]:zoom-out-100">
      <Dialog.Title class="sr-only">Navigation menu</Dialog.Title>
      <Dialog.Description class="sr-only">Accounts, pages and settings</Dialog.Description>
      <div class="min-h-0 flex-1"><Sidebar collapsed={false} /></div>
      <Dialog.Close class="order-first flex min-h-11 items-center justify-end gap-2 border-r px-4 text-sm font-medium text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring" aria-label="Close navigation menu">
        <X class="size-4" aria-hidden="true" />
      </Dialog.Close>
    </Dialog.Content>
  </Dialog.Root>
  <div class="flex flex-1 flex-col overflow-hidden min-w-0">
    <Header onOpenCommandPalette={() => commandOpen = true} onToggleSidebar={toggleSidebar} {sidebarExpanded} />
    <main id="main-content" tabindex="-1" class="relative outline-none flex-1 overflow-y-auto bg-background">
      <div class="bg-non-doodle pointer-events-none absolute inset-0 z-0" aria-hidden="true"></div>
      <div class="relative z-[1] p-3 sm:p-4 md:p-6">
        {#if children}{@render children()}{/if}
      </div>
    </main>
  </div>
</div>

<LazyDialog open={commandOpen} load={() => import('#lib/components/CommandPalette.svelte')}>
  {#snippet children(CommandPalette)}<CommandPalette bind:open={commandOpen} />{/snippet}
</LazyDialog>
<LazyDialog open={settingsModal.open} load={() => import('#lib/components/SettingsModal.svelte')}>
  {#snippet children(SettingsModal)}<SettingsModal />{/snippet}
</LazyDialog>
<StepUpModal />

<style>
  .app-shell {
    display: flex;
  }

  .sidebar-docked {
    display: grid;
    grid-template-columns: 15rem minmax(0, 1fr);
  }
  .sidebar-docked.sidebar-collapsed {
    grid-template-columns: 3.5rem minmax(0, 1fr);
  }
</style>
