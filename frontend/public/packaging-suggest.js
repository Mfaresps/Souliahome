/* Packaging size suggestion — display only (prep workspace «طاولة التغليف»).
   Sizes and rules come from Settings ← الشحن ← «مقاسات التغليف»; each piece's packed size from the
   product («بيانات التغليف»: length × width × height cm, weight kg, rigid). Rule:
     the pieces are stacked — the two largest sides of the widest pieces make the footprint, the
     smallest sides add up to the thickness — plus the margin on every side;
     a flyer (flat, width × length) must fit footprint + thickness both ways; a box must fit the
     three sides in any orientation; a rigid piece goes in a box (rule); more pieces than the
     flyer limit → a box; too heavy for a size → the next one (rule);
     the SMALLEST size that fits is suggested, a flyer before a box.
   A piece with no packed size is left out of the measure and counted in `missing`; when no piece
   is known the suggestion falls back to the piece count. Used by prep-bench.js and unit-tested by
   backend/test/unit/packaging-suggest.spec.ts. */
(function (root) {
  'use strict';

  const DEFAULT_RULES = { marginCm: 2, maxFlyerPieces: 4, rigidToBox: true, overweightUp: true };
  const n = v => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : 0; };

  /** A piece's packed size: «بيانات التغليف», else the product's own custom dimensions. */
  function pieceOf(product) {
    const p = product?.packing || {};
    let dims = [n(p.length), n(p.width), n(p.height)];
    let source = 'packing';
    if (dims.some(d => !d)) {
      const d = product?.dimensions || {};
      const own = [n(d.length), n(d.width), n(d.height)];
      if (own.every(Boolean)) { dims = own; source = 'dimensions'; }
      else return { known: false, weight: n(p.weight), rigid: p.rigid === true };
    }
    dims.sort((a, b) => b - a);
    return { known: true, a: dims[0], b: dims[1], c: dims[2], weight: n(p.weight), rigid: p.rigid === true, source };
  }

  function fitsFlyer(size, need) {
    const W = n(size.width), L = n(size.length);
    const x = need.A + need.T + 2 * need.m, y = need.B + need.T + 2 * need.m;
    return (x <= L && y <= W) || (x <= W && y <= L);
  }
  function fitsBox(size, need) {
    const box = [n(size.width), n(size.length), n(size.height)].sort((a, b) => b - a);
    const req = [need.A + 2 * need.m, need.B + 2 * need.m, need.T + 2 * need.m].sort((a, b) => b - a);
    return req.every((v, i) => v <= box[i]);
  }
  const areaOf = s => n(s.width) * n(s.length);
  const volumeOf = s => n(s.width) * n(s.length) * n(s.height);

  /**
   * @param products  one entry per PIECE (a line of qty 3 appears 3 times): the product objects
   * @param sizes     settings.packagingSizes
   * @param rulesIn   settings.packagingRules
   * @returns {{ configured, size, kind, source, missing, none, reason, total }}
   *   source: 'dims' (all measured) · 'partial' (some missing) · 'count' (none measured) · 'none-configured'
   */
  function suggest(products, sizes, rulesIn) {
    const rules = { ...DEFAULT_RULES, ...(rulesIn || {}) };
    const active = (Array.isArray(sizes) ? sizes : []).filter(s => s && s.active !== false && n(s.width) && n(s.length) && (s.kind !== 'box' || n(s.height)));
    const flyers = active.filter(s => s.kind === 'flyer').sort((a, b) => areaOf(a) - areaOf(b));
    const boxes = active.filter(s => s.kind === 'box').sort((a, b) => volumeOf(a) - volumeOf(b));
    const total = (products || []).length;
    if (!active.length) return { configured: false, size: null, kind: null, source: 'none-configured', missing: 0, none: false, total };

    const pieces = (products || []).map(pieceOf);
    const known = pieces.filter(p => p.known);
    const missing = total - known.length;
    const weight = pieces.reduce((s, p) => s + p.weight, 0);
    const anyRigid = pieces.some(p => p.rigid);
    const flyerAllowed = total <= rules.maxFlyerPieces && !(rules.rigidToBox && anyRigid);

    if (!known.length) {
      // Nothing measured: by count, among the sizes the store has.
      let size;
      if (flyerAllowed && flyers.length) size = total <= 2 ? flyers[Math.min(1, flyers.length - 1)] : flyers[flyers.length - 1];
      else size = boxes[0] || flyers[flyers.length - 1];
      return { configured: true, size, kind: size.kind, source: 'count', missing, none: false, total, weight };
    }

    const need = {
      A: Math.max(...known.map(p => p.a)),
      B: Math.max(...known.map(p => p.b)),
      T: known.reduce((s, p) => s + p.c, 0),
      m: Math.max(0, Number(rules.marginCm) || 0),
    };
    const weightOk = s => !rules.overweightUp || !n(s.maxWeight) || weight <= n(s.maxWeight);
    const flyer = flyerAllowed ? flyers.find(s => fitsFlyer(s, need) && weightOk(s)) : null;
    const box = flyer ? null : boxes.find(s => fitsBox(s, need) && weightOk(s));
    const size = flyer || box || null;
    const source = missing ? 'partial' : 'dims';
    if (!size) {
      const fallback = boxes[boxes.length - 1] || flyers[flyers.length - 1];
      return { configured: true, size: fallback, kind: fallback.kind, source, missing, none: true, total, weight, need };
    }
    return { configured: true, size, kind: size.kind, source, missing, none: false, total, weight, need };
  }

  /** «35 × 45» / «40 × 30 × 25» */
  function dimsText(size) {
    if (!size) return '';
    return size.kind === 'box' ? `${n(size.width)} × ${n(size.length)} × ${n(size.height)}` : `${n(size.width)} × ${n(size.length)}`;
  }

  const api = { suggest, pieceOf, dimsText, DEFAULT_RULES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SouliaPackaging = api;
})(typeof window !== 'undefined' ? window : globalThis);
