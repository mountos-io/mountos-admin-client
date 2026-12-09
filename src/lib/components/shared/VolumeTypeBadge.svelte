<script lang="ts">
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { volumeTypeLabel, volumeTypeVariant } from '#lib/core/utils/volume-type.js'

  // The type badge of a volume.
  let { type, class: className, ...rest }: { type: string | undefined; class?: string; 'aria-label'?: string } = $props()
</script>

<Badge variant={volumeTypeVariant(type)} class={className} {...rest}>{volumeTypeLabel(type)}</Badge>
