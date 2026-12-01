/* Measures live.js's remote-movement smoothing against a jittery, lossy network.
   Takes the real Track class out of live.js, feeds it a fast curved drag sent at 20 Hz with random
   0–60 ms delays and 10% packet loss, samples it at 60 fps like the screen does, and compares with
   naively jumping to the newest packet.   Run: node scripts/live-smoothing-test.mjs */
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../live.js', import.meta.url), 'utf8');
const consts = ['INTERP_DELAY', 'MAX_EXTRAP', 'BUF'].map(n => src.match(new RegExp(`const ${n} = [^;]+;`))[0]).join('\n');
const cls = src.slice(src.indexOf('class Track'), src.indexOf('/* ---------- UI ---------- */'));
const Track = new Function(`${consts}\n${cls}\nreturn Track;`)();

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const path = t => ({ x: 600 * Math.min(1, t / 1200), y: 140 * Math.sin(Math.min(1, t / 1200) * Math.PI) });   // a 1.2 s swoop

const packets = [];
for (let t = 0; t <= 1200; t += 50) {
  if (t > 0 && t < 1200 && rnd() < 0.1) continue;                       // lost
  packets.push({ sent: t, arrive: t + 40 + rnd() * 60, ...path(t), final: t === 1200 });
}
packets.sort((a, b) => a.arrive - b.arrive);

function run(useTrack) {
  const tr = new Track();
  let naive = null, q = 0, prev = null, maxJump = 0, jerks = 0, frames = 0, err = 0;
  const offset = 100;                                                      // receiver clock = sender + offset (min-delay estimate)
  for (let now = 0; now <= 2000; now += 1000 / 60) {
    while (q < packets.length && packets[q].arrive <= now) {
      const p = packets[q++];
      tr.push(p.sent + offset, p.x, p.y); tr.final = p.final;
      naive = { x: p.x, y: p.y };
    }
    const pos = useTrack ? tr.sample(now) : naive;
    if (!pos) continue;
    if (prev) {
      const d = Math.hypot(pos.x - prev.x, pos.y - prev.y);
      maxJump = Math.max(maxJump, d);
      if (d > 25) jerks++;                                                  // a visible hop at 60 fps
    }
    frames++;
    prev = { x: pos.x, y: pos.y };
  }
  const end = path(1200);
  err = Math.hypot(prev.x - end.x, prev.y - end.y);
  return { maxJump: +maxJump.toFixed(1), jerks, finalErrorPx: +err.toFixed(2) };
}

const naive = run(false), smooth = run(true);
console.log('packets delivered:', packets.length, '(of 25, rest lost)');
console.log('jump to newest packet :', naive);
console.log('live.js interpolation :', smooth);
const ok = smooth.maxJump < naive.maxJump / 2 && smooth.jerks === 0 && smooth.finalErrorPx < 0.5;
console.log(ok ? '\n✓ smooth, no visible hops, lands exactly on the drop point' : '\n✗ smoothing not good enough');
process.exit(ok ? 0 : 1);
