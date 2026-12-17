// node eval.js <engine.js> <testset dir> [jsonOpts]
const fs = require("fs"), path = require("path");
const NoteEngine = require(process.argv[2]);
const dir = process.argv[3];
const opts = process.argv[4] ? JSON.parse(process.argv[4]) : {};
const SR = 48000, FPS = 30, DUR = 30, HOP = SR / FPS, LOOK = +(process.env.LOOK || 3000);
const names = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json")));
let tot = { tp: 0, fp: 0, fn: 0 }, btot = { tp: 0, fp: 0, fn: 0 };
const f1 = (s) => (2 * s.tp) / (2 * s.tp + s.fp + s.fn);
const t0 = Date.now(); let frames = 0;
for (const name of names) {
  const b = fs.readFileSync(path.join(dir, name + ".f32"));
  const y = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const gt = fs.readFileSync(path.join(dir, name + "_gt.bin"));
  const nF = Math.min(DUR * FPS, gt.length / 84);
  const eng = new NoteEngine(SR, opts);
  const s = { tp: 0, fp: 0, fn: 0 }, bs = { tp: 0, fp: 0, fn: 0 };
  for (let f = 0; f < nF; f++) {
    const end = Math.min(y.length, Math.round((f + 1) * HOP + LOOK));
    const { raw, notes } = eng.analyze(y, end); frames++;
    let rm = 0; for (let n = 0; n < 84; n++) rm = Math.max(rm, raw[n]);
    for (let n = 0; n < 84; n++) {
      const g = gt[f * 84 + n] > 0, d = notes[n] > 0, bd = rm > 0 && raw[n] / rm > 0.6;
      if (g && d) s.tp++; else if (d) s.fp++; else if (g) s.fn++;
      if (g && bd) bs.tp++; else if (bd) bs.fp++; else if (g) bs.fn++;
    }
  }
  for (const k in s) { tot[k] += s[k]; btot[k] += bs[k]; }
  console.log(name.padEnd(22), "F1", f1(s).toFixed(3), " P", (s.tp / (s.tp + s.fp)).toFixed(2), "R", (s.tp / (s.tp + s.fn)).toFixed(2), "  | raw-CQT baseline F1", f1(bs).toFixed(3));
}
console.log("OVERALL F1", f1(tot).toFixed(3), "P", (tot.tp / (tot.tp + tot.fp)).toFixed(3), "R", (tot.tp / (tot.tp + tot.fn)).toFixed(3), " | baseline F1", f1(btot).toFixed(3), " | ms/frame", ((Date.now() - t0) / frames).toFixed(2));
