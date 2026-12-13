import { spawn, type ChildProcess } from 'node:child_process';
import { readdir, readFile, realpath } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import type { WebcamState } from '../shared.js';

type Camera = { path: string; kind: 'virtual' | 'physical' | 'test' };

async function deviceKind(id: string) {
  const sys = await realpath('/sys/class/video4linux/' + id);
  return sys.startsWith('/sys/devices/virtual/video4linux/') ? 'virtual' : 'physical';
}

export async function cameras() {
  const root = '/sys/class/video4linux';
  const devices: (Camera & { name: string })[] = [];
  for (const id of (await readdir(root).catch(() => [])).sort()) {
    if (!/^video\d+$/.test(id)) continue;
    const field = (name: string) => readFile(`${root}/${id}/${name}`, 'utf8').then(s => s.trim()).catch(() => '');
    if (await field('index') !== '0') continue;
    const kind = await deviceKind(id).catch(() => null);
    if (kind) devices.push({ path: '/dev/' + id, name: await field('name'), kind });
  }
  return devices;
}

export async function cameraDevice(choice: string): Promise<Camera> {
  if (choice === 'test') return { path: choice, kind: 'test' };
  if (choice === 'dell' || choice === 'obs') {
    const matches = (await cameras()).filter(d => choice === 'obs'
      ? d.kind === 'virtual' : d.kind === 'physical' && /dell/i.test(d.name));
    if (choice === 'obs' && !matches.length) throw Error('No virtual camera found. Load v4l2loopback and start OBS Virtual Camera.');
    if (matches.length !== 1) throw Error('Select one camera with --list-webcams and --webcam /dev/videoN.');
    return matches[0];
  }
  const path = await realpath(choice);
  if (!/^\/dev\/video\d+$/.test(path)) throw Error('Choose a Linux video device with --list-webcams.');
  return { path: choice, kind: await deviceKind(path.slice(5)) };
}

export function captureArgs({ kind, path }: Camera) {
  if (kind === 'test') return ['-re', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-c:v', 'mjpeg'];
  if (kind === 'virtual') {
    // Keep OBS timestamps. Slice threads encode the current frame together
    // without waiting for the next frame to arrive.
    return ['-f', 'v4l2', '-i', path, '-fps_mode', 'passthrough',
      '-c:v', 'mjpeg', '-q:v', '4', '-thread_type', 'slice', '-threads', '4'];
  }
  return ['-f', 'v4l2', '-input_format', 'mjpeg', '-video_size', '1920x1080',
    '-framerate', '30', '-i', path, '-c:v', 'copy'];
}

// FFmpeg emits a multipart stream. Fan out only complete parts so a slow
// viewer can skip a frame without corrupting another viewer's feed.
export class Webcam {
  private viewers = new Set<ServerResponse>();
  private child?: ChildProcess;
  private retry?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setTimeout>;
  state: WebcamState;
  error = '';
  constructor(private device: Camera) {
    this.state = 'ready';
  }

  show(visible: boolean) {
    if (visible) {
      if (this.state === 'hidden') this.state = 'ready';
      return;
    }
    this.state = 'hidden';
    this.stop();
    for (const viewer of this.viewers) viewer.end();
    this.viewers.clear();
  }

  subscribe(res: ServerResponse) {
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=ffmpeg',
      'Cache-Control': 'no-store',
    });
    res.socket?.setNoDelay(true);
    res.flushHeaders();
    res.write('--ffmpeg\r\n');
    this.viewers.add(res);
    res.once('close', () => {
      this.viewers.delete(res);
      if (!this.viewers.size) this.stop();
    });
    if (!this.child && !this.retry) this.start();
  }

  private stop() {
    this.error = '';
    clearTimeout(this.retry);
    clearTimeout(this.watchdog);
    this.retry = undefined;
    this.child?.kill('SIGKILL');
    this.child = undefined;
    if (this.state !== 'hidden') this.state = 'ready';
  }

  private start() {
    const input = captureArgs(this.device);
    const child = spawn('ffmpeg', ['-nostdin', '-loglevel', 'error', ...input, '-an', '-flush_packets', '1', '-f', 'mpjpeg', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    let diagnostic = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-4096); });
    this.watchdog = setTimeout(() => child.kill('SIGKILL'), 6000);
    const boundary = Buffer.from('--ffmpeg\r\n');
    let pending = Buffer.alloc(0);
    child.stdout.on('data', (chunk: Buffer) => {
      if (child !== this.child) return;
      pending = Buffer.concat([pending, chunk]);
      let end: number;
      while ((end = pending.indexOf(boundary, boundary.length)) !== -1) {
        const part = pending.subarray(boundary.length, end + boundary.length);
        pending = pending.subarray(end);
        this.watchdog?.refresh();
        this.error = '';
        this.state = 'live';
        for (const viewer of this.viewers) {
          if (!viewer.writableNeedDrain) viewer.write(part);
        }
      }
      if (pending.length > 8 * 1024 * 1024) child.kill('SIGKILL');
    });
    const failed = (missing = false) => {
      if (child !== this.child) return;
      this.stop();
      this.state = 'error';
      this.error = missing ? 'FFmpeg is missing. Install it and check PATH.'
        : /permission denied/i.test(diagnostic) ? 'Camera access denied. Check Linux video device permissions.'
        : this.device.kind === 'virtual' ? 'Waiting for virtual video. In OBS, select the camera source and click Start Virtual Camera.'
        : /device or resource busy/i.test(diagnostic) ? 'Camera busy. Use --webcam obs to share it with OBS, or close the other camera app.'
        : /no such (file|device)/i.test(diagnostic) ? 'Camera disconnected. Reconnect it or check --list-webcams.'
        : 'No video. Check that the device supports 1080p MJPEG at 30 fps.';
      this.retry = setTimeout(() => {
        this.retry = undefined;
        if (this.viewers.size) this.start();
      }, 3000);
    };
    child.once('error', (err: NodeJS.ErrnoException) => failed(err.code === 'ENOENT'));
    child.once('close', () => failed());
  }
}
