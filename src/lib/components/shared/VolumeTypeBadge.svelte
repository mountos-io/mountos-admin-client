<script lang="ts">
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { isVmDiskVolume, volumeTypeLabel, volumeTypeVariant } from '#lib/core/utils/volume-type.js'

  // The type badge of a volume. A VM disk volume also shows an experiment badge, since the
  // feature is not yet ready for production use.
  let { type, class: className, ...rest }: { type: string | undefined; class?: string; 'aria-label'?: string } = $props()
</script>

<Badge variant={volumeTypeVariant(type)} class={className} {...rest}>{volumeTypeLabel(type)}</Badge>
{#if isVmDiskVolume(type)}
  <Badge variant="warning" class={className} title="VM disks are an experimental feature">Experiment</Badge>
{/if}
