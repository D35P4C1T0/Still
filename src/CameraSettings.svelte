<script lang="ts">
  import Webcam from './Webcam.svelte';
  import { canPan, cameraLimits, framing, type Settings, type WebcamState } from './shared';
  let { draft = $bindable(), state, error, toggle }: {
    draft: Settings; state: WebcamState; error?: string; toggle: () => void;
  } = $props();
  const controls = [
    ['camZoom', 'Zoom'], ['camPanX', 'Pan left / right'], ['camPanY', 'Pan up / down'],
    ['camWidth', 'Box width'], ['camHeight', 'Box height'],
    ['camX', 'Box position X'], ['camY', 'Box position Y'],
  ] as const;
</script>

<fieldset>
  <legend>Webcam</legend>
  {#if state === 'off'}
    <p>Start with <code>--webcam obs</code> or <code>--webcam dell</code> to include your camera in OBS.</p>
  {:else}
    <button class="secondary" type="button" onclick={toggle}>{state === 'hidden' ? 'Show webcam' : 'Hide webcam'} in OBS</button>
    {#if state !== 'hidden'}
      <div class="preview studio" aria-label="Webcam framing preview">
        <div class="phase-row"><span class="phase-pill">Focus</span><span class="session-progress">1 / 4</span></div>
        <div class="countdown">25:00</div>
        <div class="song-region">♫</div>
        <Webcam settings={draft} {state}/>
      </div>
      {#if state === 'error'}
        <p role="alert">{error} Retrying automatically.</p>
      {:else}
        <p>Preview only. Save preferences to update the canvas.</p>
      {/if}
      <label class="setting-row">Lock 16:9
        <input type="checkbox" bind:checked={draft.camLock} onchange={() => draft.camHeight = draft.camWidth}/>
      </label>
      {#each controls as [key, label]}
        {@const [min, max] = cameraLimits[key]}
        {#if key !== 'camHeight' || !draft.camLock}
        <label class="slider">{label}
          <input type="range" {min} {max} step="1" bind:value={draft[key]}
            disabled={(key === 'camPanX' || key === 'camPanY') && !canPan(draft, key)}/>
          <output>{draft[key]}%</output>
        </label>
        {/if}
      {/each}
      <p>Unlock to crop without stretching. Pan to adjust the visible area.</p>
      <button class="secondary" type="button" onclick={() => Object.assign(draft, framing, { camLock: true })}>Reset framing</button>
    {/if}
  {/if}
</fieldset>

<style>
  .preview { margin-top: 16px; width: 100%; aspect-ratio: 16/9; position: relative; container-type: size; background: var(--bg); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; }
  .song-region { font-size: 4cqw; color: var(--muted); }
  p { color: var(--muted); font-size: 12px; }
  button { padding: 8px 14px; border-radius: var(--radius-pill); font-size: 13px; }
  .slider { display: grid; grid-template-columns: 105px 1fr 42px; align-items: center; gap: 6px; }
  .slider input { min-width: 0; width: 100%; padding: 0; margin: 0; min-height: 34px; cursor: pointer; }
  input:disabled { opacity: .4; }
  output { text-align: right; font-variant-numeric: tabular-nums; }
</style>
