// Card data (built daily by tools/build.py) and the collection, which lives only on this phone.
const COLS = ['id', 'num', 'name', 'rar', 'tn', 'tf', 'te', 'cn', 'cf', 'cun', 'cuf', 'tcg', 'main', 'fin', 'img'];
export const FIN = { n: 'Normal', f: 'Foil', e: 'Etched' };
export const meta = { at: '', ck: null, sets: new Map() };
export const decks = new Map(); // uid -> {uid, key, name, set, date, leaders: [card ids], cards: [{id, fin, set, num, name, qty}], added}
export const owned = new Map(); // "cardId|finish" -> {id, fin, set, num, name, qty, added}
const setCache = new Map();
let names, namesLoading, db, deckDb;

const json = async url => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};

export async function loadMeta() {
  const d = await json('data/sets.json');
  meta.at = d.at; meta.ck = d.ck;
  for (const [code, name, date, type, main, all, icon] of d.sets) meta.sets.set(code, { code, name, date, type, main, all, icon });
}
export function loadSet(code) {
  if (!setCache.has(code)) {
    const p = json(`data/sets/s_${code}.json`).then(rows => rows.map(r => {
      const c = { set: code }; COLS.forEach((k, i) => c[k] = r[i]); return c;
    }));
    p.catch(() => setCache.delete(code));
    setCache.set(code, p);
  }
  return setCache.get(code);
}
export const img = (c, size = 'normal') => !c.img ? '' : c.img === 1
  ? `https://cards.scryfall.io/${size}/front/${c.id[0]}/${c.id[1]}/${c.id}.jpg` : c.img.replace('/small/', `/${size}/`);
export const fins = c => ['n', 'f', 'e'].filter((_, i) => c.fin & (1 << i));
export const price = (c, shop, fin = 'n') => shop === 'tcg' ? c[{ n: 'tn', f: 'tf', e: 'te' }[fin]] : c[fin === 'n' ? 'cn' : 'cf'];
export const cheapest = (c, shop) => price(c, shop, 'n') ?? price(c, shop, 'f') ?? (shop === 'tcg' ? c.te : null);
export const link = (c, shop, fin = 'n') => shop === 'tcg'
  ? (c.tcg ? `https://www.tcgplayer.com/product/${c.tcg}` : `https://www.tcgplayer.com/search/magic/product?q=${encodeURIComponent(c.name)}`)
  : ((fin === 'n' ? c.cun : c.cuf) || c.cun || c.cuf || `https://www.cardkingdom.com/catalog/search?search=header&filter%5Bname%5D=${encodeURIComponent(c.name)}`);

// ---- names -------------------------------------------------------------
export const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();
const grams = s => { const t = `  ${s} `, out = new Set(); for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3)); return out; };
export function loadNames() {
  return namesLoading ??= json('data/names.json').then(rows => {
    const list = [], gram = new Map();
    for (const [name, prints] of rows) {
      // Two-faced cards are found by either face
      const parts = name.includes(' // ') ? [name, ...name.split(' // ')] : [name];
      for (const p of new Set(parts.map(norm))) {
        const g = grams(p), i = list.push({ name, prints, key: p, size: g.size }) - 1;
        for (const x of g) (gram.get(x) ?? gram.set(x, []).get(x)).push(i);
      }
    }
    return names = { list, gram };
  }).catch(e => { namesLoading = null; throw e; });
}
export function matchName(text, limit = 1) {
  const g = grams(norm(text)), hits = new Map();
  for (const x of g) for (const i of names.gram.get(x) ?? []) hits.set(i, (hits.get(i) ?? 0) + 1);
  const best = [...hits].map(([i, n]) => ({ ...names.list[i], score: 2 * n / (g.size + names.list[i].size) })).sort((a, b) => b.score - a.score);
  const seen = new Set();
  return best.filter(b => !seen.has(b.name) && seen.add(b.name)).slice(0, limit);
}
export function searchNames(q, limit = 12) {
  const k = norm(q), out = new Map();
  for (const n of names.list) if (n.key.startsWith(k)) out.set(n.name, n);
  if (out.size < limit) for (const n of names.list) if (n.key.includes(' ' + k)) out.set(n.name, n);
  if (out.size < limit) for (const n of matchName(q, 6)) if (n.score > .4) out.set(n.name, n);
  return [...out.values()].slice(0, limit);
}
export const printsOf = entry => entry.prints.split(' ').map(p => { const i = p.indexOf(':'); return { set: p.slice(0, i), num: p.slice(i + 1) }; });
export async function cardsOf(prints) {
  const bySet = Map.groupBy ? Map.groupBy(prints, p => p.set) : prints.reduce((m, p) => m.set(p.set, [...(m.get(p.set) ?? []), p]), new Map());
  const lists = await Promise.all([...bySet].map(async ([code, ps]) => {
    const nums = new Set(ps.map(p => p.num));
    return (await loadSet(code).catch(() => [])).filter(c => nums.has(c.num));
  }));
  return lists.flat();
}

// ---- precon decks ------------------------------------------------------
let precons;
export const loadPrecons = () => precons ??= json('data/decks.json').then(rows => rows.map(([key, name, set, date, leaders, legends, list, lost]) =>
  ({ key, name, set, date, leaders, legends, lost, list: list.split(' ').map(r => { const [set, num, fin, n] = r.split(':'); return { set, num, fin, qty: +n }; }) }))).catch(e => { precons = null; throw e; });
export const deckSize = d => (d.list ?? d.cards).reduce((n, r) => n + r.qty, 0);
/** Decks led by this card; failing that, decks it is a legend in. The printing scanned goes first. */
export async function deckFor(card) {
  const all = await loadPrecons(), led = all.filter(d => d.leaders.includes(card.name));
  const has = d => d.list.some(r => r.set === card.set && r.num === card.num);
  return { led: led.length > 0, list: (led.length ? led : all.filter(d => d.legends.includes(card.name))).sort((a, b) => has(b) - has(a)) };
}
/** [{card, fin, qty}] for a precon or an owned deck, commanders first */
export async function deckCards(d) {
  const rows = d.list ?? d.cards, codes = [...new Set(rows.map(r => r.set))];
  const sets = new Map(await Promise.all(codes.map(async s => [s, new Map((await loadSet(s)).map(c => [c.num, c]))])));
  const lead = c => d.leaders.includes(d.list ? c.name : c.id);
  return rows.map(r => ({ ...r, card: sets.get(r.set).get(r.num) })).filter(r => r.card).map(r => ({ ...r, id: r.card.id })).sort((a, b) => lead(b.card) - lead(a.card));
}
export async function ownDeck(p) {
  const rows = await deckCards(p), want = deckSize(p);
  if (rows.reduce((n, r) => n + r.qty, 0) < want) throw new Error('Part of that decklist didn’t load. Try again.');
  const d = { uid: `${p.key}-${Date.now().toString(36)}`, key: p.key, name: p.name, set: p.set, date: p.date, added: Date.now(),
    leaders: [...new Set(rows.filter(r => p.leaders.includes(r.card.name)).map(r => r.card.id))],
    cards: rows.map(({ card: c, fin, qty }) => ({ id: c.id, fin, set: c.set, num: c.num, name: c.name, qty })) };
  await saveDecks([[d.uid, d]]);
  return d;
}
// Removing a deck gives back the single cards that were moved into it
export async function dropDeck(uid) {
  const used = decks.get(uid)?.used ?? [];
  await saveDecks([[uid, null]]);
  if (used.length) await change(used.map(u => ({ card: asCard(u), fin: u.fin, by: u.qty })));
}
/** Single cards that are the same printing as cards in this deck: likely the deck's own cards, scanned one by one. */
export function spares(d) {
  const out = [], left = new Map();
  for (const r of d.cards ?? []) left.set(r.id, (left.get(r.id) ?? 0) + r.qty);
  for (const u of d.used ?? []) left.set(u.id, (left.get(u.id) ?? 0) - u.qty);
  // A card swapped out of the deck is a real single, not a double
  for (const s of d.swaps ?? []) left.delete(s.out.id);
  for (const o of owned.values()) {
    const n = Math.min(o.qty, left.get(o.id) ?? 0);
    if (n > 0) { out.push({ id: o.id, fin: o.fin, set: o.set, num: o.num, name: o.name, qty: n }); left.set(o.id, left.get(o.id) - n); }
  }
  return out;
}
export async function absorb(uid) {
  const d = decks.get(uid), rows = spares(d);
  if (!rows.length) return;
  await saveDecks([[uid, { ...d, used: [...(d.used ?? []), ...rows] }]]);
  await change(rows.map(r => ({ card: asCard(r), fin: r.fin, by: -r.qty })));
}
/** Finds precons whose cards are nearly all among the single cards and makes each one a deck.
 *  skip: precon keys to leave alone. Returns [{deck, filled}]; filled counts cards added from the official list. */
export async function gather(skip = new Set()) {
  if (owned.size < 50) return [];
  const all = await loadPrecons(), out = [];
  // A Collector's Edition has the same cards, so either one stands for both
  const twin = p => `${p.set}|${norm(p.name).replace(/ collectors edition$/, '')}`;
  for (;;) {
    const have = new Map(); // "set:number" -> finishes held
    for (const o of owned.values()) { const k = `${o.set}:${o.num}`; have.set(k, (have.get(k) ?? '') + o.fin); }
    const taken = new Set([...skip, ...[...decks.values()].map(d => d.key)]);
    const done = new Set(all.filter(p => taken.has(p.key)).map(twin));
    const best = all.filter(p => !done.has(twin(p))).map(p => {
      const one = p.list.filter(r => r.qty === 1), got = one.filter(r => have.has(`${r.set}:${r.num}`)); // basic lands prove nothing
      return { p, part: got.length / one.length, fin: got.filter(r => have.get(`${r.set}:${r.num}`).includes(r.fin)).length };
    }).filter(m => m.part >= .9).sort((a, b) => b.part - a.part || b.fin - a.fin || a.p.name.length - b.p.name.length)[0];
    if (!best) return out;
    const d = await ownDeck(best.p);
    await absorb(d.uid);
    const now = decks.get(d.uid);
    out.push({ deck: now, filled: deckSize(now) - (now.used ?? []).reduce((n, r) => n + r.qty, 0) });
  }
}
/** Precon products have sets of their own, such as Bloomburrow Commander beside Bloomburrow. */
export const isPreconSet = code => meta.sets.get(code)?.type === 'commander';
export const singlesIn = code => [...owned.values()].filter(o => o.set === code);
/** Takes every single card of a set out; returns what was there so it can be put back. */
export async function clearSet(code) {
  const rows = singlesIn(code);
  await change(rows.map(r => ({ card: asCard(r), fin: r.fin, by: -r.qty })));
  return rows;
}
export const putBack = rows => change(rows.map(r => ({ card: asCard(r), fin: r.fin, by: r.qty })));
/** Which precons these cards come in, most cards first: [{deck, n}] */
export async function preconsWith(rows) {
  const at = new Set(rows.map(r => `${r.set}:${r.num}`));
  return (await loadPrecons()).map(deck => ({ deck, n: deck.list.filter(r => at.has(`${r.set}:${r.num}`)).length })).filter(x => x.n).sort((a, b) => b.n - a.n);
}
async function saveDecks(entries) {
  await save(entries, deckDb, 'decks');
  for (const [k, v] of entries) v ? decks.set(k, v) : decks.delete(k);
}
// ---- upgrades: a swap takes one card out of a deck and puts another in ---
let planner;
export const loadPlanner = () => planner ??= Promise.all([json('data/advice.json'), json('data/combos.json')]).catch(e => { planner = null; throw e; });
const same = (a, b) => a.id === b.id && a.fin === b.fin;
const shift = (cards, row, by) => { // adds or takes copies of one row
  const at = cards.find(c => same(c, row)), n = (at?.qty ?? 0) + by;
  return n > 0 ? at ? cards.map(c => c === at ? { ...c, qty: n } : c) : [...cards, { ...row, qty: n }] : cards.filter(c => c !== at);
};
const asCard = r => ({ id: r.id, set: r.set, num: r.num, name: r.name });
/** The card taken out joins your single cards; the one put in comes from them if you have it. */
export async function swap(uid, outRow, card) {
  const d = decks.get(uid), mine = [...owned.values()].find(o => o.name === card.name);
  const put = mine ? { id: mine.id, fin: mine.fin, set: mine.set, num: mine.num, name: mine.name } : { id: card.id, fin: fins(card)[0] ?? 'n', set: card.set, num: card.num, name: card.name };
  const out = { id: outRow.id, fin: outRow.fin, set: outRow.set, num: outRow.num, name: outRow.name };
  await saveDecks([[uid, { ...d, cards: shift(shift(d.cards, out, -1), put, 1), swaps: [...(d.swaps ?? []), { out, put, mine: !!mine }] }]]);
  await change([{ card: asCard(out), fin: out.fin, by: 1 }, ...(mine ? [{ card: asCard(put), fin: put.fin, by: -1 }] : [])]);
}
export async function unswap(uid, i) {
  const d = decks.get(uid), s = d.swaps[i];
  await saveDecks([[uid, { ...d, cards: shift(shift(d.cards, s.put, -1), s.out, 1), swaps: d.swaps.filter((_, j) => j !== i) }]]);
  await change([{ card: asCard(s.out), fin: s.out.fin, by: -1 }, ...(s.mine ? [{ card: asCard(s.put), fin: s.put.fin, by: 1 }] : [])]);
}
// ---- scenes ------------------------------------------------------------
// A scene you own is saved like a deck, marked scene, so its cards stay together and out of the sets
export const myPrecons = () => [...decks.values()].filter(d => !d.scene);
export const myScenes = () => [...decks.values()].filter(d => d.scene);
let sceneList;
export const loadScenes = () => sceneList ??= json('data/scenes.json').then(rows => rows.map(([key, name, set, date, box, cols, slots]) =>
  ({ key, name, set, date: date || meta.sets.get(set)?.date || '', box: !!box, cols, slots: slots.map(s => s.split('|').map(p => { const i = p.indexOf(':'); return { set: p.slice(0, i), num: p.slice(i + 1) }; })) })))
  .catch(e => { sceneList = null; throw e; });
/** Each slot of a scene with its card, the copy held (from the owned scene or the single cards), and how many */
export async function sceneCards(s) {
  const all = new Map((await cardsOf(s.slots.flat())).map(c => [`${c.set}:${c.num}`, c])), mine = myScenes().filter(d => d.key === s.key);
  return s.slots.map(alts => {
    const cards = alts.map(a => all.get(`${a.set}:${a.num}`)).filter(Boolean);
    const inScene = c => mine.reduce((n, d) => n + d.cards.reduce((m, r) => m + (r.id === c.id ? r.qty : 0), 0), 0);
    const held = cards.find(c => inScene(c) || qty(c.id));
    return { card: held ?? cards[0], n: cards.reduce((n, c) => n + inScene(c) + qty(c.id), 0) };
  }).filter(x => x.card);
}
/** Saves a whole scene as owned. fin: 'f' or 'n'; move: use matching single cards instead of counting them twice */
export async function ownScene(s, fin, move) {
  const rows = (await sceneCards(s)).map(x => x.card);
  if (rows.length !== s.slots.length) throw new Error('Part of that scene didn’t load. Try again.');
  const uid = `${s.key}-${Date.now().toString(36)}`;
  await saveDecks([[uid, { uid, key: s.key, name: s.name, set: s.set, date: s.date, scene: true, added: Date.now(), leaders: [],
    cards: rows.map(c => ({ id: c.id, fin: fins(c).includes(fin) ? fin : fins(c)[0] ?? 'n', set: c.set, num: c.num, name: c.name, qty: 1 })) }]]);
  if (move) await absorb(uid);
  return uid;
}
export const inDecks = id => [...decks.values()].map(d => ({ deck: d, qty: d.cards.reduce((n, r) => n + (r.id === id ? r.qty : 0), 0) })).filter(x => x.qty);
export const total = id => qty(id) + inDecks(id).reduce((n, x) => n + x.qty, 0); // single cards plus those in decks
export const everything = () => [...owned.values(), ...[...decks.values()].flatMap(d => d.cards)];

// ---- collection --------------------------------------------------------
const done = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
export async function openCollection() {
  const r = indexedDB.open('binder', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('cards');
  db = await done(r);
  const store = db.transaction('cards').objectStore('cards');
  const [keys, vals] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
  keys.forEach((k, i) => owned.set(k, vals[i]));
  // Decks have a store of their own, so the cards already saved are never touched
  const q = indexedDB.open('binder-decks', 1);
  q.onupgradeneeded = () => q.result.createObjectStore('decks');
  deckDb = await done(q);
  for (const d of await done(deckDb.transaction('decks').objectStore('decks').getAll())) decks.set(d.uid, d);
  navigator.storage?.persist?.().catch(() => {});
}
// One transaction per change; rejects if the phone could not save it.
function save(entries, base = db, name = 'cards') {
  return new Promise((ok, no) => {
    const t = base.transaction(name, 'readwrite'), s = t.objectStore(name);
    for (const [k, v] of entries) v ? s.put(v, k) : s.delete(k);
    t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error);
  });
}
export const qty = (id, fin) => fin ? owned.get(`${id}|${fin}`)?.qty ?? 0 : ['n', 'f', 'e'].reduce((s, f) => s + qty(id, f), 0);
let queue = Promise.resolve();
// One at a time, so quick taps never overwrite each other
export const change = list => { const p = queue.then(() => apply(list)); queue = p.catch(() => {}); return p; };
async function apply(list) { // [{card, fin, by}]
  const out = new Map();
  for (const { card, fin, by } of list) {
    const k = `${card.id}|${fin}`, old = out.has(k) ? out.get(k) : owned.get(k), n = Math.max(0, (old?.qty ?? 0) + by);
    out.set(k, n ? { id: card.id, fin, set: card.set, num: card.num, name: card.name, added: Date.now(), ...old, qty: n } : null);
  }
  await save(out);
  for (const [k, v] of out) v ? owned.set(k, v) : owned.delete(k);
}
export const exportRows = () => [['Name', 'Set code', 'Collector number', 'Foil', 'Quantity', 'Scryfall ID', 'Precon deck', 'Precon ID'],
  ...[...owned.values()].map(o => row(o)), ...[...decks.values()].flatMap(d => d.cards.map(o => row(o, d.name, d.uid)))];
const row = (o, deck = '', uid = '') => [o.name, o.set.toUpperCase(), o.num, { n: 'normal', f: 'foil', e: 'etched' }[o.fin], o.qty, o.id, deck, uid];
/** Swaps the whole collection for another; returns the old one so it can be undone. */
export function replaceAll({ cards, decks: ds }) {
  const go = async () => {
    const old = { cards: [...owned.values()], decks: [...decks.values()] };
    const put = (base, name, rows) => new Promise((ok, no) => {
      const t = base.transaction(name, 'readwrite'), s = t.objectStore(name); s.clear();
      for (const [k, v] of rows) s.put(v, k);
      t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error);
    });
    const c = cards.map(o => [`${o.id}|${o.fin}`, o]), d = ds.map(o => [o.uid, o]);
    await put(deckDb, 'decks', d);
    try { await put(db, 'cards', c); } catch (e) { await put(deckDb, 'decks', old.decks.map(o => [o.uid, o])); throw e; }
    owned.clear(); decks.clear();
    for (const [k, v] of c) owned.set(k, v);
    for (const [k, v] of d) decks.set(k, v);
    return old;
  };
  const p = queue.then(go); queue = p.catch(() => {}); return p;
}
export const asRows = list => { // [{card, fin, by}] as saved cards, copies added up
  const m = new Map();
  for (const { card: c, fin, by } of list) { const k = `${c.id}|${fin}`, o = m.get(k); if (o) o.qty += by; else m.set(k, { id: c.id, fin, set: c.set, num: c.num, name: c.name, added: Date.now(), qty: by }); }
  return [...m.values()];
};
export const addDecks = list => saveDecks(list.map(d => [d.uid, d]));
export const toCSV = rows => rows.map(r => r.map(v => /[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\n');
export function parseCSV(text) {
  const rows = [[]]; let cell = '', q = false;
  text = text.replace(/^\ufeff/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch !== '"') cell += ch; else if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
    else if (ch === '"') q = true;
    else if (ch === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (ch === '\n') { rows.at(-1).push(cell); cell = ''; rows.push([]); }
    else if (ch !== '\r') cell += ch;
  }
  rows.at(-1).push(cell);
  return rows.filter(r => r.length > 1);
}
// Reads this app's own backup or a ManaBox export: both carry set code and Scryfall ID.
export async function readImport(text) {
  const [head, ...rows] = parseCSV(text), col = n => head?.findIndex(h => h.trim().toLowerCase() === n) ?? -1;
  const [iSet, iNum, iFoil, iQty, iId, iDeck, iUid, iBinder, iKind] = ['set code', 'collector number', 'foil', 'quantity', 'scryfall id', 'precon deck', 'precon id', 'binder name', 'binder type'].map(col);
  if (iSet < 0 || iQty < 0 || (iId < 0 && iNum < 0)) throw new Error('This file needs Set code, Quantity, and Collector number or Scryfall ID columns.');
  const list = [], found = new Map(), missed = []; let skipped = 0;
  await Promise.all([...new Set(rows.map(r => r[iSet].toLowerCase()))].filter(s => meta.sets.has(s)).map(s => loadSet(s)));
  for (const r of rows) {
    const code = r[iSet].toLowerCase(), cards = meta.sets.has(code) ? await loadSet(code) : [];
    const card = cards.find(c => c.id === r[iId]) ?? cards.find(c => c.num === r[iNum]);
    const by = parseInt(r[iQty], 10), foil = (r[iFoil] ?? '').toLowerCase();
    const fin = foil === 'foil' || foil === 'true' ? 'f' : foil === 'etched' ? 'e' : 'n', inDeck = iKind >= 0 && r[iKind] === 'deck' && norm(r[iBinder]);
    // ManaBox says which cards are in a deck; its name makes a steady id, so importing twice doesn't double it
    const uid = iUid >= 0 && r[iUid] ? r[iUid] : inDeck ? `mb_${inDeck.replace(/ /g, '_')}-manabox` : '';
    if (!card || !(by > 0)) { skipped += by > 0 ? by : 1; missed.push({ name: r[col('name')] ?? '', token: /^t\w{3}$/i.test(code) && !meta.sets.has(code) }); }
    else if (!uid) list.push({ card, by, fin });
    else {
      const d = found.get(uid) ?? found.set(uid, { uid, key: uid.replace(/-[^-]*$/, ''), name: (inDeck ? r[iBinder] : r[iDeck]).trim(), manabox: !!inDeck, ...(uid.startsWith('scene_') ? { scene: true } : {}), set: '', date: '', leaders: [], cards: [], added: Date.now() }).get(uid);
      const twin = d.cards.find(c => c.id === card.id && c.fin === fin);
      if (twin) twin.qty += by; else d.cards.push({ id: card.id, fin, set: card.set, num: card.num, name: card.name, qty: by });
    }
  }
  const known = found.size ? await loadPrecons().catch(() => []) : [];
  for (const d of found.values()) {
    let p = known.find(x => x.key === d.key);
    if (d.manabox) { // which precon is it? The one sharing most cards, helped by the name
      const at = new Set(d.cards.map(c => `${c.set}:${c.num}`));
      const best = known.map(x => ({ x, same: norm(x.name) === norm(d.name), n: x.list.filter(r => at.has(`${r.set}:${r.num}`)).length / x.list.length }))
        .filter(m => m.n >= (m.same ? .2 : .6)).sort((a, b) => b.same - a.same || b.n - a.n)[0];
      p = best?.x;
      if (p) { d.key = p.key; d.name = p.name; }
    }
    if (p) Object.assign(d, { set: p.set, date: p.date, leaders: [...new Set(d.cards.filter(c => p.leaders.includes(c.name)).map(c => c.id))] });
  }
  // A deck that is already here is the same deck, not a second copy
  const fresh = [...found.values()], tokens = missed.filter(m => m.token).length;
  return { list, skipped, missed, tokens, manabox: iBinder >= 0, all: fresh, decks: fresh.filter(d => !decks.has(d.uid) && !(d.manabox && [...decks.values()].some(o => o.key === d.key))) };
}
