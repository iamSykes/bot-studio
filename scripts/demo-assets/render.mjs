// Draws the demo pictures and videos with a tiny ray marcher. Only needed to regenerate them:
//   node scripts/demo-assets/render.mjs before|after|clip|playblast
import { spawn } from 'node:child_process';
import path from 'node:path';

const mode = process.argv[2];
const M = { before: [960, 540, 1, 1], after: [960, 540, 1, 1], clip: [480, 270, 12, 30], playblast: [270, 480, 24, 4] }[mode];
if (!M) throw new Error('usage: render.mjs before|after|clip|playblast');
const [W, H, FPS, SECS] = M;
const out = path.join(import.meta.dirname, mode === 'clip' || mode === 'playblast' ? `${mode}.mp4` : `${mode}.png`);
const args = mode === 'clip' ? ['-vf', 'scale=960:540:flags=lanczos', '-c:v', 'libx264', '-crf', '24', '-g', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
  : mode === 'playblast' ? ['-vf', 'scale=1080:1920:flags=lanczos', '-c:v', 'libx264', '-crf', '24', '-g', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'] : ['-frames:v', '1'];
const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-', ...args, out], { stdio: ['pipe', 'inherit', 'inherit'] });

const { min, max, abs, hypot, sin, cos, floor, exp, PI } = Math;
const box = (x, y, z, a, b, c) => { const p = abs(x) - a, q = abs(y) - b, r = abs(z) - c; return hypot(max(p, 0), max(q, 0), max(r, 0)) + min(max(p, q, r), 0); };
const smooth = (a, b, x) => { const t = min(1, max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
let hero = { x: 0, y: 0, z: 0, swing: 0, squash: 1 }, mat = 0;
function scene(x, y, z) {
  let d = y; mat = 0;
  const wall = 3.4 - abs(x); if (wall < d) { d = wall; mat = 1; }
  const roof = 4.6 - y; if (roof < d) { d = roof; mat = 1; }
  const cz = z - 5 * floor(z / 5 + 0.5), px = abs(x) - 2.7;
  let p = min(box(px, y - 2.3, cz, 0.36, 2.3, 0.36), box(px, y - 0.2, cz, 0.5, 0.2, 0.5) - 0.03, box(px, y - 4.2, cz, 0.55, 0.22, 0.5));
  if (p < d) { d = p; mat = 2; }
  p = box(x, y - 4.35, cz, 3.4, 0.22, 0.3); if (p < d) { d = p; mat = 2; }
  p = hypot(px + 0.52, (y - 2.35) * 0.6, cz) - 0.11; if (p < d) { d = p; mat = 4; }
  const hx = x - hero.x, hy = (y - hero.y) / hero.squash, hz = z - hero.z;
  if (hypot(hx, hy - 0.9, hz) < 1.8) {
    const s = hero.swing;
    p = min(box(hx, hy - 1.02, hz, 0.24, 0.32, 0.13), box(hx, hy - 1.56, hz, 0.17, 0.17, 0.17)) - 0.05;
    for (const side of [-1, 1]) {
      const a = s * side;
      const leg = (hy - 0.68), lz = hz * cos(a) + leg * sin(a), ly = leg * cos(a) - hz * sin(a);
      p = min(p, box(hx - side * 0.14, ly + 0.32, lz, 0.1, 0.32, 0.1) - 0.02);
      const arm = hy - 1.3, az = hz * cos(-a) + arm * sin(-a), ay = arm * cos(-a) - hz * sin(-a);
      p = min(p, box(hx - side * 0.4, ay + 0.28, az, 0.08, 0.3, 0.09) - 0.02);
    }
    if (p < d) { d = p; mat = 3; }
  }
  return d;
}
const COLOR = [[0.42, 0.4, 0.44], [0.36, 0.35, 0.4], [0.5, 0.47, 0.46], [0.25, 0.5, 0.72], [1, 0.7, 0.3]];
const frame = Buffer.alloc(W * H * 3);
function draw(cam) {
  const lit = mode === 'after' || mode === 'clip', clay = mode === 'playblast';
  const fx = cam.tx - cam.x, fy = cam.ty - cam.y, fz = cam.tz - cam.z, fl = hypot(fx, fy, fz), f = [fx / fl, fy / fl, fz / fl];
  const rl = hypot(f[2], f[0]), r = [f[2] / rl, 0, -f[0] / rl];
  const up = [-f[1] * f[0], 1 - f[1] * f[1], -f[1] * f[2]], ul = hypot(...up), u = up.map((v) => v / ul);
  const AA = mode === 'clip' ? 1 : 2;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    let R = 0, G = 0, B = 0;
    for (let s = 0; s < AA * AA; s++) {
      const sx = ((i + (s % AA + 0.5) / AA) * 2 - W) / H * cam.fov, sy = (H - (j + (floor(s / AA) + 0.5) / AA) * 2) / H * cam.fov;
      let dx = f[0] + r[0] * sx + u[0] * sy, dy = f[1] + u[1] * sy, dz = f[2] + r[2] * sx + u[2] * sy; const l = hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
      let t = 0.05, d = 0; for (let k = 0; k < 90 && t < 40; k++) { d = scene(cam.x + dx * t, cam.y + dy * t, cam.z + dz * t); if (d < 0.002 * t) break; t += d; }
      const x = cam.x + dx * t, y = cam.y + dy * t, z = cam.z + dz * t; scene(x, y, z); const m = mat, e = 0.004;
      let nx = scene(x + e, y, z) - scene(x - e, y, z), ny = scene(x, y + e, z) - scene(x, y - e, z), nz = scene(x, y, z + e) - scene(x, y, z - e); const nl = hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      let c = clay ? (m === 3 ? [0.62, 0.62, 0.66] : [0.4, 0.4, 0.43]) : COLOR[m];
      const ao = min(1, max(0.15, scene(x + nx * 0.35, y + ny * 0.35, z + nz * 0.35) / 0.35));
      if (!clay && m !== 3 && m !== 4) { const by = floor(y / 0.55), v = m === 0 ? floor(x / 0.9) * 3 + floor(z / 0.9) * 7 : by * 5 + floor((z + x + (by & 1) * 0.5) / 1.1) * 3; const n = abs(sin(v * 12.9898) * 43758.5453) % 1; c = c.map((q) => q * (0.8 + n * 0.35)); }
      let a = [0, 0, 0];
      if (lit) {
        const zi = floor(z / 5 + 0.5);
        a = [0.05, 0.055, 0.1].map((q) => q * ao);
        for (let k = zi - 1; k <= zi + 1; k++) for (const side of [-1, 1]) {
          const lx = side * 1.95 - x, ly = 2.55 - y, lz = k * 5 - z, q = lx * lx + ly * ly + lz * lz, w = max(0, (nx * lx + ny * ly + nz * lz) / Math.sqrt(q)) * 2.6 / (0.5 + q) * (0.35 + ao * 0.65);
          a[0] += w * 1.25; a[1] += w * 0.66; a[2] += w * 0.27;
        }
        if (m === 4) a = [3, 2.2, 1.1];
      } else { const w = (0.55 + 0.3 * ny + 0.15 * nx) * (clay ? 0.35 + ao * 0.65 : 0.8); a = [w, w, w * 1.04]; }
      const fog = 1 - exp(-t * (lit ? 0.055 : 0.02)), fc = lit ? [0.045, 0.04, 0.075] : clay ? [0.3, 0.3, 0.33] : [0.45, 0.46, 0.5];
      R += c[0] * a[0] * (1 - fog) + fc[0] * fog; G += c[1] * a[1] * (1 - fog) + fc[1] * fog; B += c[2] * a[2] * (1 - fog) + fc[2] * fog;
    }
    const tone = (v) => { v /= AA * AA; if (lit) v = v / (1 + v * 0.55); return 255 * min(1, max(0, v)) ** (1 / 2.2); }, o = (j * W + i) * 3;
    frame[o] = tone(R); frame[o + 1] = tone(G); frame[o + 2] = tone(B);
  }
  return Buffer.from(frame);
}
for (let n = 0; n < FPS * SECS; n++) {
  const t = n / FPS;
  let cam;
  if (mode === 'clip') {
    // Walks the hall, drifts into a pillar at 14 s, slips through the wall at 21 s.
    const into = smooth(12, 14, t) * (1 - smooth(16, 18, t)), through = smooth(20, 21.5, t) * (1 - smooth(25, 27, t));
    hero = { x: into * 2.5 - through * 3.5, y: abs(sin(t * 6)) * 0.04, z: t * 1.6, swing: sin(t * 6) * 0.55, squash: 1 };
    cam = { x: 0.7, y: 2.3, z: hero.z - 4.4, tx: hero.x * 0.35, ty: 1.2, tz: hero.z + 1.5, fov: 0.62 };
  } else if (mode === 'playblast') {
    const p = (t % 2) / 2, air = smooth(0.25, 0.3, p) * (1 - smooth(0.7, 0.75, p)), h = air * max(0, sin((p - 0.25) / 0.5 * PI)) * 1.25;
    hero = { x: 0, y: h, z: 0, swing: air * 0.7, squash: 1 - (smooth(0.08, 0.2, p) * (1 - smooth(0.24, 0.3, p)) + smooth(0.73, 0.78, p) * (1 - smooth(0.8, 0.95, p))) * 0.22 };
    cam = { x: 1.6 - t * 0.35, y: 1.5, z: -4.6, tx: 0, ty: 1.35, tz: 0, fov: 0.62 };
  } else { hero = { x: 0.35, y: 0, z: 2.4, swing: 0.45, squash: 1 }; cam = { x: -0.6, y: 1.75, z: -3.2, tx: 0.2, ty: 1.7, tz: 4, fov: 0.7 }; }
  if (!ff.stdin.write(draw(cam))) await new Promise((r) => ff.stdin.once('drain', r));
}
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
