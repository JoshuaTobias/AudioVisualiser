// Scores the minimum-duration gate: node eval_gate.js <note-engine.js> <testset dir>
// Detection runs at 120 Hz; each gate setting is applied to the same detections
// and scored at the 30 fps ground-truth frames. "onsets/note" = detected note-ons
// per real note-on (1.0 is ideal; above means flicker / fragmented notes).
const fs = require("fs"), path = require("path");
const NE = require(process.argv[2]);
const dir = process.argv[3];
const SR = 48000, GT_FPS = 30, RATE = 120, HOP = SR / RATE, LOOK = 3000, DUR = 30;
const GATES = process.env.GATES ? JSON.parse(process.env.GATES) : [0, 0.03, 0.05, 0.07, 0.1, 0.15];
const names = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json")));
const tot = GATES.map(() => ({ tp: 0, fp: 0, fn: 0, on: 0 })); let gtOn = 0;
const groups = {};
for (const name of names) {
  const b = fs.readFileSync(path.join(dir, name + ".f32"));
  const y = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const gt = fs.readFileSync(path.join(dir, name + "_gt.bin"));
  const nGt = Math.min(DUR * GT_FPS, gt.length / 84), nDet = Math.floor((nGt / GT_FPS) * RATE);
  const eng = new NE(SR), det = [];
  for (let f = 0; f < nDet; f++) det.push(Float32Array.from(eng.analyze(y, Math.min(y.length, (f + 1) * HOP + LOOK)).notes));
  let go = 0; for (let f = 0; f < nGt; f++) for (let n = 0; n < 84; n++) if (gt[f * 84 + n] && (f === 0 || !gt[(f - 1) * 84 + n])) go++;
  gtOn += go;
  GATES.forEach((g, gi) => {
    const gate = new NE.DurationGate(84, { minDuration: g }), s = { tp: 0, fp: 0, fn: 0, on: 0 };
    let prev = new Uint8Array(84), outs = [];
    for (let f = 0; f < nDet; f++) {
      const o = gate.process(det[f], 1 / RATE);
      for (let n = 0; n < 84; n++) { const d = o[n] > 0 ? 1 : 0; if (d && !prev[n]) s.on++; prev[n] = d; }
      outs.push(Uint8Array.from(o, (v) => (v > 0 ? 1 : 0)));
    }
    for (let f = 0; f < nGt; f++) {
      const o = outs[Math.min(nDet - 1, Math.round(((f + 1) / GT_FPS) * RATE) - 1)];
      for (let n = 0; n < 84; n++) { const G = gt[f * 84 + n] > 0, D = o[n] > 0;
        if (G && D) s.tp++; else if (D) s.fp++; else if (G) s.fn++; }
    }
    for (const k in s) tot[gi][k] += s[k];
    const grp = name.startsWith("bumblebee") ? "bumblebee (fast)" : "others";
    groups[grp] = groups[grp] || GATES.map(() => ({ tp: 0, fp: 0, fn: 0, on: 0, gto: 0 }));
    for (const k in s) groups[grp][gi][k] += s[k];
    groups[grp][gi].gto += go;
  });
  process.stderr.write(".");
}
const f1 = (s) => (2 * s.tp) / (2 * s.tp + s.fp + s.fn);
console.log("\ngate     F1     P      R    onsets/note | others F1 | bumblebee F1");
GATES.forEach((g, gi) => {
  const s = tot[gi];
  console.log(`${String(g * 1000).padStart(3)}ms  ${f1(s).toFixed(3)}  ${(s.tp / (s.tp + s.fp)).toFixed(3)}  ${(s.tp / (s.tp + s.fn)).toFixed(3)}    ${(s.on / gtOn).toFixed(2)}     |   ${f1(groups["others"][gi]).toFixed(3)}   |   ${f1(groups["bumblebee (fast)"][gi]).toFixed(3)}`);
});
