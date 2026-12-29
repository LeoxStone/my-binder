// Reads a card on the phone: name strip + set line by text recognition, artwork to split look-alike printings.
import { meta, loadNames, matchName, printsOf, cardsOf, loadSet, img } from './data.js?v=4';
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js';
export const RATIO = 63 / 88;
let ready;

export function prepare() {
  return ready ??= (async () => {
    if (!self.Tesseract) await new Promise((ok, no) => {
      const s = document.createElement('script'); s.src = TESS; s.onload = ok;
      s.onerror = () => { s.remove(); no(new Error('The card reader could not download. Check your connection.')); };
      document.head.append(s);
    });
    const make = async params => { const w = await Tesseract.createWorker('eng', 1, self.TESS_OPTS ?? {}); await w.setParameters(params); return w; };
    const [name, line] = await Promise.all([
      make({ tessedit_pageseg_mode: '6' }),
      make({ tessedit_pageseg_mode: '6', tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/• ' }),
      loadNames()]);
    return { name, line };
  })().catch(e => { ready = null; throw e; });
}

const make = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const pixels = c => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);

/** Finds the card's four edges near the on-screen frame, so it may be turned or tilted.
 *  Returns corners [tl, tr, br, bl] in shot pixels, or null when the edges aren't clear. */
export function findCard(shot, box) {
  const k = 260 / box.h, W = Math.round(shot.width * k), H = Math.round(shot.height * k), c = make(W, H);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.drawImage(shot, 0, 0, W, H);
  const p = g.getImageData(0, 0, W, H).data, px = (a, l, vertical, c) => p[(vertical ? l * W + a : a * W + l) * 4 + c];
  const b = { x: box.x * k, y: box.y * k, w: box.w * k, h: box.h * k };
  // One side: position along `across` as a straight line over `along`
  const side = (vertical, at, inward) => {
    const len = vertical ? b.h : b.w, from = (vertical ? b.y : b.x) + len * .1, span = len * .8, mid = from + span / 2;
    const reach = b.w * .19, max = vertical ? W : H, end = vertical ? H : W, pts = [];
    for (let n = 0; n < 44; n++) {
      const l = Math.round(from + span * n / 43); if (l < 1 || l >= end - 1) continue;
      const row = [];
      for (let a = Math.max(2, Math.round(at - reach)); a < Math.min(max - 2, at + reach); a++) {
        let d = 0; // strongest change in any colour
        for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(px(a + 1, l, vertical, c) + px(a + 2, l, vertical, c) - px(a - 1, l, vertical, c) - px(a - 2, l, vertical, c)) / 2);
        if (d > 7) row.push([a, d]);
      }
      const peaks = row.filter(([a, d], i) => (row[i - 1]?.[0] !== a - 1 || row[i - 1][1] < d) && (row[i + 1]?.[0] !== a + 1 || row[i + 1][1] <= d));
      for (const [a, d] of peaks.sort((m, n) => n[1] - m[1]).slice(0, 5)) pts.push([a, l - mid, Math.min(d, 30) / 30 + .5, n]);
    }
    let lines = [];
    for (let deg = -16; deg <= 16; deg++) {
      const t = Math.tan(deg * Math.PI / 180), bins = new Map();
      for (const [a, l, w] of pts) { const o = Math.round((a - t * l) / 2); bins.set(o, (bins.get(o) ?? 0) + w); }
      for (const [o, w] of bins) lines.push({ t, o: o * 2, w: w + .5 * ((bins.get(o - 1) ?? 0) + (bins.get(o + 1) ?? 0)) });
    }
    lines = lines.sort((m, n) => n.w - m.w).slice(0, 25).map(L => { // refine on the points it passes through
      let { t, o } = L, hit;
      for (let r = 0; r < 2; r++) {
        hit = pts.filter(([a, l]) => Math.abs(a - t * l - o) < 2);
        if (hit.length < 8) return null;
        let sw = 0, sl = 0, sa = 0, sll = 0, sla = 0;
        for (const [a, l, w] of hit) { sw += w; sl += w * l; sa += w * a; sll += w * l * l; sla += w * l * a; }
        const q = sw * sll - sl * sl; if (!q) return null;
        t = (sw * sla - sl * sa) / q; o = (sa - t * sl) / sw;
      }
      return { t, o, n: new Set(hit.map(h => h[3])).size / 44 };
    }).filter(L => L && L.n > .5);
    if (!lines.length) return null;
    // The printed frame inside the border is a strong line too: take the outermost clear one
    const top = Math.max(...lines.map(L => L.n));
    const L = lines.filter(L => L.n > top - .22).sort((m, n) => (m.o - n.o) * inward)[0];
    return { ...L, mid };
  };
  let l = side(true, b.x, 1), r = side(true, b.x + b.w, -1), t = side(false, b.y, 1), d = side(false, b.y + b.h, -1);
  // All four sides should agree on how far the card is turned; one that doesn't is some other line
  const turn = [l && l.t, r && r.t, t && -t.t, d && -d.t].filter(x => x != null).sort((m, n) => m - n);
  if (turn.length < 3) return null;
  const mid = turn.length === 4 ? (turn[1] + turn[2]) / 2 : turn[1], fits = (L, sign) => L && Math.abs(L.t * sign - mid) < .1 ? L : null;
  [l, r, t, d] = [fits(l, 1), fits(r, 1), fits(t, -1), fits(d, -1)];
  if ([l, r, t, d].filter(Boolean).length < 3) return null;
  // One side lost: a card's shape is known, so the other three place it
  if (!l) l = { ...r, o: r.o - (d.o - t.o) * RATIO };
  if (!r) r = { ...l, o: l.o + (d.o - t.o) * RATIO };
  if (!t) t = { ...d, o: d.o - (r.o - l.o) / RATIO };
  if (!d) d = { ...t, o: t.o + (r.o - l.o) / RATIO };
  const meet = (v, h) => { // x = v.t(y - v.mid) + v.o,  y = h.t(x - h.mid) + h.o
    const y = (h.t * (v.o - v.t * v.mid - h.mid) + h.o) / (1 - h.t * v.t);
    return [(v.t * (y - v.mid) + v.o) / k, y / k];
  };
  const q = [meet(l, t), meet(r, t), meet(r, d), meet(l, d)], dist = (m, n) => Math.hypot(m[0] - n[0], m[1] - n[1]);
  const top = dist(q[0], q[1]), bot = dist(q[3], q[2]), le = dist(q[0], q[3]), ri = dist(q[1], q[2]), ratio = (top + bot) / (le + ri);
  const ok = ratio > .6 && ratio < .84 && Math.min(top, bot) / Math.max(top, bot) > .75 && Math.min(le, ri) / Math.max(le, ri) > .75;
  return ok ? q : null;
}
const corners = b => [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]];

// Copies part of the card (fractions of its size) out of the shot, flattened
function flatten(img, q, scale, x, y, w, h, W, H) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q.map(([a, b]) => [a * scale, b * scale]);
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3;
  const z = dx1 * dy2 - dx2 * dy1, G = (sx * dy2 - dx2 * sy) / z, K = (dx1 * sy - sx * dy1) / z;
  const A = x1 - x0 + G * x1, B = x3 - x0 + K * x3, D = y1 - y0 + G * y1, E = y3 - y0 + K * y3;
  const out = new Float32Array(W * H * 3), s = img.data, sw = img.width, sh = img.height;
  for (let j = 0, o = 0; j < H; j++) for (let i = 0; i < W; i++, o += 3) {
    const u = x + w * (i + .5) / W, v = y + h * (j + .5) / H, m = G * u + K * v + 1;
    const px = Math.min(sw - 1.01, Math.max(0, (A * u + B * v + x0) / m - .5)), py = Math.min(sh - 1.01, Math.max(0, (D * u + E * v + y0) / m - .5));
    const a = px | 0, b = py | 0, fx = px - a, fy = py - b, n = (b * sw + a) * 4, r = n + sw * 4;
    for (let c = 0; c < 3; c++) out[o + c] = (s[n + c] * (1 - fx) + s[n + 4 + c] * fx) * (1 - fy) + (s[r + c] * (1 - fx) + s[r + 4 + c] * fx) * fy;
  }
  return out;
}

/** A strip ready to read, as dark text on white. mode: 'plain' for text on a flat bar;
 *  'light' or 'dark' for text of that shade lying over artwork. */
function strip(card, x, y, w, h, H, mode) {
  const W = Math.round(H * w * RATIO / h), rgb = flatten(card.full, card.q, 1, x, y, w, h, W, H), n = W * H, v = new Float32Array(n);
  // Over art, white letters are bright in every colour and black ones dark in every colour
  for (let i = 0; i < n; i++) {
    const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
    v[i] = mode === 'light' ? Math.min(r, g, b) : mode === 'dark' ? Math.max(r, g, b) : r * .3 + g * .59 + b * .11;
  }
  if (mode !== 'plain') { // subtract the local background
    const R = Math.round(H * .28), S = new Float64Array((W + 1) * (H + 1)), m = new Float32Array(n);
    for (let j = 0; j < H; j++) for (let i = 0, a = 0; i < W; i++) { a += v[j * W + i]; S[(j + 1) * (W + 1) + i + 1] = S[j * (W + 1) + i + 1] + a; }
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const a = Math.max(0, i - R), b = Math.min(W, i + R + 1), c = Math.max(0, j - R), d = Math.min(H, j + R + 1);
      m[j * W + i] = (v[j * W + i] - (S[d * (W + 1) + b] - S[c * (W + 1) + b] - S[d * (W + 1) + a] + S[c * (W + 1) + a]) / ((b - a) * (d - c))) * (mode === 'light' ? 1 : -1);
    }
    for (let i = 0; i < n; i++) v[i] = Math.max(0, m[i]);
  }
  const sorted = Float32Array.from(v).sort(), at = q => sorted[Math.min(n - 1, Math.floor(q * n))];
  const lo = at(.02), hi = Math.max(at(.98), lo + 1), flip = mode !== 'plain' || at(.5) - lo < (hi - lo) * .45;
  const c = make(W, H), g = c.getContext('2d'), d = g.createImageData(W, H);
  for (let i = 0; i < n; i++) {
    const t = Math.min(255, Math.max(0, (v[i] - lo) * 255 / (hi - lo)));
    d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = flip ? 255 - t : t; d.data[i * 4 + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  return c;
}

export function bestName(text) {
  let best = null;
  for (const line of text.split('\n')) {
    const w = line.trim().split(/\s+/).filter(Boolean);
    // Border marks and mana symbols add junk words at either end
    for (let a = 0; a <= Math.min(2, w.length - 1); a++) for (let b = w.length; b > Math.max(a, w.length - 4); b--) {
      const t = w.slice(a, b).join(' ');
      if (t.replace(/[^a-z]/gi, '').length < 3) continue;
      const lost = w.slice(b).filter(x => x.replace(/[^a-z]/gi, '').length > 2).length; // leaving real words out costs a little
      const ms = matchName(t, 5).map(x => ({ ...x, score: x.score * .92 ** lost })), m = ms[0];
      if (m && (!best || m.score > best.score)) best = { ...m, near: ms.filter(x => x.score > .3) };
    }
  }
  return best;
}

// Which of these printings do the set line's code and number point to?
export function byLine(prints, text) {
  const words = text.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean), nums = new Set(), bare = n => n.replace(/^0+(?=.)/, '');
  for (const w of words) { const m = w.match(/^[A-Z]?(\d{1,4})[A-Z]?$/); if (m) nums.add(bare(m[1])); }
  const codes = new Set(words.filter(w => w.length >= 3 && w.length <= 5));
  const num = prints.filter(p => nums.has(bare(p.num).replace(/[^0-9]+$/, '')));
  const set = prints.filter(p => codes.has(p.set.toUpperCase()));
  const both = num.filter(p => set.includes(p));
  return { list: both.length ? both : set.length ? set : num, sure: both.length === 1, some: both.length + set.length + num.length > 0 };
}

const TW = 18, TH = 25;
function level(rgb) { // even out lighting per colour
  const n = rgb.length / 3, v = new Float32Array(rgb.length);
  for (let k = 0; k < 3; k++) {
    let m = 0, s = 0;
    for (let i = 0; i < n; i++) m += rgb[i * 3 + k];
    m /= n;
    for (let i = 0; i < n; i++) s += (v[i * 3 + k] = rgb[i * 3 + k] - m) ** 2;
    s = Math.sqrt(s) || 1;
    for (let i = 0; i < n; i++) v[i * 3 + k] /= s;
  }
  return v;
}
function shrink(rgb, W, f) { // average f x f blocks
  const out = new Float32Array(rgb.length / f / f), w = W / f, h = rgb.length / 3 / W;
  for (let j = 0; j < h; j++) for (let i = 0; i < W; i++) for (let k = 0; k < 3; k++) out[(Math.floor(j / f) * w + Math.floor(i / f)) * 3 + k] += rgb[(j * W + i) * 3 + k] / f / f;
  return out;
}
const thumb = (img, q, scale) => level(shrink(flatten(img, q, scale, 0, 0, 1, 1, TW * 4, TH * 4), TW * 4, 4));
const alike = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s / 3; };
const thumbs = new Map(); // card id -> thumbnail, kept so each picture is fetched once
function thumbOf(c) {
  if (!thumbs.has(c.id)) {
    const p = (async () => {
      const i = new Image(); i.crossOrigin = 'anonymous'; i.src = img(c, 'small') + '?scan'; await i.decode();
      const k = make(i.naturalWidth, i.naturalHeight); k.getContext('2d').drawImage(i, 0, 0);
      return thumb(pixels(k), corners({ x: 0, y: 0, w: k.width, h: k.height }), 1);
    })();
    p.catch(() => thumbs.delete(c.id));
    thumbs.set(c.id, p);
  }
  return thumbs.get(c.id);
}
// Best match first; s is -1 when a picture didn't arrive within `ms`.
async function byArt(card, cards, ms = 2500) {
  const mine = card.thumb ??= thumb(card.small, card.q, card.k), late = new Promise(ok => setTimeout(ok, ms, null)), scored = [], queue = [...cards];
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let c; c = queue.shift();) { const t = await Promise.race([thumbOf(c).catch(() => null), late]); scored.push({ c, s: t ? alike(mine, t) : -1 }); }
  }));
  return scored.sort((a, b) => b.s - a.s);
}
// Name unreadable, but the set is known: look for the artwork in that set.
async function byDesign(views, code) {
  const cards = await loadSet(code), tries = [];
  for (const v of views) tries.push(await byArt(v, cards, 8000)); // pictures are fetched once
  const [a, b] = tries.sort((m, n) => (n[0]?.s ?? -1) - (m[0]?.s ?? -1))[0];
  if (!a || a.s < .5) return null;
  return { card: a.c, prints: [a.c], sure: a.s > .65 && (!b || a.s - b.s > .12), design: true };
}

const newest = (a, b) => (meta.sets.get(b.set)?.date ?? '').localeCompare(meta.sets.get(a.set)?.date ?? '');
const GOOD = .62, CLEAR = .85;

/** shot: canvas of the camera picture; box: where the on-screen frame is in it.
 *  Gives {card, prints, sure}, {missed} or null when unreadable. */
export async function identify(shot, box, lockSet, onName) {
  const w = await prepare(), k = Math.min(1, 420 / box.h), sm = make(Math.round(shot.width * k), Math.round(shot.height * k));
  const g = sm.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(shot, 0, 0, sm.width, sm.height);
  const quad = findCard(shot, box), full = pixels(shot), small = pixels(sm), view = q => ({ full, small, k, q });
  let card = view(quad ?? corners(box)), hit = null;
  const better = h => { if (h && (!hit || h.score > hit.score)) { hit = h; if (h.score >= .5) onName?.(h.name); return true; } };
  const name = async (c, mode) => bestName((await w.name.recognize(strip(c, .04, .026, .8, .088, 76, mode))).data.text);
  const line = async mode => (await w.line.recognize(strip(card, .03, .915, .5, .07, 100, mode))).data.text;
  // The set line is read alongside the name, and only waited for when it matters
  const text = line('plain');
  text.catch(() => {});
  better(await name(card, 'plain'));
  if (!(hit?.score >= CLEAR)) better(await name(card, 'light'));
  if (!(hit?.score >= GOOD)) better(await name(card, 'dark'));
  if (!(hit?.score >= GOOD) && quad) { const flat = view(corners(box)); if (better(await name(flat, 'plain')) && hit.score >= GOOD) card = flat; }
  if (!hit || hit.score < .5) {
    if (lockSet) return byDesign(quad ? [card, view(corners(box))] : [card], lockSet);
    return hit?.near ? byNear(card, hit.near) : null;
  }
  let prints = printsOf(hit);
  if (lockSet) prints = prints.filter(p => p.set === lockSet);
  if (!prints.length) return { missed: hit.name };
  const solid = hit.score >= GOOD;
  if (prints.length === 1) {
    const [c] = await cardsOf(prints);
    if (!c) return null;
    if (solid) return { card: c, prints, sure: true };
    const [art] = await byArt(card, [c]);
    return { card: c, prints, sure: art.s > .45 };
  }
  // Start fetching the pictures while the set line is still being read
  const all = [...prints].sort(newest).slice(0, 40), cards = cardsOf(all);
  if (prints.length <= 12) cards.then(cs => cs.forEach(c => thumbOf(c).catch(() => {}))).catch(() => {});
  let read = byLine(prints, await text);
  if (!read.sure) { const again = byLine(prints, await line('light')); if (again.sure || (!read.some && again.some)) read = again; }
  if (read.sure) {
    const [c] = await cardsOf(read.list);
    if (!c) return null;
    const [art] = await byArt(card, [c], 500); // a second opinion, if the picture is quick to arrive
    return { card: c, prints, sure: solid && (art.s === -1 || art.s > .25) };
  }
  // A set code or number alone may be misread, so it only narrows down very long lists
  const scored = await byArt(card, read.some && prints.length > 40 ? await cardsOf(read.list.slice(0, 40)) : await cards);
  if (!scored.length) return null;
  const [a, b] = scored;
  return { card: a.c, prints, sure: solid && a.s > .55 && (!b || a.s - b.s > .08) && (read.some || prints.length <= 40) };
}
// Name half-read: let the artwork choose between the closest names.
async function byNear(card, near) {
  const pool = near.flatMap(n => printsOf(n).sort(newest).slice(0, 8)).slice(0, 40), [a, b] = await byArt(card, await cardsOf(pool));
  if (!a || a.s < .6) return null;
  const other = b && b.c.name === a.c.name;
  return { card: a.c, prints: pool.filter(p => p.set === a.c.set), sure: a.s > .7 && (!b || a.s - b.s > (other ? .08 : .15)) };
}

/** Watches the camera and says when a new card is lying still in the frame. */
export class Watcher {
  constructor() { this.last = null; this.still = 0; this.armed = true; }
  tick(card) {
    const c = this.c ??= Object.assign(document.createElement('canvas'), { width: 24, height: 34 });
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(card, 0, 0, 24, 34);
    const p = g.getImageData(0, 0, 24, 34).data, v = new Float32Array(816); let m = 0, dev = 0, diff = 0;
    for (let i = 0; i < 816; i++) m += v[i] = (p[i * 4] + p[i * 4 + 1] * 2 + p[i * 4 + 2]) / 4;
    m /= 816;
    for (let i = 0; i < 816; i++) { dev += Math.abs(v[i] - m); if (this.last) diff += Math.abs(v[i] - this.last[i]); }
    dev /= 816; diff = this.last ? diff / 816 : 99; this.last = v;
    if (diff > 14) this.armed = true;
    this.still = diff < 8 ? this.still + 1 : 0;
    return this.armed && this.still >= 2 && dev > 12;
  }
}
