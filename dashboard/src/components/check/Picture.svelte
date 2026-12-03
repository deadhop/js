<script lang="ts">
  // A spam-check picture, painted pixel by pixel from the service's bitmap: no markup, images or URLs.
  import { checkPalette, paintBitmap, type Bitmap } from '@deadhop/client';

  let { bitmap, label, turn }: { bitmap: Bitmap; label?: string; turn?: number } = $props();
  let canvas = $state<HTMLCanvasElement>();

  $effect(() => {
    paintBitmap(canvas!, bitmap, checkPalette(canvas!));
  });
</script>

<canvas
  bind:this={canvas}
  class="check-picture"
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
  style:transform={turn === undefined ? undefined : `rotate(${turn}deg)`}
></canvas>
