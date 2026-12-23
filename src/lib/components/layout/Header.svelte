<script lang="ts">
  import { page } from '$app/state';
  import { Button } from '#lib/components/ui/button/index.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js';
  import { useRegions } from '#lib/core/stores/regions.svelte.js';
  import { navigation } from '#lib/config/navigation.js';
  import { features } from '#lib/config/features.js';
  import * as Breadcrumb from '#lib/components/ui/breadcrumb/index.js';
  import { Badge } from '#lib/components/ui/badge/index.js';
  import Search from '@lucide/svelte/icons/search';
  import PanelLeft from '@lucide/svelte/icons/panel-left';
  import LogOut from '@lucide/svelte/icons/log-out';
  import ShieldAlert from '@lucide/svelte/icons/shield-alert';
  import AlertOctagon from '@lucide/svelte/icons/alert-octagon';
  import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte';
  import { useLicense } from '#lib/core/stores/license.svelte.js';
  import { useSettingsModal } from '#lib/stores/settings-modal.svelte.js';
  import { isMacPlatform } from '#lib/utils.js';

  const auth = useAuth();
  const accountStore = useAccounts();
  const regionStore = useRegions();
  const licenseStore = useLicense();
  const settingsModal = useSettingsModal();
  const modSymbol = isMacPlatform() ? '⌘' : 'Ctrl+';
  const visibleNav = $derived(navigation.filter((item) => !item.feature || features[item.feature]));

  interface Crumb { label: string; href?: string }

  const crumbs = $derived.by((): Crumb[] => {
    const pathname = page.url.pathname;

    if (pathname === '/') return [{ label: 'Dashboard' }];

    const parts = pathname.split('/').filter(Boolean);
    const result: Crumb[] = [{ label: 'Dashboard', href: '/' }];
    let accumulated = '';

    for (let i = 0; i < parts.length; i++) {
      accumulated += '/' + parts[i];

      const navItem = visibleNav.find((n) => n.href === accumulated);
      const isLast = i === parts.length - 1;

      if (navItem) {
        result.push(isLast ? { label: navItem.label } : { label: navItem.label, href: navItem.href })
      } else if (parts[i] === 'create') {
        result.push({ label: 'Create' })
      } else {
        const id = parseInt(parts[i])
        if (!isNaN(id)) {
          const label = resolveIdLabel(parts[i - 1], id)
          result.push(isLast ? { label } : { label, href: accumulated })
        } else {
          const prevIsId = i > 0 && !isNaN(parseInt(parts[i - 1]))
          const label = prevIsId ? parts[i] : capitalize(parts[i])
          result.push(isLast ? { label } : { label, href: accumulated })
        }
      }
    }
    return result
  })

  function resolveIdLabel(parentSegment: string | undefined, id: number): string {
    if (parentSegment === 'accounts') {
      const account = accountStore.accounts.find((a) => a.id === id);
      if (account) return account.name;
    }
    if (parentSegment === 'regions' || parentSegment === 'nodes') {
      const region = regionStore.regions.find((r) => r.id === id);
      if (region) return region.name;
    }
    return `#${id}`
  }

  function capitalize(s: string) {
    return s.charAt(0).toUpperCase() + s.slice(1)
  }

  let { onOpenCommandPalette, onToggleSidebar, sidebarExpanded }: { onOpenCommandPalette: () => void; onToggleSidebar: () => void; sidebarExpanded: boolean } = $props()
  let signOutOpen = $state(false)
</script>

<header data-slot="app-header" class="@container sticky top-0 z-40 h-14 border-b bg-background px-[min(1rem,4.5vw)]">
  <div class="flex h-full items-center gap-1 @md:gap-3">
    <button
      class="flex h-9 w-[min(2.25rem,15.2cqw)] min-h-[44px] min-w-[44px] sm:min-h-9 sm:min-w-9 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onclick={onToggleSidebar}
      aria-label="Toggle sidebar"
      aria-expanded={sidebarExpanded}
      title={`Toggle sidebar (${modSymbol}B)`}
    >
      <PanelLeft class="h-4 w-4" />
    </button>

    <div class="hidden h-4 w-px bg-border @md:block"></div>

    <Breadcrumb.Breadcrumb class="@container min-w-0 flex-1">
      <!-- The rtl scroller rests at its end, so a trail that is too wide shows the current page. -->
      <!-- A slot with no room for a page name shows no trail. -->
      <div class="hidden overflow-x-auto scrollbar-none [direction:rtl] @[2.5rem]:block">
        <Breadcrumb.BreadcrumbList class="h-14 w-max min-w-full flex-nowrap px-1 @xs:px-2.5 [direction:ltr]">
          {#each crumbs as crumb, i}
            {#if i > 0}
              <Breadcrumb.BreadcrumbSeparator class="shrink-0" />
            {/if}
            <Breadcrumb.BreadcrumbItem class={crumb.href ? 'min-w-6 shrink-0' : 'max-w-[calc(100cqw-0.5rem)] shrink-0 @xs:max-w-[calc(100cqw-1.25rem)]'}>
              {#if crumb.href}
                <Breadcrumb.BreadcrumbLink href={crumb.href} class="whitespace-nowrap">{crumb.label}</Breadcrumb.BreadcrumbLink>
              {:else}
                <Breadcrumb.BreadcrumbPage class="truncate" title={crumb.label}>{crumb.label}</Breadcrumb.BreadcrumbPage>
              {/if}
            </Breadcrumb.BreadcrumbItem>
          {/each}
        </Breadcrumb.BreadcrumbList>
      </div>
    </Breadcrumb.Breadcrumb>

    <!-- In a narrow header the license buttons show only their icon. The label has the full text. -->
    <div class="ml-auto flex items-center gap-1 @md:gap-3">
      <button
        type="button"
        onclick={onOpenCommandPalette}
        aria-label="Open command palette"
        class="flex items-center gap-2 rounded-sm justify-center border border-border bg-transparent min-h-[44px] min-w-[44px] sm:min-h-9 px-1 @md:px-2 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @5xl:min-w-[11.25rem] @3xl:px-3 @3xl:justify-between"
      >
        <div class="flex items-center gap-2">
          <Search class="h-4 w-4" aria-hidden="true" />
          <span class="hidden @3xl:inline">Search</span>
        </div>
        <kbd class="pointer-events-none hidden @3xl:inline-flex h-5 select-none items-center gap-1 rounded border border-border bg-muted px-1.5 font-mono text-xs font-medium text-muted-foreground">
          <span class="text-sm">{modSymbol}</span>K
        </kbd>
      </button>
      {#if !auth.isUserRole && licenseStore.license?.quota?.state === 'exceeded'}
        {@const q = licenseStore.license.quota}
        {@const cap = licenseStore.license.maxStorageBytes}
        <button
          type="button"
          class="flex min-w-[44px] items-center justify-center gap-1.5 rounded-sm px-1 @md:px-2 min-h-[44px] text-sm font-medium transition-colors hover:bg-accent/50"
          onclick={() => settingsModal.show('license')}
          title="License storage quota exceeded - click for details"
          aria-label="License storage quota exceeded. Total used: {licenseStore.formatBytes(q.totalVolume)}{cap > 0 ? `, cap: ${licenseStore.formatBytes(cap)}` : ''}"
        >
          <AlertOctagon class="size-3.5 text-destructive" aria-hidden="true" />
          <span class="hidden @md:inline" aria-hidden="true">
            <Badge variant="destructive">Quota{cap > 0 ? ` ${Math.round(q.totalVolume / cap * 100)}%` : ''}</Badge>
          </span>
        </button>
      {/if}
      {#if !auth.isUserRole && licenseStore.needsAttention && licenseStore.license}
        {@const lic = licenseStore.license}
        <button
          type="button"
          class="{lic.quota?.state === 'exceeded' ? 'hidden @md:flex' : 'flex'} min-w-[44px] items-center justify-center gap-1.5 rounded-sm px-1 @md:px-2 min-h-[44px] text-sm font-medium transition-colors hover:bg-accent/50"
          onclick={() => settingsModal.show('license')}
          title="License: {licenseStore.statusLabel(lic.status)}"
          aria-label="License: {licenseStore.statusLabel(lic.status)}{lic.status === 'expiring' && lic.daysRemaining > 0 ? `, ${lic.daysRemaining} days remaining` : lic.status === 'grace' && lic.graceDaysLeft > 0 ? `, ${lic.graceDaysLeft} days left in grace period` : ''}"
        >
          <ShieldAlert class="size-3.5 {lic.status === 'expired' || lic.status === 'expired_access' ? 'text-destructive' : 'text-warning'}" aria-hidden="true" />
          <span class="hidden @md:inline" aria-hidden="true">
            <Badge variant={licenseStore.badgeVariant}>
              {#if lic.status === 'expired'}Expired{:else if lic.status === 'expired_access'}Read-only{:else if lic.status === 'grace'}Grace{:else if lic.daysRemaining > 0}{lic.daysRemaining}d left{:else}Today{/if}
            </Badge>
          </span>
          {#if lic.licenseType === 'trial'}
            <span class="hidden sm:inline text-muted-foreground">Trial</span>
          {/if}
        </button>
      {:else if !auth.isUserRole && licenseStore.license?.licenseType === 'trial'}
        <button
          type="button"
          class="hidden items-center gap-1.5 rounded-sm px-2 min-h-[44px] text-sm transition-colors hover:bg-accent/50 @3xs:flex"
          onclick={() => settingsModal.show('license')}
          title="Trial license" aria-label="Trial license"
        >
          <Badge variant="outline">Trial</Badge>
        </button>
      {/if}
      {#if auth.user}
        <span class="hidden @3xl:inline rounded-sm bg-muted px-1.5 py-0.5 text-sm font-medium text-muted-foreground"><span class="sr-only">Role: </span>{auth.user.role}</span>
        <span class="hidden @3xl:inline text-sm text-muted-foreground truncate max-w-[clamp(80px,15vw,200px)]" title={auth.user.name}><span class="sr-only">User: </span>{auth.user.name}</span>
      {/if}
      <button
        type="button"
        onclick={() => { signOutOpen = true }}
        class="flex h-9 w-[min(2.25rem,15.2cqw)] min-h-[44px] min-w-[44px] sm:min-h-9 sm:min-w-9 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        aria-label="Sign out"
        title="Sign out"
      >
        <LogOut class="h-4 w-4" />
      </button>
    </div>
  </div>
</header>

<ConfirmDialog bind:open={signOutOpen} title="Sign Out" description="Are you sure you want to sign out? Your session will be terminated." confirmLabel="Sign Out" icon={LogOut} onConfirm={() => auth.signOut()} />
