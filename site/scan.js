// Reads a card on the phone: name strip + set line by text recognition, artwork to split look-alike printings.
import { meta, loadNames, matchName, printsOf, cardsOf, loadSet, img } from './data.js';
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

// Crop part of a card (fractions of its size), enlarge, make it dark text on light
function strip(card, x, y, w, h, height) {
  const c = document.createElement('canvas'), sw = card.width * w, sh = card.height * h;
  c.height = height; c.width = Math.round(sw / sh * height);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(card, card.width * x, card.height * y, sw, sh, 0, 0, c.width, c.height);
  const d = g.getImageData(0, 0, c.width, c.height), p = d.data, hist = new Uint32Array(256);
  for (let i = 0; i < p.length; i += 4) hist[p[i] = (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8]++;
  const at = q => { let n = q * p.length / 4, i = 0; while (i < 255 && (n -= hist[i]) > 0) i++; return i; };
  const lo = at(.02), hi = Math.max(at(.98), lo + 1), flip = at(.5) - lo < (hi - lo) * .45;
  for (let i = 0; i < p.length; i += 4) {
    let v = Math.min(255, Math.max(0, (p[i] - lo) * 255 / (hi - lo)));
    p[i] = p[i + 1] = p[i + 2] = flip ? 255 - v : v;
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
      const m = matchName(t)[0];
      if (m && (!best || m.score > best.score)) best = m;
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
  return { list: both.length ? both : set.length ? set : num, sure: both.length === 1 || (!both.length && set.length === 1), some: both.length + set.length + num.length > 0 };
}

const TW = 18, TH = 25;
function thumb(src) {
  const c = document.createElement('canvas'); c.width = TW; c.height = TH;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, TW, TH);
  const p = g.getImageData(0, 0, TW, TH).data, v = new Float32Array(TW * TH * 3);
  for (let k = 0; k < 3; k++) { // even out lighting per colour
    let m = 0, s = 0; const n = TW * TH;
    for (let i = 0; i < n; i++) m += p[i * 4 + k];
    m /= n;
    for (let i = 0; i < n; i++) s += (v[i * 3 + k] = p[i * 4 + k] - m) ** 2;
    s = Math.sqrt(s) || 1;
    for (let i = 0; i < n; i++) v[i * 3 + k] /= s;
  }
  return v;
}
const alike = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s / 3; };
const thumbs = new Map(); // card id -> thumbnail, kept so each picture is fetched once
async function thumbOf(c) {
  if (!thumbs.has(c.id)) {
    const i = new Image(); i.crossOrigin = 'anonymous'; i.src = img(c, 'small') + '?scan'; await i.decode();
    thumbs.set(c.id, thumb(i));
  }
  return thumbs.get(c.id);
}
async function byArt(card, cards) { // best match first; s is -1 when a picture could not be loaded
  const mine = thumb(card), scored = [], queue = [...cards];
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (let c; c = queue.shift();) scored.push({ c, s: await thumbOf(c).then(t => alike(mine, t), () => -1) });
  }));
  return scored.sort((a, b) => b.s - a.s);
}
// Name unreadable, but the set is known: look for the artwork in that set.
async function byDesign(card, code) {
  const [a, b] = await byArt(card, await loadSet(code));
  if (!a || a.s < .5) return null;
  return { card: a.c, prints: [a.c], sure: a.s > .65 && (!b || a.s - b.s > .12), design: true };
}

/** card: canvas holding just the card. Gives {card, others, sure} or null when unreadable. */
export async function identify(card, lockSet, onName) {
  const w = await prepare();
  let hit;
  const [, l] = await Promise.all([
    w.name.recognize(strip(card, .04, .035, .8, .075, 110)).then(n => {
      hit = bestName(n.data.text);
      if (hit?.score >= .5) onName?.(hit.name);
    }),
    w.line.recognize(strip(card, .03, .915, .5, .07, 130))]);
  const line = l.data.text;
  if (!hit || hit.score < .5) return lockSet ? byDesign(card, lockSet) : null;
  let prints = printsOf(hit);
  if (lockSet) prints = prints.filter(p => p.set === lockSet);
  if (!prints.length) return { missed: hit.name };
  const read = byLine(prints, line);
  const solid = hit.score >= .62;
  if (prints.length === 1 || read.sure) {
    const pick = prints.length === 1 ? prints[0] : read.list[0], [c] = await cardsOf([pick]);
    if (!c) return null;
    const [art] = await byArt(card, [c]);
    // Text and artwork must agree. A picture that didn't load (-1) can't object.
    return { card: c, prints, sure: solid && (art.s === -1 || art.s > .25) };
  }
  const newest = (a, b) => (meta.sets.get(b.set)?.date ?? '').localeCompare(meta.sets.get(a.set)?.date ?? '');
  const pool = (read.some ? read.list : [...prints].sort(newest)).slice(0, 40);
  const scored = await byArt(card, await cardsOf(pool));
  if (!scored.length) return null;
  const [a, b] = scored;
  return { card: a.c, prints, sure: solid && a.s > .55 && (!b || a.s - b.s > .08) && (read.some || prints.length <= 40) };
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
    this.still = diff < 5 ? this.still + 1 : 0;
    return this.armed && this.still >= 2 && dev > 12;
  }
}
