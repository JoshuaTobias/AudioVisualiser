/*
 * colour.js — perceptual colour maths for the visualiser.
 *
 * Everything is done in OKLab / OKLCH (Björn Ottosson, 2020), where L is
 * perceived lightness and equal steps look equal. That fixes the problems
 * plain RGB/HSL colouring has:
 *   - HSL "pure" hues vary hugely in perceived lightness (yellow ≈ 0.97,
 *     blue ≈ 0.45), so some notes vanish on white and others on black.
 *     Here every hue of a palette is built at the same lightness.
 *   - Fading a colour toward the background in sRGB looks uneven (yellow on
 *     white is already half-faded at 25%). Mixing in OKLab fades evenly.
 *   - Rotating hue in HSL changes perceived brightness; in OKLCH it doesn't.
 * Colours that fall outside the sRGB gamut are brought back by lowering chroma
 * only (keeping lightness and hue), the standard CSS Color 4 approach.
 *
 * Colours are passed around as OKLab triples [L, a, b]; toRGB() converts to
 * 8-bit sRGB at the end. Works in the browser (global `Colour`) and Node.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Colour = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const toGamma = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

  /** 8-bit sRGB [r, g, b] → OKLab [L, a, b]. */
  function fromRGB([r, g, b]) {
    r = toLinear(r / 255); g = toLinear(g / 255); b = toLinear(b / 255);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  }

  /** OKLab → linear sRGB (unclamped; components outside 0..1 are out of gamut). */
  function toLinearRGB([L, a, b]) {
    const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
    const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
    const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  }

  const inGamut = (rgb, eps = 1e-4) => rgb.every((v) => v >= -eps && v <= 1 + eps);

  /** OKLab → 8-bit sRGB, clamped (use gamut() first for colours that may be far out). */
  function toRGB(lab) {
    return toLinearRGB(lab).map((v) => Math.round(255 * toGamma(Math.min(1, Math.max(0, v)))));
  }

  const css = (lab) => { const [r, g, b] = toRGB(lab); return `rgb(${r},${g},${b})`; };
  const hex = (lab) => "#" + toRGB(lab).map((v) => v.toString(16).padStart(2, "0")).join("");
  const fromHex = (h) => fromRGB([1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));

  /** OKLCH (L 0..1, C ≈ 0..0.37, h in degrees) → OKLab. */
  const lch = (L, C, h) => [L, C * Math.cos((h * Math.PI) / 180), C * Math.sin((h * Math.PI) / 180)];
  /** OKLab → [L, C, h°]. */
  function toLCH([L, a, b]) {
    const C = Math.hypot(a, b);
    return [L, C, C < 1e-6 ? 0 : (((Math.atan2(b, a) * 180) / Math.PI) % 360 + 360) % 360];
  }

  /** Bring a colour into sRGB by reducing chroma only (binary search). */
  function gamut(lab) {
    if (inGamut(toLinearRGB(lab))) return lab;
    const [L, C, h] = toLCH(lab);
    if (L >= 1) return [1, 0, 0];
    if (L <= 0) return [0, 0, 0];
    let lo = 0, hi = C;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(toLinearRGB(lch(L, mid, h)))) lo = mid; else hi = mid;
    }
    return lch(L, lo, h);
  }

  /** Largest in-gamut chroma at lightness L and hue h. */
  const maxChroma = (L, h) => toLCH(gamut(lch(L, 0.4, h)))[1];

  /** Straight-line mix in OKLab: t = 0 → a, 1 → b. Perceptually even. */
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  /** Rotate hue by deg at constant lightness and chroma (gamut-mapped). */
  function rotate(lab, deg) {
    const [L, C, h] = toLCH(lab);
    return C < 1e-4 ? lab : gamut(lch(L, C, h + deg));
  }

  /** Same hue and chroma, new lightness (gamut-mapped). */
  function withLightness(lab, L) {
    const [, C, h] = toLCH(lab);
    return gamut(lch(L, C, h));
  }

  /**
   * Gradient through OKLab stops at x ∈ [0, 1] (cyclic: wraps back to the
   * first stop). Mixing in OKLab keeps midpoints as colourful as the stops.
   */
  function ramp(stops, x, cyclic = false) {
    const n = cyclic ? stops.length : stops.length - 1;
    x = cyclic ? (((x % 1) + 1) % 1) * n : Math.max(0, Math.min(1, x)) * n;
    const i = Math.min(Math.floor(x), n - 1);
    return gamut(mix(stops[i], stops[(i + 1) % stops.length], x - i));
  }

  /** WCAG relative luminance and contrast ratio (for text legibility). */
  function luminance(lab) {
    const [r, g, b] = toLinearRGB(gamut(lab)).map((v) => Math.min(1, Math.max(0, v)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const contrast = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };

  return { fromRGB, toRGB, fromHex, css, hex, lch, toLCH, gamut, maxChroma, mix, rotate, withLightness, ramp, luminance, contrast };
});
