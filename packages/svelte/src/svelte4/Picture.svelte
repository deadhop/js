<script>
  // A puzzle picture, painted pixel by pixel.
  // Svelte 4 syntax (also runs under Svelte 5 in legacy mode).
  import { checkPalette, paintBitmap } from '@deadhop/client';

  /** @type {import('@deadhop/client').Bitmap} */
  export let bitmap;
  /** @type {string | undefined} */
  export let label = undefined;
  /** @type {number | undefined} */
  export let turn = undefined;

  /** @type {HTMLCanvasElement | undefined} */
  let canvas;
  $: if (canvas) paintBitmap(canvas, bitmap, checkPalette(canvas));
</script>

<canvas
  bind:this={canvas}
  class="deadhop-check-picture"
  role={label ? 'img' : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : 'true'}
  style:transform={turn === undefined ? undefined : `rotate(${turn}deg)`}
></canvas>
