/*
 * note-engine.js — real-time polyphonic note detection for any instrument.
 *
 * Pipeline (per analysis frame):
 *   1. Constant-Q transform: one Hann-windowed DFT bin per semitone, each with
 *      its own window length. Windows are 2*Q periods long, which puts the
 *      first Hann null exactly on the neighbouring semitone, so adjacent notes
 *      don't bleed into each other.
 *   2. Noise floor removal: subtract a local (±half-octave) median so that
 *      broadband content (drums, noise, reverb wash) drops out and only tonal
 *      peaks survive. Then compress amplitudes (x^p) so quieter accompaniment
 *      is still visible next to a loud melody.
 *   3. Harmonic salience: every pitched instrument produces overtones at
 *      f, 2f, 3f, 4f, ... which land 0, 12, 19, 24, 28, 31, 34, 36, 38, 40
 *      semitones above the fundamental. A candidate note's salience is the weighted sum of
 *      energy at those positions, weighted down if the fundamental itself is
 *      missing (which stops "phantom" notes an octave below).
 *   4. Iterative extraction (after Klapuri 2006): take the most salient note,
 *      subtract its overtone series from the spectrum (smoothed so a real note
 *      that shares an overtone isn't erased), and repeat until what remains is
 *      too weak. What's left is the set of fundamentals actually being played.
 *
 * Works in the browser (global `NoteEngine`) and Node (module.exports).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NoteEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const NOTE_NAMES = ["A", "A#", "B", "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#"];
  const Q = 1 / (Math.pow(2, 1 / 12) - 1); // ≈16.82 cycles per semitone bandwidth
  const HARMONIC_OFFSETS = [];
  for (let h = 1; h <= 16; h++) HARMONIC_OFFSETS.push(Math.round(12 * Math.log2(h)));

  /** Piano label for 0-based key index (0 = A0). Same as utils.piano_label. */
  function pianoLabel(i) {
    const name = NOTE_NAMES[i % 12];
    const octave = i % 12 < 3 ? Math.floor(i / 12) : Math.floor(i / 12) + 1;
    return name + octave;
  }

  const DEFAULTS = {
    a4: 440,
    numKeys: 84, // A0 .. G#7, matches the Manim spiral
    firstMidi: 21, // A0
    bufferSize: 32768, // longest analysis window (samples)
    qMult: 2, // window = qMult * Q periods; 2 => neighbour semitone on Hann null
    harmonics: 10, // overtones considered per note
    weightExp: 0, // overtone weight h^-weightExp; 0 (flat) avoids octave-up errors
    floorRadius: 6, // ± bins for local noise-floor median
    floorMult: 1.5, // peak must exceed this × local median
    gateDb: -70, // ignore bins quieter than this (dBFS)
    compress: 0.6, // amplitude exponent before harmonic analysis
    fundamentalRatio: 0.25, // fundamental must be ≥ this × strongest overtone for full credit
    maxPolyphony: 10,
    stopRatio: 0.18, // stop when salience < this × strongest note's salience
    minSalience: 0.004, // absolute stop threshold
    leak: 0.25, // fraction of a picked note removed from its ±1 semitone neighbours
  };

  class NoteEngine {
    constructor(sampleRate, opts = {}) {
      this.sampleRate = sampleRate;
      this.opts = Object.assign({}, DEFAULTS, opts);
      this._build();
    }

    setOptions(opts) {
      const rebuild = ["a4", "bufferSize", "qMult", "numKeys", "firstMidi", "harmonics", "weightExp"].some(
        (k) => k in opts && opts[k] !== this.opts[k]
      );
      Object.assign(this.opts, opts);
      if (rebuild) this._build();
    }

    _build() {
      const o = this.opts;
      const sr = this.sampleRate;
      const nyquistMidi = 69 + 12 * Math.log2((sr * 0.45) / o.a4);
      // Analyse enough bins above the top key to see its overtones.
      const topMidi = Math.min(o.firstMidi + o.numKeys - 1 + HARMONIC_OFFSETS[o.harmonics - 1], Math.floor(nyquistMidi));
      this.numBins = topMidi - o.firstMidi + 1;
      this.kernels = [];
      for (let k = 0; k < this.numBins; k++) this.kernels.push(this._kernel(o.firstMidi + k));
      this._fine = null; // spectrum() kernels, rebuilt on demand
      // Overtone weights. Klapuri's 1/h-style decay made the octave above a
      // note win whenever its 2nd harmonic was louder than the fundamental
      // (piano bass, strings, brass); flat weights fixed most of those.
      this.weights = new Float32Array(o.harmonics);
      for (let h = 1; h <= o.harmonics; h++) this.weights[h - 1] = Math.pow(h, -o.weightExp);
      this.amp = new Float32Array(this.numBins);
      this.spec = new Float32Array(this.numBins);
      this.raw = new Float32Array(o.numKeys);
      this.notes = new Float32Array(o.numKeys);
      this._sal = new Float32Array(o.numKeys);
      this._tmp = new Float32Array(2 * o.floorRadius + 1);
    }

    /** Hann-windowed complex sinusoid for a (possibly fractional) MIDI pitch. */
    _kernel(midi) {
      const o = this.opts, sr = this.sampleRate;
      const f = o.a4 * Math.pow(2, (midi - 69) / 12);
      const N = Math.min(o.bufferSize, Math.round((o.qMult * Q * sr) / f));
      const re = new Float32Array(N);
      const im = new Float32Array(N);
      let wsum = 0;
      for (let i = 0; i < N; i++) wsum += 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
      const norm = 2 / wsum; // full-scale sine at bin centre → amplitude 1
      for (let i = 0; i < N; i++) {
        const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)) * norm;
        const ph = (2 * Math.PI * f * i) / sr;
        re[i] = w * Math.cos(ph);
        im[i] = w * Math.sin(ph);
      }
      return { N, re, im, f };
    }

    /**
     * Unfiltered spectrum: `perKey` evenly spaced frequencies across each key
     * (key i spans pitch i−½ … i+½), so energy between keys (vibrato, bends,
     * detuning) shows up too. Returns { db, levelDb }: db is a Float32Array of
     * length numKeys·perKey in dBFS (a full-scale sine reads 0 dB).
     */
    spectrum(buf, perKey = 1, end = buf.length) {
      const o = this.opts;
      if (!this._fine || this._fine.perKey !== perKey) {
        const kernels = [];
        for (let j = 0; j < o.numKeys * perKey; j++)
          kernels.push(this._kernel(o.firstMidi - 0.5 + (j + 0.5) / perKey));
        this._fine = { perKey, kernels, db: new Float32Array(kernels.length) };
      }
      const { kernels, db } = this._fine;
      for (let j = 0; j < kernels.length; j++) {
        const a = kernelAmp(buf, end, kernels[j]);
        db[j] = 20 * Math.log10(a + 1e-9);
      }
      return { db, levelDb: levelDb(buf, end) };
    }

    /** Minimum number of samples analyze() needs. */
    get requiredSamples() {
      return this.kernels[0].N;
    }

    /**
     * Analyse the most recent audio. `buf` holds samples in time order; the
     * newest sample is at buf[end-1] (end defaults to buf.length).
     * Returns { raw, notes, levelDb } — Float32Arrays of length numKeys.
     * `raw` is the plain constant-Q spectrum (0..1-ish), `notes` the strength
     * of each detected fundamental (0 if not detected).
     */
    analyze(buf, end = buf.length) {
      const o = this.opts;
      const { amp, spec, raw, notes, kernels } = this;
      const nb = this.numBins;

      // 1. Constant-Q magnitudes
      for (let k = 0; k < nb; k++) amp[k] = kernelAmp(buf, end, kernels[k]);

      // 2. Noise floor removal + compression
      const gate = Math.pow(10, o.gateDb / 20);
      const R = o.floorRadius, tmp = this._tmp;
      for (let k = 0; k < nb; k++) {
        let c = 0;
        for (let j = k - R; j <= k + R; j++) if (j >= 0 && j < nb) tmp[c++] = amp[j];
        const med = median(tmp, c);
        const a = amp[k];
        const p = a < gate ? 0 : a - o.floorMult * med;
        spec[k] = p > 0 ? Math.pow(p, o.compress) : 0;
      }
      for (let n = 0; n < o.numKeys; n++) raw[n] = amp[n] > gate ? Math.pow(amp[n], o.compress) : 0;

      // 3 + 4. Iterative harmonic extraction
      notes.fill(0);
      const H = o.harmonics, sal = this._sal;
      let first = 0;
      for (let iter = 0; iter < o.maxPolyphony; iter++) {
        let best = -1, bestSal = 0;
        for (let n = 0; n < o.numKeys; n++) {
          if (notes[n] > 0) { sal[n] = 0; continue; }
          const fund = spec[n];
          if (fund <= 0) { sal[n] = 0; continue; }
          const w = this.weights;
          let s = 0, maxH = fund;
          for (let h = 0; h < H; h++) {
            const b = n + HARMONIC_OFFSETS[h];
            if (b >= nb) break;
            const v = spec[b];
            s += w[h] * v;
            if (v > maxH) maxH = v;
          }
          s *= Math.min(1, fund / (o.fundamentalRatio * maxH));
          sal[n] = s;
          if (s > bestSal) { bestSal = s; best = n; }
        }
        if (best < 0) break;
        if (iter === 0) first = bestSal;
        if (bestSal < o.minSalience || bestSal < o.stopRatio * first) break;
        notes[best] = bestSal;

        // subtract the note's overtone series, with spectral smoothing so a
        // genuinely louder note sharing an overtone keeps its excess energy
        const a = new Float32Array(H);
        for (let h = 0; h < H; h++) {
          const b = best + HARMONIC_OFFSETS[h];
          a[h] = b < nb ? spec[b] : 0;
        }
        for (let h = 0; h < H; h++) {
          const b = best + HARMONIC_OFFSETS[h];
          if (b >= nb) break;
          let rm = a[h];
          if (h > 0) {
            const nbAvg = (a[h - 1] + a[h] + (h + 1 < H ? a[h + 1] : a[h])) / 3;
            rm = Math.min(a[h], nbAvg);
          }
          spec[b] = Math.max(0, spec[b] - rm);
          // vibrato / detuning spills into neighbouring semitones
          if (b - 1 >= 0) spec[b - 1] = Math.max(0, spec[b - 1] - o.leak * rm);
          if (b + 1 < nb) spec[b + 1] = Math.max(0, spec[b + 1] - o.leak * rm);
        }
      }
      return { raw, notes, levelDb: levelDb(buf, end) };
    }
  }

  function kernelAmp(buf, end, { N, re, im }) {
    const off = end - N;
    if (off < 0) return 0;
    let sr = 0, si = 0;
    for (let i = 0; i < N; i++) {
      const x = buf[off + i];
      sr += x * re[i];
      si += x * im[i];
    }
    return Math.sqrt(sr * sr + si * si);
  }

  /** RMS level of the last ~40 ms, in dBFS. */
  function levelDb(buf, end) {
    let ss = 0;
    const n = Math.min(end, 2048);
    for (let i = end - n; i < end; i++) ss += buf[i] * buf[i];
    return 10 * Math.log10(ss / Math.max(1, n) + 1e-12);
  }

  function median(arr, n) {
    // insertion sort on a tiny array
    for (let i = 1; i < n; i++) {
      const v = arr[i];
      let j = i - 1;
      while (j >= 0 && arr[j] > v) { arr[j + 1] = arr[j]; j--; }
      arr[j + 1] = v;
    }
    return n & 1 ? arr[n >> 1] : 0.5 * (arr[(n >> 1) - 1] + arr[n >> 1]);
  }

  /**
   * Turns per-frame note strengths into smooth 0..1 display values:
   * automatic gain, fast attack, exponential release.
   */
  class NoteTracker {
    constructor(numKeys = 84, opts = {}) {
      this.opts = Object.assign({ attack: 0.02, release: 0.18, agcDecay: 4, gamma: 0.7 }, opts);
      this.values = new Float32Array(numKeys);
      this.agc = 1e-6;
    }
    update(strengths, dt) {
      const o = this.opts;
      let m = 0;
      for (let i = 0; i < strengths.length; i++) if (strengths[i] > m) m = strengths[i];
      // gain follows the loudest note instantly upward, drifts down over seconds
      this.agc = Math.max(m, this.agc * Math.exp(-dt / o.agcDecay), 1e-6);
      const ka = 1 - Math.exp(-dt / o.attack);
      const kr = 1 - Math.exp(-dt / o.release);
      for (let i = 0; i < strengths.length; i++) {
        const target = Math.pow(Math.min(1, strengths[i] / this.agc), o.gamma);
        const v = this.values[i];
        this.values[i] = v + (target - v) * (target > v ? ka : kr);
      }
      return this.values;
    }
  }

  /**
   * Minimum-duration gate: a value only passes once it has been present
   * (> threshold) for `minDuration` seconds in a row, which suppresses short
   * blips such as attack transients, percussion and one-frame misdetections.
   * Dropouts shorter than `gapTolerance` don't restart the count, and the last
   * value is held through them so a sustained note doesn't flicker.
   */
  class DurationGate {
    constructor(size, opts = {}) {
      this.opts = Object.assign({ minDuration: 0.05, gapTolerance: 0.03, threshold: 0 }, opts);
      this.resize(size);
    }
    resize(size) {
      this.on = new Float32Array(size); // seconds continuously present
      this.gap = new Float32Array(size); // seconds since last present
      this.held = new Float32Array(size);
      this.out = new Float32Array(size);
    }
    process(values, dt) {
      const { minDuration, gapTolerance, threshold } = this.opts;
      if (values.length !== this.on.length) this.resize(values.length);
      const { on, gap, held, out } = this;
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v > threshold) { on[i] += dt; gap[i] = 0; held[i] = v; }
        else { gap[i] += dt; if (gap[i] > gapTolerance) { on[i] = 0; held[i] = 0; } }
        out[i] = on[i] >= minDuration ? (v > threshold ? v : held[i]) : 0;
      }
      return out;
    }
  }

  /** Pitch class (0 = A … 11 = G#, matching the spiral's 12 segments) of a frequency. */
  function pitchClass(freq, a4 = 440) {
    const semis = Math.round(12 * Math.log2(freq / a4)); // semitones from A4
    return ((semis % 12) + 12) % 12;
  }

  /**
   * Smooths values across the spiral's layers (octaves): every key is blended
   * with the same pitch class in neighbouring rings, i.e. the keys `step`
   * entries away (step = 12 for keys, 12·bandsPerKey for spectrum bands).
   * Uses a peak-preserving max with geometric fall-off spread^|d|, so a lone
   * note keeps its brightness and casts a fading glow into the rings beside
   * it; spread = 1 lights every octave of a pitch class equally (chroma).
   */
  function blendOctaves(values, step, spread, out = new Float32Array(values.length)) {
    const n = values.length;
    for (let i = 0; i < n; i++) {
      let m = values[i];
      for (let w = spread, j = i - step; j >= 0 && w > 0.01; j -= step, w *= spread) m = Math.max(m, w * values[j]);
      for (let w = spread, j = i + step; j < n && w > 0.01; j += step, w *= spread) m = Math.max(m, w * values[j]);
      out[i] = m;
    }
    return out;
  }

  /** Total energy per pitch class (12 values, A … G#) across all octaves. */
  function chroma(values, bandsPerKey = 1) {
    const c = new Float32Array(12);
    for (let j = 0; j < values.length; j++) c[Math.floor(j / bandsPerKey) % 12] += values[j];
    return c;
  }

  NoteEngine.NoteTracker = NoteTracker;
  NoteEngine.DurationGate = DurationGate;
  NoteEngine.pitchClass = pitchClass;
  NoteEngine.blendOctaves = blendOctaves;
  NoteEngine.chroma = chroma;
  NoteEngine.pianoLabel = pianoLabel;
  NoteEngine.DEFAULTS = DEFAULTS;
  return NoteEngine;
});
