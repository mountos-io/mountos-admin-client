<script lang="ts">
  import { page } from '$app/state';
  import { cn } from '#lib/utils.js';
  import { visibleNavItems } from '#lib/config/navigation.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js';
  import { useAlerts } from '#lib/core/stores/alerts.svelte.js';
  import { useSettingsModal } from '#lib/stores/settings-modal.svelte.js';
  import { isMacPlatform } from '#lib/utils.js';
  import AccountSwitcher from './AccountSwitcher.svelte';
  import type { Component } from 'svelte';
  import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
  import SettingsIcon from '@lucide/svelte/icons/settings';
  import Building2 from '@lucide/svelte/icons/building-2';
  import Users from '@lucide/svelte/icons/users';
  import Globe from '@lucide/svelte/icons/globe';
  import HardDrive from '@lucide/svelte/icons/hard-drive';
  import Database from '@lucide/svelte/icons/database';
  import ScrollText from '@lucide/svelte/icons/scroll-text';
  import Server from '@lucide/svelte/icons/server';
  import MonitorDot from '@lucide/svelte/icons/monitor-dot';
  import Box from '@lucide/svelte/icons/box';
  import Bell from '@lucide/svelte/icons/bell';

  let { collapsed = false }: { collapsed?: boolean } = $props();
  const auth = useAuth();
  const accountStore = useAccounts();
  const alertStore = useAlerts();
  const settingsModal = useSettingsModal();
  const hasAccount = $derived(accountStore.selectedAccountId !== null);
  const mac = isMacPlatform();
  const settingsShortcut = mac ? '⌘,' : 'Ctrl+,';
  const navShortcutPrefix = mac ? '⌘⇧' : 'Ctrl+Shift+';

  const iconMap: Record<string, Component> = {
    'layout-dashboard': LayoutDashboard, 'building-2': Building2,
    'users': Users, 'globe': Globe, 'hard-drive': HardDrive,
    'database': Database, 'scroll-text': ScrollText, 'monitor-dot': MonitorDot, 'server': Server,
    'bell': Bell,
  }

  const visibleNav = $derived(visibleNavItems(auth, hasAccount))

  // Number-key nav shortcuts only appear while both keys of the combo are
  // held, so the hint always matches what actually triggers the jump and
  // never competes visually with the item label the rest of the time.
  let cmdDown = $state(false);

  let shiftDown = $state(false);
  const modHeld = $derived(cmdDown && shiftDown);

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key === (mac ? 'Meta' : 'Control')) cmdDown = true
    if (e.key === 'Shift') shiftDown = true
  }
  function onWindowKeyup(e: KeyboardEvent) {
    if (e.key === (mac ? 'Meta' : 'Control')) cmdDown = false
    if (e.key === 'Shift') shiftDown = false
  }
  function clearModHeld() {
    cmdDown = false
    shiftDown = false
  }

  function navShortcut(index: number): string | null {
    if (index >= 10) return null
    return navShortcutPrefix + (index === 9 ? '0' : String(index + 1))
  }
</script>

<svelte:window
  onkeydown={onWindowKeydown}
  onkeyup={onWindowKeyup}
  onblur={clearModHeld}
></svelte:window>

<aside
  class={cn(
    'flex h-full w-full flex-col border-r bg-sidebar',
  )}
>
  <div class={cn('shrink-0 p-4', collapsed && 'px-2')}><AccountSwitcher collapsed={collapsed} /></div>

  <nav
    aria-label="Main navigation"
    class={cn('min-h-0 flex-1 space-y-1 overflow-y-auto py-2', collapsed ? 'px-1.5' : 'px-3')}
  >
    {#each visibleNav as item, i (item.href)}
      {@const Icon = item.iconComponent ?? iconMap[item.icon] ?? Box}
      {@const active = page.url.pathname === item.href || item.href !== '/' && page.url.pathname.startsWith(item.href + '/')}
      {@const isBell = item.icon === 'bell'}
      {@const shortcut = navShortcut(i)}
      <a
        href={item.href}
        data-slot="sidebar-link"
        title={collapsed ? item.label : undefined}
        aria-label={collapsed ? item.label : undefined}
        aria-current={active ? 'page' : undefined}
        class={cn(
          'relative flex items-center rounded-md text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none',
          collapsed ? 'justify-center px-2 py-2' : 'gap-3 px-3 py-2',
          active
            ? 'bg-sidebar-accent text-sidebar-accent-foreground'
            : 'text-sidebar-foreground hover:bg-sidebar-accent/50'
        )}
      >
        {#if Icon}
          <span class={cn('inline-flex shrink-0', alertStore.hasNewAlert && isBell && 'bell-ring')}>
            <Icon class={cn(collapsed ? 'h-5 w-5' : 'h-4 w-4')} />
          </span>
        {/if}
        {#if !collapsed}
          <span class="flex-1 truncate">{item.label}</span>
        {/if}
        {#if !collapsed && modHeld && shortcut}
          <kbd class="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{shortcut}</kbd>
        {/if}
        {#if isBell && alertStore.countError}
          <span class="alert-badge unknown" class:collapsed-badge={collapsed} role="status" title="The alert count did not load">
            <span aria-hidden="true">?</span><span class="sr-only">The alert count did not load</span>
          </span>
        {:else if isBell && alertStore.recentCount > 0}
          <span class="alert-badge" class:collapsed-badge={collapsed}
            role="status" aria-atomic="true"
            aria-label="{alertStore.recentCount} recent {alertStore.recentCount === 1 ? 'alert' : 'alerts'}">
            {alertStore.recentCount > 99 ? '99+' : alertStore.recentCount}
          </span>
        {/if}
      </a>
    {/each}
  </nav>
  <div class={cn('shrink-0 border-t border-sidebar-border', collapsed ? 'p-1.5' : 'p-3')}>
    <button
      type="button"
      onclick={() => settingsModal.show()}
      title={collapsed ? 'Settings' : undefined}
      aria-label={collapsed ? `Settings (${settingsShortcut})` : undefined}
      class={cn(
        'flex w-full items-center rounded-md text-sm font-medium transition-colors text-sidebar-foreground hover:bg-sidebar-accent/50 focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none',
        collapsed ? 'justify-center px-2 py-2' : 'gap-3 px-3 py-2',
      )}
    >
      <SettingsIcon class={cn('shrink-0', collapsed ? 'h-5 w-5' : 'h-4 w-4')} />
      {#if !collapsed}
        <span class="flex-1 truncate text-left">Settings</span>
        <kbd class="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{settingsShortcut}</kbd>
      {/if}
    </button>
  </div>
</aside>

<style>
  .alert-badge {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.5rem;
    height: 1.5rem;
    padding: 0 0.375rem;
    border-radius: var(--radius-xl);
    background: var(--destructive);
    color: var(--destructive-foreground);
    font-size: 1rem;
    font-weight: 600;
    line-height: 1;
    font-variant-numeric: tabular-nums;
  }

  .alert-badge.unknown {
    background: var(--sidebar);
    color: var(--sidebar-foreground);
    box-shadow: inset 0 0 0 1px currentColor;
  }

  .collapsed-badge {
    right: -0.125rem;
    top: -0.25rem;
    transform: none;
  }

  .bell-ring {
    animation: ring 0.4s ease-in-out 30;
  }

  @keyframes ring {
    0%, 100% { transform: rotate(0); }
    25% { transform: rotate(12deg); }
    75% { transform: rotate(-12deg); }
  }
</style>
