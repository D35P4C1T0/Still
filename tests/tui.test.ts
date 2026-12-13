import { mouseInput } from '../src/server/mouse.js';
import { queueSelection } from '../src/server/tui.js';
import { parseOpenLofi } from '../src/server/library.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('real terminal handles keyboard, clicks, wheel and restores the terminal on quit', { skip: !existsSync('/usr/bin/script'), timeout: 20_000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'still-tui-'));
  await writeFile(join(folder, 'A.wav'), '');
  await writeFile(join(folder, 'B.wav'), '');
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  const cmd = [process.execPath, '--import', 'tsx', 'src/server/index.ts', '--dev', '--port', '4196', '--data-dir', folder, '--music-dir', folder, '--webcam', 'test'].map(quote).join(' ');
  const child = spawn('/usr/bin/script', ['-q', '-e', '-c', 'stty rows 30 cols 100; ' + cmd, '/dev/null'], { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  const exit = once(child, 'exit');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  async function until(text: string) {
    if (output.includes(text)) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(Error(`Terminal never showed ${text}: ${output}`)); }, 10_000);
      function onData() { if (output.includes(text)) { cleanup(); resolve(); } }
      function onExit() { cleanup(); reject(Error(`Terminal exited early: ${output}`)); }
      function cleanup() { clearTimeout(timer); child.stdout.off('data', onData); child.off('exit', onExit); }
      child.stdout.on('data', onData); child.once('exit', onExit);
    });
  }
  try {
    await until('? help · Enter play');
    await until('[h] Previous');
    await until('[Space] Play');
    await until('[l] Next');
    child.stdin.write('jjj\r');
    await until('▶ B');
    await until('[Space] Pause');
    child.stdin.write(' ');
    await until('Ⅱ B');
    assert.equal((await (await fetch('http://127.0.0.1:4196/api/state')).json()).music.playing, false);
    child.stdin.write(' ');
    child.stdin.write('++[[t/t');
    await until('SEARCH: t');
    const response = await fetch('http://127.0.0.1:4196/api/state');
    const snapshot = await response.json();
    assert.equal(snapshot.settings.volume, 52);
    assert.equal(snapshot.settings.crossfade, 3);
    assert.equal(snapshot.timer.running, true);
    assert.equal(snapshot.music.current.title, 'B');
    child.stdin.write('\r4');
    await until('4 TIMER');
    await until('[s] Start');
    async function waitState(check: (state: any) => boolean) {
      for (let i = 0; i < 100; i++) {
        const state = await (await fetch('http://127.0.0.1:4196/api/state')).json();
        if (check(state)) return state;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw Error('Terminal command did not update the shared session.');
    }
    child.stdin.write('p');
    await waitState(s => !s.timer.running);
    child.stdin.write('s');
    await waitState(s => s.timer.running);
    child.stdin.write('n');
    const skipped = await waitState(s => s.timer.phase === 'short' && s.timer.completed === 1);
    assert.equal(skipped.timer.alarm, 0);
    assert.equal(skipped.music.current.title, 'B');
    child.stdin.write('5');
    await until('5 WEBCAM');
    child.stdin.write('dd');
    await waitState(s => s.settings.camWidth === 42 && s.settings.camHeight === 42);
    child.stdin.write('vss');
    await waitState(s => !s.settings.camLock && s.settings.camHeight === 40);
    child.stdin.write('\x1b[C');
    await waitState(s => s.settings.camX === 16);
    child.stdin.write('\x1b[A');
    await waitState(s => s.settings.camY === 74);
    child.stdin.write('v');
    await waitState(s => s.settings.camLock && s.settings.camHeight === 42);
    child.stdin.write('0');
    await waitState(s => s.settings.camWidth === 40 && s.settings.camX === 15);
    // Shift pans within a zoomed image, without moving the box.
    child.stdin.write('\x1b[1;2Cx\x1b[1;2C\x1b[1;2A');
    const panned = await waitState(s => s.settings.camPanY === -2);
    assert.equal(panned.settings.camPanX, 2);
    assert.equal(panned.settings.camX, 15);
    assert.equal(panned.settings.camY, 75);
    child.stdin.write('\x1b[1;2:3A\x1b[1;2:2C');
    const heldPan = await waitState(s => s.settings.camPanX >= 6);
    assert.equal(heldPan.settings.camX, 15);
    child.stdin.write('\x1b[1;1:2C');
    const moving = await waitState(s => s.settings.camX >= 17);
    child.stdin.write('\x1b[1;2:2C');
    await waitState(s => s.settings.camPanX > moving.settings.camPanX);
    child.stdin.write('\x1b[1;1:3C0');
    await waitState(s => s.settings.camZoom === 100 && s.settings.camX === 15 && s.settings.camPanX === 0);
    // A terminal can stop repeating Right when Up is tapped. Send no
    // further Right repeats and verify that the held direction continues.
    child.stdin.write('\x1b[C\x1b[1;1:2C');
    await waitState(s => s.settings.camX >= 17);
    child.stdin.write('\x1b[A\x1b[1;1:3A');
    const tapped = await waitState(s => s.settings.camY === 74);
    const continued = await waitState(s => s.settings.camX >= tapped.settings.camX + 3);
    assert.equal(continued.settings.camY, 74);
    child.stdin.write('\x1b[1;1:3C');
    await new Promise(resolve => setTimeout(resolve, 100));
    const stopped = await waitState(s => s.settings.camX >= continued.settings.camX);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal((await waitState(() => true)).settings.camX, stopped.settings.camX);
    child.stdin.write('\x1b[D\x1b[1;1:2D');
    await waitState(s => s.settings.camX <= stopped.settings.camX - 2);
    child.stdin.write('4');
    await new Promise(resolve => setTimeout(resolve, 100));
    const switched = await waitState(() => true);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal((await waitState(() => true)).settings.camX, switched.settings.camX);
    const click = (x: number, y: number, button = 0) => {
      const report = `\x1b[<${button};${x};${y}`;
      child.stdin.write(report + 'M' + report + 'm');
    };
    await until('\x1b[?1002h\x1b[?1006h');
    click(5, 17); // Start
    await waitState(s => s.timer.running);
    click(16, 17); // Pause
    await waitState(s => !s.timer.running);
    click(19, 6); // Volume +
    await waitState(s => s.settings.volume === 53);
    click(21, 5); // Pause music
    await waitState(s => !s.music.playing);
    output = '';
    click(59, 9); // Webcam tab
    await until('5 WEBCAM');
    click(91, 12); // Far right of the wider track
    await waitState(s => s.settings.camX === 100);
    // Grab the lower half, cross another slider after redraw and drag past both ends.
    child.stdin.write('\x1b[<0;20;13M');
    await waitState(s => s.settings.camX === 0);
    child.stdin.write('\x1b[<32;56;14M');
    const dragged = await waitState(s => s.settings.camX === 51);
    assert.equal(dragged.settings.camY, switched.settings.camY);
    child.stdin.write('\x1b[<32;98;15M');
    await waitState(s => s.settings.camX === 100);
    child.stdin.write('\x1b[<32;38;12M\x1b[<32;27;12M\x1b[<0;1;12m');
    await waitState(s => s.settings.camX === 0);
    child.stdin.write('\x1b[<32;91;12M');
    click(5, 26); // Unlock ratio
    const unlocked = await waitState(s => !s.settings.camLock);
    assert.equal(unlocked.settings.camX, 0);
    click(43, 26); // Hide
    await waitState(s => s.webcam === 'hidden');
    output = '';
    click(5, 9); // Local tab
    await until('2 tracks ready');
    click(4, 14); // Play A
    await waitState(s => s.music.playing && s.music.current.title === 'A');
    click(4, 15, 2); // Append B
    await waitState(s => s.music.queueLength === 3);
    click(4, 15, 64); // Scroll up to A
    click(95, 14); // Full row is clickable
    await waitState(s => s.music.queueLength === 2);
    click(4, 14, 65); // Scroll down to B
    child.stdin.write('\r');
    await waitState(s => s.music.current.title === 'B');
    output = '';
    click(5, 11); // Search
    await until('SEARCH:');
    child.stdin.write('q');
    await until('SEARCH: q');
    click(16, 11); // Clear
    await until('Filter:');
    click(97, 30); // Quit
    const [code] = await exit;
    assert.equal(code, 0, output);
    assert.ok(output.includes('\x1b[?1006l\x1b[?1002l'));
    assert.ok(output.includes('\x1b[?25h'));
    assert.ok(output.includes('\x1b[?1049l'));
  } finally {
    if (child.exitCode === null) { process.kill(-child.pid!, 'SIGTERM'); await exit; }
    await rm(folder, { recursive: true, force: true });
  }
});

test('a 5,001-track library can start at any highlighted row', () => {
  const [track] = parseOpenLofi(JSON.stringify({ tracks: [{ title: 'A', category: 'Music', filename: 'a.mp3' }] }));
  const rows = Array.from({ length: 5001 }, (_, i) => ({ ...track, id: String(i) }));
  for (const cursor of [0, 2500, 5000]) {
    const { ids, index } = queueSelection(rows, cursor);
    assert.equal(ids.length, 5000);
    assert.equal(ids[index], rows[cursor].id);
  }
});

test('mouse input joins partial reports, preserves releases and ignores pasted sequences', () => {
  const events: [number, number, number, boolean][] = [];
  const input = mouseInput((...event) => events.push(event));
  input('abc\x1b');
  input('[<0;2;');
  input('5M\x1b[<0;2;5m\x1b[<65;10;20M\x1b[20');
  input('0~\x1b[<0;1;2M\x1b[201~');
  assert.deepEqual(events, [[0, 1, 4, false], [0, 1, 4, true], [65, 9, 19, false]]);
});
