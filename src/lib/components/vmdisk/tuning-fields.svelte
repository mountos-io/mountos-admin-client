<script lang="ts">
  import { Input } from '#lib/components/ui/input/index.js'
  import { Label } from '#lib/components/ui/label/index.js'

  // The four VM disk tuning settings of a storage. An empty field means the default,
  // which the placeholder shows. The server checks the ranges.
  type Tuning = {
    ioTimeoutS: number | null
    probeWidth: number | null
    readAheadBlocks: number | null
    readAheadMib: number | null
  }

  let { values = $bindable(), idPrefix }: { values: Tuning; idPrefix: string } = $props()

  const fields = [
    { key: 'ioTimeoutS', label: 'I/O timeout (seconds)', placeholder: '30', min: 1, max: 600, help: 'How long one object request may take. Raise it for a distant or slow storage.' },
    { key: 'probeWidth', label: 'Parallel requests', placeholder: '32', min: 1, max: 128, help: 'Blocks that one recovery batch fetches at the same time.' },
    { key: 'readAheadBlocks', label: 'Read-ahead (blocks)', placeholder: '96', min: 0, max: 1024, help: 'Blocks fetched ahead of a read. Zero turns read-ahead off.' },
    { key: 'readAheadMib', label: 'Read-ahead memory (MiB)', placeholder: '128', min: 1, max: 2048, help: 'Host memory that read-ahead may hold for one volume.' },
  ] as const
</script>

<fieldset class="space-y-3">
  <legend class="text-sm font-medium">Slow link tuning</legend>
  <p class="text-xs text-muted-foreground">Empty fields use the default. A host picks up a change when it next attaches.</p>
  <div class="grid gap-4 sm:grid-cols-2">
    {#each fields as f (f.key)}
      <div class="space-y-2">
        <Label for="{idPrefix}-{f.key}">{f.label}</Label>
        <Input id="{idPrefix}-{f.key}" type="number" bind:value={values[f.key]} placeholder={f.placeholder} min={f.min} max={f.max} aria-describedby="{idPrefix}-{f.key}-help" />
        <p id="{idPrefix}-{f.key}-help" class="text-xs text-muted-foreground">{f.help}</p>
      </div>
    {/each}
  </div>
</fieldset>
