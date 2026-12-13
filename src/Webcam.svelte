<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { Settings, WebcamState } from './shared';
  let { settings, state }: { settings: Settings; state: WebcamState } = $props();
  // Chromium can retain a detached multipart image and keep capturing.
  let image: HTMLImageElement;
  onDestroy(() => image?.removeAttribute('src'));
  const stream = '/api/webcam?viewer=' + crypto.randomUUID();
  const height = $derived(settings.camLock ? settings.camWidth : settings.camHeight);
  const extra = $derived((settings.camZoom - 100) / 2);
</script>

<div class="camera-frame" class:live={state === 'live'}
  style:width={settings.camWidth + '%'}
  style:height={height + '%'}
  style:left={settings.camX * (100 - settings.camWidth) / 100 + '%'}
  style:top={settings.camY * (100 - height) / 100 + '%'}>
  <img bind:this={image} src={stream} alt="Webcam" draggable="false"
    style:object-position={((100 + settings.camPanX) / 2) + '% ' + ((100 + settings.camPanY) / 2) + '%'}
    style:transform={'translate(' + (-extra * settings.camPanX / 100) + '%, ' + (-extra * settings.camPanY / 100) + '%) scale(' + settings.camZoom / 100 + ')'}/>
  {#if state !== 'live'}
    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="3"/><path d="M16 10l5-3v10l-5-3M3 3l18 18"/></svg>
  {/if}
</div>

<style>
  .camera-frame {
    position: absolute;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    z-index: 1;
    overflow: hidden;
    border-radius: min(3.6cqw, 12%) / min(3.6cqw, 21%);
    background: var(--deep);
    box-shadow: 0 0 0 .45cqw var(--bg), 0 1.4cqw 4cqw #001a1326;
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  img { width: 100%; height: 100%; object-fit: cover; display: block; opacity: 0; }
  .live img { opacity: 1; }
  svg { position: absolute; width: 12%; stroke: var(--muted); fill: none; stroke-width: 1.5; stroke-linecap: round; }
</style>
