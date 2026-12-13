import { tone } from './tone.js';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { idFor } from '../src/server/library.js';
import assert from 'node:assert/strict';

const folder = await mkdtemp(join(tmpdir(), 'still-cam-'));
const song = join(folder, 'A very long quiet evening soundtrack for studying under the stars and watching the moon rise.wav');
await writeFile(song, tone(220));
const origin = 'http://127.0.0.1:4198';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--autoplay-policy=no-user-gesture-required'] });
const server = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts', '--port', '4198',
  '--data-dir', folder, '--music-dir', folder, '--webcam', 'test'], { stdio: ['ignore', 'pipe', 'inherit'] });
try {
  await once(server.stdout, 'data');
  const state = async () => (await (await fetch(origin + '/api/state')).json()).webcam;
  assert.equal(await state(), 'ready');
  assert.equal((await fetch(origin + '/api/webcam')).status, 403);
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const overlay = await context.newPage();
  const operator = await context.newPage();
  for (const page of [overlay, operator]) page.setDefaultTimeout(8000);
  await overlay.goto(origin + '/overlay', { waitUntil: 'domcontentloaded' });
  const live = () => document.querySelector<HTMLImageElement>('.camera-frame.live img')?.naturalWidth === 1280;
  await overlay.waitForFunction(live);
  const frame = overlay.locator('.camera-frame');
  const box = (await frame.boundingBox())!;
  const timer = (await overlay.getByRole('timer').boundingBox())!;
  assert.ok(Math.abs(box.x - (1920 - timer.x - timer.width)) < 1);
  assert.ok(Math.abs(box.y - (1080 - timer.y - timer.height)) < 1);
  assert.ok(box.x < timer.x && box.y > timer.y && box.y < timer.y + timer.height);
  assert.equal(await overlay.getByRole('button').count(), 0);
  await overlay.screenshot({path: '/tmp/still-test-camera.png'});
  const post = async (data: object) => {
    const response = await fetch(origin + '/api/command', { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Still': '1' },
      body: JSON.stringify(data) });
    assert.ok(response.ok);
  };
  await overlay.emulateMedia({ reducedMotion: 'reduce' });
  await post({ type: 'settings', settings: { short: 120, interval: 12 } });
  await post({ type: 'timer', action: 'skip' });
  await post({ type: 'select', ids: [idFor(song)], index: 0 });
  await overlay.getByText('120:00').waitFor();
  await overlay.locator('.track-title').waitFor();
  await overlay.evaluate(() => document.fonts.ready);
  for (const width of [1920, 640]) {
    await overlay.setViewportSize({ width, height: width * 9 / 16 });
    const cam = (await frame.boundingBox())!;
    const clock = (await overlay.getByRole('timer').boundingBox())!;
    const phase = (await overlay.locator('.phase-pill').boundingBox())!;
    const music = (await overlay.locator('.track-details').boundingBox())!;
    assert.ok(phase.x > cam.x && phase.x + phase.width < clock.x);
    assert.ok(music.x > cam.x + cam.width && music.y > clock.y + clock.height);
    assert.ok(Math.abs(music.x + music.width - clock.x - clock.width) < 1);
    for (const selector of ['.track-title', '.track-meta', '.track-source']) {
      const line = overlay.locator(selector);
      const rect = (await line.boundingBox())!;
      assert.ok(Math.abs(rect.x + rect.width - music.x - music.width) < 1);
      assert.equal(await line.evaluate(el => getComputedStyle(el).textAlign), 'right');
    }
    assert.ok(Math.abs(music.y + music.height / 2 - width * 9 / 16 * .7) < 1);
    if (width === 1920) await overlay.screenshot({path: '/tmp/still-test-song.png'});
  }
  await overlay.setViewportSize({ width: 1920, height: 1080 });
  await operator.goto(origin);
  await operator.getByRole('button', { name: 'Open settings' }).click();
  await operator.waitForFunction(live);
  const adjust = async (name: string, value: string) => {
    await operator.getByRole('slider', { name }).fill(value);
  };
  const lock = operator.getByRole('checkbox', { name: 'Lock 16:9' });
  assert.equal(await lock.isChecked(), true);
  await lock.uncheck();
  await adjust('Box height', '55');
  await adjust('Pan left / right', '50');
  await adjust('Zoom', '200');
  await adjust('Pan left / right', '50');
  await adjust('Pan up / down', '-100');
  await adjust('Box position X', '0');
  await adjust('Box position Y', '100');
  await adjust('Box width', '35');
  assert.deepEqual(await frame.boundingBox(), box);
  await operator.getByRole('button', { name: 'Save preferences' }).click();
  await overlay.waitForFunction(() => document.querySelector('.camera-frame')?.getBoundingClientRect().x === 0);
  const moved = (await frame.boundingBox())!;
  assert.ok(Math.abs(moved.y + moved.height - 1080) < 1 && moved.width === 672 && moved.height === 594);
  assert.match(await frame.locator('img').evaluate(img => img.style.transform), /translate\(-25%, 50%\) scale\(2\)/);
  assert.equal(JSON.parse(await readFile(join(folder, 'settings.json'), 'utf8')).camZoom, 200);
  await operator.getByRole('button', { name: 'Open settings' }).click();
  await lock.check();
  await operator.getByRole('button', { name: 'Save preferences' }).click();
  await overlay.waitForFunction(() => document.querySelector('.camera-frame')?.getBoundingClientRect().height === 378);
  await operator.getByRole('button', { name: 'Open settings' }).click();
  await operator.getByRole('button', { name: 'Hide webcam in OBS' }).click();
  await frame.waitFor({ state: 'detached' });
  assert.equal(await state(), 'hidden');
  await operator.getByRole('button', { name: 'Show webcam in OBS' }).click();
  await overlay.waitForFunction(live);
  await operator.waitForFunction(live);
  await overlay.close();
  assert.equal(await state(), 'live');
  await operator.getByRole('button', { name: 'Close settings' }).click();
  for (let i = 0; i < 30 && await state() !== 'ready'; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await state(), 'ready');
  console.log('Webcam checks passed.');
} finally {
  await browser.close();
  if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  await rm(folder, { recursive: true, force: true });
}
