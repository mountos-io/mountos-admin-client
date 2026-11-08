<script lang="ts">
  import { Input } from '#lib/components/ui/input/index.js'
  import { Label } from '#lib/components/ui/label/index.js'
  import { TUNING_FIELDS, type TuningValues } from '#lib/core/utils/vmdisk-tuning.js'

  // The four VM disk tuning settings of a storage. An empty field means the default,
  // which the placeholder shows. The server checks the ranges.
  let { values = $bindable(), idPrefix }: { values: TuningValues; idPrefix: string } = $props()
</script>

<fieldset class="space-y-3" aria-describedby="{idPrefix}-intro">
  <legend class="text-sm font-medium">VM disk slow link tuning</legend>
  <p id="{idPrefix}-intro" class="text-xs text-muted-foreground">These settings apply only to VM disk volumes. Empty fields use the default. A host picks up a change when it next attaches.</p>
  <div class="grid gap-4 sm:grid-cols-2">
    {#each TUNING_FIELDS as f (f.key)}
      <div class="space-y-2">
        <Label for="{idPrefix}-{f.key}">{f.label}</Label>
        <Input id="{idPrefix}-{f.key}" type="number" bind:value={values[f.key]} placeholder={String(f.default)} min={f.min} max={f.max} aria-describedby="{idPrefix}-{f.key}-help" />
        <p id="{idPrefix}-{f.key}-help" class="text-xs text-muted-foreground">{f.help} Range {f.min} to {f.max}.</p>
      </div>
    {/each}
  </div>
</fieldset>
