import * as D from './data.js?v=7';
import { load, plan, canon, BRACKETS } from './upgrade.js?v=7';
import { identify, prepare, Watcher, RATIO } from './scan.js?v=7';

const $ = id => document.getElementById(id), view = $('view'), sheet = $('sheet');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const usd = v => v == null ? '–' : v.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const setOf = code => D.meta.sets.get(code) ?? { code, name: code.toUpperCase(), main: 0, all: 0, icon: '' };
const pref = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
let toastTimer;
const toast = t => { $('toast').textContent = t; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 3200); };
const update = async list => { try { await D.change(list); return true; } catch { toast('Not saved: your phone’s storage may be full.'); return false; } };
const pic = (c, size, alt = '') => c.img ? `<img loading="lazy" src="${esc(D.img(c, size))}" alt="${esc(alt)}">` : `<span>${esc(c.name)}</span>`;

// ---- binder ------------------------------------------------------------
function tally() { // per set: the single cards held. Cards in precon decks are kept apart
  const by = new Map();
  for (const o of D.owned.values()) { const s = by.get(o.set) ?? by.set(o.set, { ids: new Set(), rows: [] }).get(o.set); s.ids.add(o.id); s.rows.push(o); }
  for (const code of pinned()) if (!by.has(code) && D.meta.sets.has(code)) by.set(code, { ids: new Set(), rows: [] }); // reset to zero, but kept
  return by;
}
const pinned = () => { try { return JSON.parse(pref.get('pinned', '[]')); } catch { return []; } };
const pin = (code, on) => pref.set('pinned', JSON.stringify([...pinned().filter(c => c !== code), ...(on ? [code] : [])]));
const worth = async rows => {
  const t = { tcg: 0, ck: 0 };
  if (!rows.length) return t;
  const cards = new Map((await D.loadSet(rows[0].set).catch(() => [])).map(c => [c.id, c]));
  for (const o of rows) { const c = cards.get(o.id); if (c) for (const s of ['tcg', 'ck']) t[s] += (D.price(c, s, o.fin) ?? 0) * o.qty; }
  return t;
};
const worthAll = async rows => { // any mix of sets
  const by = new Map(), t = { tcg: 0, ck: 0 };
  for (const r of rows) (by.get(r.set) ?? by.set(r.set, []).get(r.set)).push(r);
  for (const w of await Promise.all([...by.values()].map(worth))) { t.tcg += w.tcg; t.ck += w.ck; }
  return t;
};
const icon = s => s.icon ? `<img class="icon" loading="lazy" alt="" src="${esc(s.icon)}">` : '<span></span>';
const setRow = (s, n, val = '', editing) => {
  const inner = `${icon(s)}<span><b>${esc(s.name)}</b><span class="dim">${n == null ? `${s.date.slice(0, 4)}, ${s.main} cards` : `${n} of ${s.main} collected`}</span>${n == null ? '' : `<span class="bar" style="display:block"><i style="width:${Math.min(100, 100 * n / (s.main || 1))}%"></i></span>`}</span>`;
  return editing ? `<li><button data-clear="${s.code}">${inner}<span class="num">Remove</span></button></li>` : `<li><a href="#set-${s.code}">${inner}<span class="num">${val}</span></a></li>`;
};
const newest = (a, b) => (b.s.date ?? '').localeCompare(a.s.date ?? '');
const setInfo = list => Promise.all(list.map(async h => {
  const w = await worth(h.rows), cards = await D.loadSet(h.s.code).catch(() => []);
  return { ...h, w, n: cards.length ? cards.filter(c => c.main && h.ids.has(c.id)).length : h.ids.size };
}));
// Empties a set of single cards: keep it at zero, or take it off the list
function askClear(code, after) {
  const s = setOf(code), rows = D.singlesIn(code), n = rows.reduce((t, r) => t + r.qty, 0), was = pinned().includes(code);
  onChange = null;
  sheet.innerHTML = `<div class="card"><h2>${esc(s.name)}</h2><p>${n ? `This takes out ${n} single card${n === 1 ? '' : 's'}.` : 'This set is already at zero.'} Your precon decks aren’t touched.</p>
    ${n ? '<button data-zero>Reset to zero, keep the set</button>' : ''}<button class="go" data-gone>Delete from my binder</button><button data-x>Cancel</button></div>`;
  sheet.onclick = async e => {
    if (e.target === sheet || e.target.closest('[data-x]')) return sheet.close();
    const zero = e.target.closest('[data-zero]'); if (!zero && !e.target.closest('[data-gone]')) return;
    sheet.onclick = null;
    try { await D.clearSet(code); } catch { sheet.close(); return toast('Not removed. Try again.'); }
    pin(code, !!zero); after(!zero);
    sheet.innerHTML = `<div class="card"><h2>${zero ? 'Reset to zero' : 'Set deleted'}</h2><p>${esc(s.name)}${n ? `: ${n} card${n === 1 ? '' : 's'} removed` : ''}.</p><button class="go" data-x>Done</button><button data-back>Undo</button></div>`;
    sheet.onclick = async e => {
      if (e.target.closest('[data-back]')) { try { await D.putBack(rows); pin(code, was); after(false, true); toast('Put back'); } catch { return toast('Not put back. Try again.'); } sheet.close(); }
      else if (e.target === sheet || e.target.closest('[data-x]')) sheet.close();
    };
  };
  if (!sheet.open) sheet.showModal();
}
// Turns complete precons found among the single cards into decks, and says so
const passed = () => { try { return JSON.parse(pref.get('passed', '[]')); } catch { return []; } };
const passOn = keys => pref.set('passed', JSON.stringify([...new Set([...passed(), ...keys])])); // don't gather these again by itself
let gathering = false;
async function gatherDecks(redraw) {
  if (gathering || sheet.open) return;
  gathering = true;
  let found = [];
  try { found = await D.gather(new Set(passed())); } catch (e) { console.error(e); }
  gathering = false;
  if (!found.length) return;
  const at = location.hash; redraw();
  if (sheet.open) return;
  const many = found.length > 1;
  onChange = null;
  sheet.innerHTML = `<div class="card"><h2>You own ${many ? `${found.length} precons` : `the ${esc(found[0].deck.name)} precon`}</h2>
    <p>Their cards were in your collection one by one. I moved them into Precon decks, so they no longer count as single cards.</p>
    <ul class="plain">${found.map(f => `<li><b>${esc(f.deck.name)}</b>${f.filled ? `<span class="dim"> ${f.filled} of its ${D.deckSize(f.deck)} cards weren’t in your singles, so they were filled in</span>` : ''}</li>`).join('')}</ul>
    <button class="go" data-see>See my decks</button><button data-back>Undo</button></div>`;
  sheet.onclick = async e => {
    if (e.target.closest('[data-back]')) {
      sheet.onclick = null;
      try { for (const f of found) await D.dropDeck(f.deck.uid); passOn(found.map(f => f.deck.key)); toast('Back to single cards'); } catch { toast('Not undone. Try again.'); }
      sheet.close(); if (location.hash === at) redraw();
    } else if (e.target.closest('[data-see]')) { sheet.close(); location.hash = '#decks'; }
    else if (e.target === sheet) sheet.close();
  };
  sheet.showModal();
}
let turn = 0;
async function showSets(editing = false) {
  const me = ++turn, every = [...tally()].map(([code, t]) => ({ s: setOf(code), ...t })).sort(newest), have = every.filter(h => !D.isPreconSet(h.s.code)), loose = every.filter(h => D.isPreconSet(h.s.code));
  const total = D.everything().reduce((n, o) => n + o.qty, 0);
  view.innerHTML = `<div class="head"><h1>My Binder</h1><p class="dim">${total.toLocaleString()} card${total === 1 ? '' : 's'} in ${have.length} set${have.length === 1 ? '' : 's'}${D.myPrecons().length ? ` and ${D.myPrecons().length} deck${D.myPrecons().length === 1 ? '' : 's'}` : ''}</p>
    <div class="worth"><div><span class="dim">TCGplayer</span><b id="w-tcg">…</b></div><div><span class="dim">Card Kingdom</span><b id="w-ck">…</b></div></div></div>
    ${have.length ? '' : '<div class="pad stack"><h2>Start with one card</h2><p>Scan it and its set appears here, with the ones you’re missing.</p><a class="btn go" href="#scan">Scan a card</a></div>'}
    <ul class="rows"><li><a href="#decks"><span></span><span><b>Precon decks</b><span class="dim">${D.myPrecons().length || loose.length ? [D.myPrecons().length && `${D.myPrecons().length} owned`, loose.length && `${loose.reduce((t, h) => t + h.rows.reduce((n, r) => n + r.qty, 0), 0)} loose cards`].filter(Boolean).join(', ') : 'Scan a commander to add its whole deck'}</span></span><span class="num" id="w-decks"></span></a></li>
    <li><a href="#scenes"><span></span><span><b>Scenes</b><span class="dim" id="scenesay">Cards that join into one picture</span></span><span class="num" id="w-scenes"></span></a></li></ul>
    ${have.length ? `<div class="listhead"><h2>Sets</h2><button id="edit" aria-pressed="${editing}">${editing ? 'Done' : 'Edit'}</button></div>` : ''}
    <ul class="rows" id="mine"></ul><div class="pad"><input type="search" id="setq" placeholder="Find any set" aria-label="Find any set"></div><ul class="rows" id="others"></ul>`;
  if ($('edit')) $('edit').onclick = () => showSets(!editing);
  view.onclick = e => { const b = e.target.closest('[data-clear]'); if (b) askClear(b.dataset.clear, () => showSets(true)); };
  const [info, dw, sw, scenes] = await Promise.all([setInfo(have), worthAll([...D.myPrecons().flatMap(d => d.cards), ...loose.flatMap(h => h.rows)]), worthAll(D.myScenes().flatMap(d => d.cards)), sceneProgress().catch(() => null)]);
  if (me !== turn) return;
  if (scenes) $('scenesay').textContent = `${scenes.filter(x => x.have === x.of).length} of ${scenes.length} complete`;
  if (D.myScenes().length) $('w-scenes').textContent = usd(sw.tcg);
  const sum = info.reduce((t, h) => ({ tcg: t.tcg + h.w.tcg, ck: t.ck + h.w.ck }), { tcg: dw.tcg + sw.tcg, ck: dw.ck + sw.ck });
  if (D.myPrecons().length || loose.length) $('w-decks').textContent = usd(dw.tcg);
  $('w-tcg').textContent = usd(sum.tcg); $('w-ck').textContent = D.meta.ck ? usd(sum.ck) : '–';
  $('mine').innerHTML = info.map(h => setRow(h.s, h.n, usd(h.w.tcg), editing)).join('');
  const find = () => { const q = $('setq').value.trim().toLowerCase(); $('others').innerHTML = q.length < 2 ? '' : [...D.meta.sets.values()].filter(s => s.name.toLowerCase().includes(q) || s.code === q).slice(0, 40).map(s => setRow(s)).join('') || '<li class="dim">No set with that name</li>'; };
  $('setq').oninput = find;
  if (!editing) gatherDecks(() => showSets());
}

// ---- one set -----------------------------------------------------------
async function showSet(code) {
  const me = ++turn, s = setOf(code);
  view.innerHTML = '<p class="pad">Opening set…</p>';
  const all = await D.loadSet(code);
  if (me !== turn) return;
  let show = pref.get('show', 'all'), extras = pref.get('extras', '0') === '1', sort = pref.get('sort', 'num');
  const draw = () => {
    const pool = all.filter(c => extras || c.main), gone = pool.filter(c => !D.qty(c.id)), have = pool.length - gone.length;
    const cost = shop => gone.reduce((t, c) => t + (D.cheapest(c, shop) ?? 0), 0);
    let list = show === 'gone' ? gone : show === 'have' ? pool.filter(c => D.qty(c.id)) : pool;
    if (sort === 'price') list = [...list].sort((a, b) => (D.cheapest(b, 'tcg') ?? 0) - (D.cheapest(a, 'tcg') ?? 0));
    const decked = new Map([...D.decks.values()].flatMap(k => k.cards.map(r => [r.id, k.name]))); // shown, but not counted
    const b = (id, on, t) => `<button data-do="${id}" aria-pressed="${on}">${t}</button>`;
    view.innerHTML = `<div class="head"><p class="dim">${D.isPreconSet(code) ? '<a href="#decks">Precon decks</a>' : '<a href="#sets">All sets</a>'}</p><h1>${esc(s.name)}</h1><p>${have} of ${pool.length} collected, ${gone.length} missing</p>
      <div class="bar"><i style="width:${100 * have / (pool.length || 1)}%"></i></div>
      ${gone.length ? `<div class="worth"><div><span class="dim">To finish, TCGplayer</span><b>${usd(cost('tcg'))}</b></div><div><span class="dim">To finish, Card Kingdom</span><b>${D.meta.ck ? usd(cost('ck')) : '–'}</b></div></div>` : ''}</div>
      <div class="tabs">${b('all', show === 'all', 'All')}${b('have', show === 'have', 'Have')}${b('gone', show === 'gone', 'Missing')}
      ${b('sort', sort === 'price', 'By price')}${all.some(c => !c.main) ? b('extras', extras, 'Alt art') : ''}${gone.length ? '<button data-do="copy">Copy missing list</button>' : ''}</div>
      <div class="grid">${list.map(c => { const n = D.qty(c.id); return `<button class="pocket${n ? '' : ' gap'}" data-id="${c.id}"><span class="slot">${n ? pic(c, 'normal', c.name) + (n > 1 ? `<em>${n}</em>` : '') : esc(c.name)}</span><span class="cap">#${esc(c.num)}<br>TCG ${usd(D.cheapest(c, 'tcg'))}<br>CK ${usd(D.cheapest(c, 'ck'))}${decked.has(c.id) ? `<br><b>In ${esc(decked.get(c.id))}</b>` : ''}</span></button>`; }).join('') || '<p>Nothing here.</p>'}</div>
      ${D.singlesIn(code).length || pinned().includes(code) ? '<div class="pad stack"><button data-do="clear">Reset or delete this set</button></div>' : ''}`;
  };
  draw();
  view.onclick = async e => {
    const p = e.target.closest('.pocket'), d = e.target.closest('[data-do]')?.dataset.do;
    if (p) return openCard(all.find(c => c.id === p.dataset.id), draw);
    if (!d) return;
    if (d === 'clear') return askClear(code, deleted => { if (deleted) location.hash = D.isPreconSet(code) ? '#decks' : '#sets'; else draw(); });
    if (d === 'copy') {
      const gone = all.filter(c => (extras || c.main) && !D.qty(c.id));
      return copy(gone.map(c => `1 ${c.name} [${code.toUpperCase()}] ${c.num}`).join('\n'), `${gone.length} missing cards copied`);
    }
    if (d === 'extras') pref.set('extras', (extras = !extras) ? '1' : '0');
    else if (d === 'sort') pref.set('sort', sort = sort === 'price' ? 'num' : 'price');
    else pref.set('show', show = d);
    draw();
  };
}
const copy = (t, msg) => navigator.clipboard.writeText(t).then(() => toast(msg), () => toast('Your phone blocked copying.'));

// ---- card sheet --------------------------------------------------------
let onChange;
function openCard(c, changed) {
  onChange = changed;
  const draw = () => {
    sheet.innerHTML = `<div class="card"><div class="top">${pic(c, 'normal', c.name)}<div class="stack" style="align-content:start"><h2>${esc(c.name)}</h2><p class="dim">${esc(setOf(c.set).name)} #${esc(c.num)}</p><button data-x>Close</button></div></div>
    ${D.fins(c).map(f => `<div class="fin"><b>${D.FIN[f]}</b><span class="step"><button data-f="${f}" data-by="-1" aria-label="Remove one ${D.FIN[f]}">−</button><b>${D.qty(c.id, f)}</b><button data-f="${f}" data-by="1" aria-label="Add one ${D.FIN[f]}">+</button></span>
      <span class="shops"><a target="_blank" rel="noopener" href="${esc(D.link(c, 'tcg', f))}">TCGplayer<b>${usd(D.price(c, 'tcg', f))}</b></a><a target="_blank" rel="noopener" href="${esc(D.link(c, 'ck', f))}">Card Kingdom<b>${usd(D.price(c, 'ck', f))}</b></a></span></div>`).join('')}
    ${D.inDecks(c.id).map(x => `<p>Plus ${x.qty} in your ${esc(x.deck.name)} ${x.deck.scene ? 'scene' : 'deck'}</p>`).join('')}
    <button data-prints>Other printings</button></div>`;
  };
  draw();
  sheet.onclick = async e => {
    if (e.target === sheet || e.target.closest('[data-x]')) return sheet.close();
    if (e.target.closest('[data-prints]')) return showPrints(c.name, p => openCard(p, changed));
    const b = e.target.closest('[data-by]');
    if (b && await update([{ card: c, fin: b.dataset.f, by: +b.dataset.by }])) { draw(); }
  };
  if (!sheet.open) sheet.showModal();
}
sheet.addEventListener('close', () => { onChange?.(); onChange = null; });
async function showPrints(name, pick) {
  sheet.innerHTML = '<div class="card"><h2>Finding printings…</h2></div>';
  sheet.onclick = e => { if (e.target === sheet) sheet.close(); };
  if (!sheet.open) sheet.showModal();
  await D.loadNames();
  const m = D.matchName(name, 5).find(x => x.name === name);
  const date = c => setOf(c.set).date ?? '', cards = m ? (await D.cardsOf(D.printsOf(m))).sort((a, b) => date(b).localeCompare(date(a))) : [];
  sheet.innerHTML = `<div class="card"><h2>${esc(name)}</h2><p>Which one is it?</p><div class="picks">${cards.map((c, i) => `<button data-i="${i}">${pic(c, 'normal', '')}${esc(setOf(c.set).name)} #${esc(c.num)}<br>${usd(D.cheapest(c, 'tcg'))}</button>`).join('')}</div><button data-x>Cancel</button></div>`;
  sheet.onclick = e => {
    if (e.target === sheet || e.target.closest('[data-x]')) return sheet.close();
    const b = e.target.closest('[data-i]'); if (b) pick(cards[b.dataset.i]);
  };
}

// ---- precon decks ------------------------------------------------------
const year = d => d.date ? d.date.slice(0, 4) : '';
const deckRow = (attr, c, d, val = '') => `<li>${attr.startsWith('href') ? `<a class="deck" ${attr}>` : `<button class="deck" ${attr}>`}${c ? pic(c, 'small') : '<span></span>'}<span><b>${esc(d.name)}</b><span class="dim">${d.set ? esc(setOf(d.set).name) : 'Your own deck'}${year(d) ? `, ${year(d)}` : ''}<br>${D.deckSize(d)} cards</span></span><span class="num">${val}</span>${attr.startsWith('href') ? '</a>' : '</button>'}</li>`;
const leader = async d => (await D.deckCards({ ...d, ...(d.list ? { list: d.list.slice(0, 1) } : { cards: d.cards.filter(c => c.id === (d.leaders[0] ?? d.cards[0].id)) }) }).catch(() => []))[0]?.card;
async function showDecks() {
  const me = ++turn, mine = D.myPrecons().sort((a, b) => b.added - a.added);
  view.innerHTML = `<div class="head"><p class="dim"><a href="#sets">Binder</a></p><h1>Precon decks</h1><p class="dim">${mine.length} owned</p>
    ${mine.length ? '<div class="worth"><div><span class="dim">TCGplayer</span><b id="w-tcg">…</b></div><div><span class="dim">Card Kingdom</span><b id="w-ck">…</b></div></div>' : ''}</div>
    <div class="pad stack"><button class="go" id="scandeck">Scan a commander</button></div>
    <ul class="rows" id="mydecks"></ul><div id="loose"></div><div class="pad"><input type="search" id="deckq" placeholder="Find any precon or commander" aria-label="Find any precon or commander"></div><ul class="rows" id="alldecks"></ul>`;
  $('scandeck').onclick = () => { setMode('deck'); location.hash = '#scan'; };
  let hits = [], asked = 0;
  $('deckq').oninput = async () => {
    const now = ++asked, q = D.norm($('deckq').value);
    if (q.length < 2) return void ($('alldecks').innerHTML = '');
    const found = (await D.loadPrecons()).filter(d => D.norm([d.name, ...d.leaders].join(' ')).includes(q)).slice(0, 25), art = await Promise.all(found.map(leader));
    if (now !== asked || me !== turn) return;
    hits = found;
    $('alldecks').innerHTML = found.map((d, i) => deckRow(`data-i="${i}"`, art[i], d)).join('') || '<li class="dim">No precon with that name</li>';
  };
  view.onclick = e => { const b = e.target.closest('#alldecks [data-i]'); if (b) offerDeck(hits[b.dataset.i], showDecks); };
  const [vals, art] = await Promise.all([Promise.all(mine.map(d => worthAll(d.cards))), Promise.all(mine.map(leader))]);
  if (me !== turn) return;
  if (mine.length) { $('w-tcg').textContent = usd(vals.reduce((n, v) => n + v.tcg, 0)); $('w-ck').textContent = D.meta.ck ? usd(vals.reduce((n, v) => n + v.ck, 0)) : '–'; }
  $('mydecks').innerHTML = mine.map((d, i) => deckRow(`href="#deck-${esc(d.uid)}"`, art[i], d, usd(vals[i].tcg))).join('');
  // Single cards from precon sets live here, not in the Binder's list of sets
  gatherDecks(showDecks);
  const loose = [...tally()].map(([code, t]) => ({ s: setOf(code), ...t })).filter(h => D.isPreconSet(h.s.code)).sort(newest);
  if (!loose.length) return;
  const info = await setInfo(loose), found = await Promise.all(loose.map(h => D.preconsWith(h.rows).catch(() => [])));
  if (me !== turn) return;
  const guess = found.map((f, i) => f.length && f[0].n > (f[1]?.n ?? 0) ? { ...f[0], of: loose[i].ids.size } : null);
  $('loose').innerHTML = `<div class="listhead"><h2>Loose precon cards</h2></div><ul class="rows">${info.map((h, i) => setRow(h.s, h.n, usd(h.w.tcg))
    + (guess[i] ? `<li><button data-guess="${i}"><span></span><span class="dim">${guess[i].n} of these come${guess[i].n === 1 ? 's' : ''} in ${esc(guess[i].deck.name)}. Own the whole deck?</span><span class="num">Add it</span></button></li>` : '')).join('')}</ul>`;
  $('loose').onclick = e => { const b = e.target.closest('[data-guess]'); if (b) offerDeck(guess[b.dataset.guess].deck, showDecks); };
}
async function showDeck(uid) {
  const me = ++turn, d = D.decks.get(uid);
  if (!d || d.scene) return void (location.hash = '#decks');
  view.innerHTML = '<p class="pad">Opening deck…</p>';
  const [rows, w] = await Promise.all([D.deckCards(d), worthAll(d.cards)]), doubles = D.spares(d).reduce((n, r) => n + r.qty, 0), used = (d.used ?? []).reduce((n, r) => n + r.qty, 0);
  if (me !== turn) return;
  view.innerHTML = `<div class="head"><p class="dim"><a href="#decks">Precon decks</a></p><h1>${esc(d.name)}</h1><p>${d.set ? `${esc(setOf(d.set).name)}, ` : ''}${D.deckSize(d)} cards</p>
    <div class="worth"><div><span class="dim">TCGplayer</span><b>${usd(w.tcg)}</b></div><div><span class="dim">Card Kingdom</span><b>${D.meta.ck ? usd(w.ck) : '–'}</b></div></div></div>
    <div class="pad stack">${d.leaders.length ? `<a class="btn go" href="#up-${esc(uid)}">Upgrade this deck</a>` : ''}${doubles ? `<p>You also have ${doubles} of these as single cards. If they’re the same cards, count them once.</p><button id="absorb">Move them into this deck</button>` : ''}</div>
    <div class="grid">${rows.map((r, i) => `<button class="pocket" data-i="${i}"><span class="slot">${pic(r.card, 'normal', r.card.name)}${r.qty > 1 ? `<em>${r.qty}</em>` : ''}</span><span class="cap">${r.fin === 'n' ? '' : `${D.FIN[r.fin]}<br>`}TCG ${usd(D.price(r.card, 'tcg', r.fin))}<br>CK ${usd(D.price(r.card, 'ck', r.fin))}</span></button>`).join('')}</div>
    <div class="pad stack"><button id="drop">Remove this deck</button></div>`;
  if ($('absorb')) $('absorb').onclick = async () => { try { await D.absorb(uid); toast('Counted once now'); } catch { toast('Not saved. Try again.'); } showDeck(uid); };
  view.onclick = e => { const p = e.target.closest('.pocket'); if (p) openCard(rows[p.dataset.i].card); };
  $('drop').onclick = () => {
    onChange = null;
    sheet.innerHTML = `<div class="card"><h2>Remove ${esc(d.name)}?</h2><p>All ${D.deckSize(d)} cards leave your collection. ${used ? `The ${used} you had moved in go back to your single cards.` : 'Cards you added one by one stay.'}</p><button class="go" data-yes>Remove deck</button><button data-x>Keep it</button></div>`;
    sheet.onclick = async e => {
      if (e.target.closest('[data-yes]')) { try { await D.dropDeck(uid); passOn([d.key]); toast('Deck removed'); location.hash = '#decks'; } catch { toast('Not removed. Try again.'); } sheet.close(); }
      else if (e.target === sheet || e.target.closest('[data-x]')) sheet.close();
    };
    sheet.showModal();
  };
}
// ---- scenes ------------------------------------------------------------
async function sceneProgress() { // how many cards of each scene you hold, without loading the cards
  const held = new Set([...D.owned.values()].map(o => `${o.set}:${o.num}`)), mine = D.myScenes();
  return (await D.loadScenes()).map(s => {
    const own = mine.filter(d => d.key === s.key), at = new Set(own.flatMap(d => d.cards.map(c => `${c.set}:${c.num}`)));
    return { s, own: own.length, of: s.slots.length, have: s.slots.filter(a => a.some(p => at.has(`${p.set}:${p.num}`) || held.has(`${p.set}:${p.num}`))).length };
  });
}
async function showScenes() {
  const me = ++turn;
  view.innerHTML = '<p class="pad">Opening scenes…</p>';
  const all = await sceneProgress();
  if (me !== turn) return;
  if (!all.length) { view.innerHTML = '<div class="pad stack"><h1>Scenes</h1><p>The scene list isn’t available yet. Try again tomorrow.</p></div>'; return; }
  const art = await Promise.all(all.map(x => D.cardsOf([x.s.slots[0][0]]).then(c => c[0], () => null)));
  if (me !== turn) return;
  all.forEach((x, i) => { x.art = art[i]; });
  let show = pref.get('scenes', 'all');
  const row = x => `<li><a class="deck" href="#${esc(x.s.key)}">${x.art ? pic(x.art, 'small') : '<span></span>'}<span><b>${esc(x.s.name)}</b><span class="dim">${x.s.box ? 'Scene Box' : 'From boosters'}<br>${x.have === x.of ? 'Complete' : `${x.have} of ${x.of}`}${x.own > 1 ? `, ${x.own} copies` : ''}</span><span class="bar" style="display:block"><i style="width:${100 * x.have / x.of}%"></i></span></span><span class="num">${x.have === x.of ? 'Have it' : x.have ? '' : 'Add'}</span></a></li>`;
  const draw = () => {
    const list = all.filter(x => show === 'have' ? x.have : show === 'box' ? x.s.box : show === 'boost' ? !x.s.box : true), by = new Map();
    for (const x of [...list].sort((a, b) => b.s.date.localeCompare(a.s.date) || a.s.set.localeCompare(b.s.set) || b.s.box - a.s.box)) { const n = setOf(x.s.set).name; (by.get(n) ?? by.set(n, []).get(n)).push(x); }
    view.innerHTML = `<div class="head"><p class="dim"><a href="#sets">Binder</a></p><h1>Scenes</h1><p>${all.filter(x => x.have === x.of).length} of ${all.length} complete</p></div>
      <div class="tabs">${[['all', 'All'], ['have', 'Mine'], ['box', 'Scene Boxes'], ['boost', 'From boosters']].map(([k, t]) => `<button data-do="${k}" aria-pressed="${show === k}">${t}</button>`).join('')}</div>
      ${[...by].map(([n, xs]) => `<div class="listhead"><h2>${esc(n)}</h2></div><ul class="rows">${xs.map(row).join('')}</ul>`).join('') || '<p class="pad">None yet. Pick All, then open the one you have.</p>'}`;
  };
  draw();
  view.onclick = e => { const d = e.target.closest('[data-do]')?.dataset.do; if (d) { pref.set('scenes', show = d); draw(); } };
}
async function showScene(key) {
  const me = ++turn;
  view.innerHTML = '<p class="pad">Opening scene…</p>';
  const s = (await D.loadScenes()).find(x => x.key === key);
  if (!s) return void (location.hash = '#scenes');
  const rows = await D.sceneCards(s);
  if (me !== turn) return;
  const mine = D.myScenes().filter(d => d.key === key), have = rows.filter(x => x.n).length, done = have === rows.length, fin = s.box ? 'f' : 'n';
  const cost = shop => rows.filter(x => !x.n).reduce((t, x) => t + (D.price(x.card, shop, fin) ?? D.cheapest(x.card, shop) ?? 0), 0);
  view.innerHTML = `<div class="head"><p class="dim"><a href="#scenes">Scenes</a></p><h1>${esc(s.name)}</h1><p>${esc(setOf(s.set).name)}, ${s.box ? 'Scene Box' : 'from boosters'}. ${done ? 'You have it all.' : `${have} of ${rows.length} cards`}</p>
    ${done ? '' : `<div class="worth"><div><span class="dim">To finish, TCGplayer</span><b>${usd(cost('tcg'))}</b></div><div><span class="dim">To finish, Card Kingdom</span><b>${D.meta.ck ? usd(cost('ck')) : '–'}</b></div></div>`}</div>
    <div class="scene" style="--n:${s.cols}">${rows.map((x, i) => `<button data-i="${i}" class="${x.n ? '' : 'gap'}" aria-label="${esc(x.card.name)}${x.n ? '' : ', missing'}">${x.n ? pic(x.card, 'normal', x.card.name) : `<span>${s.cols > 3 ? `#${esc(x.card.num)}` : esc(x.card.name)}</span>`}</button>`).join('')}</div>
    <div class="pad stack"><button class="go" id="own">${mine.length ? 'Add another copy' : s.box ? 'I have this Scene Box' : 'I have this whole scene'}</button>${mine.length ? '<button id="unown">Remove this scene</button>' : ''}</div>
    <ul class="rows">${rows.map((x, i) => `<li><button data-i="${i}"><span class="num">${x.n ? '✓' : ''}</span><span><b>${esc(x.card.name)}</b><span class="dim">#${esc(x.card.num)}${x.n > 1 ? `, you have ${x.n}` : x.n ? '' : ', missing'}</span></span><span class="num">${usd(D.price(x.card, 'tcg', fin) ?? D.cheapest(x.card, 'tcg'))}</span></button></li>`).join('')}</ul>`;
  view.onclick = e => { const b = e.target.closest('[data-i]'); if (b) openCard(rows[b.dataset.i].card, () => showScene(key)); };
  $('own').onclick = () => {
    const dup = D.spares({ cards: rows.map(x => ({ id: x.card.id, qty: 1 })) }).length, both = rows.some(x => D.fins(x.card).includes('n')) && rows.some(x => D.fins(x.card).includes('f'));
    onChange = null;
    sheet.innerHTML = `<div class="card"><h2>${esc(s.name)}</h2><p>This adds all ${rows.length} cards to your scenes. They stay together, apart from your sets.</p>
      ${both ? `<label class="tick" style="justify-content:start"><input type="checkbox" id="shiny"${s.box ? ' checked' : ''}><span>Mine are foil${s.box ? ', as they come in the box' : ''}</span></label>` : ''}
      ${dup ? `<label class="tick" style="justify-content:start;text-align:start"><input type="checkbox" id="usedup" checked><span>${dup} ${dup === 1 ? 'is' : 'are'} already in your single cards. Move ${dup === 1 ? 'it' : 'them'} into the scene so nothing counts twice.</span></label>` : ''}
      <button class="go" data-yes>Add it</button><button data-x>Cancel</button></div>`;
    sheet.onclick = async e => {
      if (e.target === sheet || e.target.closest('[data-x]')) return sheet.close();
      if (!e.target.closest('[data-yes]')) return;
      const f = $('shiny') ? $('shiny').checked ? 'f' : 'n' : fin, move = !!$('usedup')?.checked;
      sheet.onclick = null;
      try { await D.ownScene(s, f, move); toast(`${s.name} added`); navigator.vibrate?.(40); } catch (err) { toast(err.message || 'Not saved. Try again.'); }
      sheet.close(); showScene(key);
    };
    sheet.showModal();
  };
  if ($('unown')) $('unown').onclick = () => {
    const d = mine.sort((a, b) => b.added - a.added)[0], used = (d.used ?? []).length;
    onChange = null;
    sheet.innerHTML = `<div class="card"><h2>Remove ${esc(s.name)}?</h2><p>${mine.length > 1 ? 'One copy leaves' : 'It leaves'} your collection.${used ? ` The ${used} card${used === 1 ? '' : 's'} you had moved in go back to your single cards.` : ''}</p><button class="go" data-yes>Remove</button><button data-x>Keep it</button></div>`;
    sheet.onclick = async e => {
      if (e.target.closest('[data-yes]')) { try { await D.dropDeck(d.uid); toast('Scene removed'); } catch { toast('Not removed. Try again.'); } sheet.close(); showScene(key); }
      else if (e.target === sheet || e.target.closest('[data-x]')) sheet.close();
    };
    sheet.showModal();
  };
}

// ---- deck upgrades -----------------------------------------------------
let brain;
async function showUpgrade(uid) {
  const me = ++turn, d0 = D.decks.get(uid);
  if (!d0) return void (location.hash = '#decks');
  view.innerHTML = '<p class="pad">Studying your deck…</p>';
  brain ??= load(...await D.loadPlanner());
  if (me !== turn) return;
  const list = k => { try { return JSON.parse(pref.get(`${k}-${uid}`, '[]')); } catch { return []; } };
  let bracket = +pref.get('bracket', '3'), budget = pref.get('budget', '100'), r, open = 0, working = false;
  if (!BRACKETS[bracket]) bracket = 3;
  const lead = d0.cards.filter(c => d0.leaders.includes(c.id)).map(c => c.name);
  const draw = async () => {
    const d = D.decks.get(uid), my = ++open, done = d.swaps ?? [];
    r = plan(brain, d.cards, lead, { bracket, budget: +budget > 0 ? +budget : null, only: budget === 'own', own: new Set([...D.owned.values()].map(o => canon(o.name))),
      keep: new Set([...list('keep'), ...done.map(s => canon(s.put.name))]), skip: new Set([...list('skip'), ...done.map(s => canon(s.out.name))]), done: done.length });
    const rows = await Promise.all(r.swaps.map(async s => {
      const i = s.print.indexOf(':'), row = d.cards.find(c => canon(c.name) === s.out);
      const [[a], [b]] = await Promise.all([D.cardsOf([{ set: row.set, num: row.num }]), D.cardsOf([{ set: s.print.slice(0, i), num: s.print.slice(i + 1) }])]);
      return { ...s, row, a, b };
    }));
    if (me !== turn || my !== open) return;
    r.rows = rows.filter(s => s.a && s.b);
    const has = [r.now.gc.length && `${r.now.gc.length} Game Changer${r.now.gc.length > 1 ? 's' : ''} (${r.now.gc.join(', ')})`, r.now.combos.length && `a two-card combo (${r.now.combos[0].join(' + ')})`, r.now.land.length && `mass land denial (${r.now.land.join(', ')})`].filter(Boolean);
    const cost = s => s.own ? '<b>You own this</b>' : `TCG ${usd(s.tcg)}<br>CK ${usd(s.ck)}`, buy = r.rows.filter(s => !s.own), B = BRACKETS[bracket];
    view.innerHTML = `<div class="head"><p class="dim"><a href="#deck-${esc(uid)}">${esc(d.name)}</a></p><h1>Upgrade</h1>
      <p>Now: by its cards, this is Bracket ${r.now.bracket}, ${BRACKETS[r.now.bracket].name}${has.length ? `, because of ${esc(has.join(' and '))}` : ''}.${r.themes.length ? ` Main themes: ${esc(r.themes.slice(0, 3).join(', '))}.` : ''}</p></div>
      <div class="pad stack"><h2>Which bracket?</h2><div class="brackets">${Object.entries(BRACKETS).map(([n, b]) => `<button data-b="${n}" aria-pressed="${+n === bracket}"><b>${n}</b>${b.name}</button>`).join('')}</div><p>${B.about}</p>
      <label>Budget <select id="budget">${[['25', '$25'], ['50', '$50'], ['100', '$100'], ['250', '$250'], ['0', 'No limit'], ['own', 'Only cards I own']].map(([v, t]) => `<option value="${v}"${v === budget ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
      ${r.rows.length ? `<p><b>${r.rows.length} swap${r.rows.length > 1 ? 's' : ''}</b>${buy.length ? `, ${buy.length} to buy: TCGplayer ${usd(buy.reduce((n, s) => n + (s.tcg ?? 0), 0))}, Card Kingdom ${usd(buy.reduce((n, s) => n + (s.ck ?? 0), 0))}` : ', nothing to buy'}</p>${buy.length ? '<button data-shop>Copy shopping list</button>' : ''}`
        : `<p><b>${done.length >= B.swaps ? `You’ve made all ${done.length} swaps planned for this bracket.` : budget === 'own' ? 'None of your single cards would improve this deck.' : 'No more swaps worth making with this budget.'}</b></p>`}
      ${list('keep').length + list('skip').length ? '<button data-reset>Bring back cards I passed on</button>' : ''}</div>
      <ul class="swaps">${r.rows.map((s, i) => `<li><div><span class="tag">Remove</span>${pic(s.a, 'normal', s.out)}<b>${esc(s.out)}</b><span class="dim">${esc(s.outWhy)}</span></div>
        <div><span class="tag add">Add</span>${pic(s.b, 'normal', s.add)}<b>${esc(s.add)}</b><span class="dim">${esc(s.addWhy)}</span><span class="cap">${cost(s)}</span></div>
        <div class="acts"><button class="go" data-done="${i}">I swapped it</button><button data-keep="${i}">Keep old card</button><button data-skip="${i}">Another pick</button></div></li>`).join('')}</ul>
      ${done.length ? `<div class="pad"><h2>Swaps you’ve made</h2></div><ul class="rows">${done.map((s, i) => `<li><button data-undo="${i}"><span></span><span><b>${esc(s.put.name)}</b><span class="dim">replaced ${esc(s.out.name)}</span></span><span class="num">Undo</span></button></li>`).join('')}</ul>` : ''}
      <p class="pad dim">Suggestions weigh how often Commander players use a card, how well it fits this deck, and price. They’re a starting point, so trust your own taste. Limits follow the December 14, 2026 brackets. Card tags come from Scryfall’s community and combos from Commander Spellbook.</p>`;
    $('budget').onchange = e => { pref.set('budget', budget = e.target.value); draw(); };
  };
  await draw();
  view.onclick = async e => {
    const t = e.target.closest('button, img'); if (!t || working) return;
    const v = t.dataset, add = (k, n) => pref.set(`${k}-${uid}`, JSON.stringify([...list(k), n]));
    if (t.tagName === 'IMG') { const s = r.rows[[...view.querySelectorAll('.swaps li')].indexOf(t.closest('li'))]; return void (s && openCard(t.alt === s.out ? s.a : s.b)); }
    if (v.b) pref.set('bracket', bracket = +v.b);
    else if (v.keep) add('keep', r.rows[v.keep].out);
    else if (v.skip) add('skip', r.rows[v.skip].add);
    else if ('reset' in v) { pref.set(`keep-${uid}`, '[]'); pref.set(`skip-${uid}`, '[]'); }
    else if ('shop' in v) return copy(r.rows.filter(s => !s.own).map(s => `1 ${s.add}`).join('\n'), 'Shopping list copied');
    else if (v.done || v.undo) {
      working = true;
      try {
        if (v.done) { const s = r.rows[v.done]; await D.swap(uid, s.row, s.b); toast(`${s.add} is in. ${s.out} moved to your single cards.`); }
        else await D.unswap(uid, +v.undo);
      } catch { toast('Not saved. Try again.'); }
      working = false;
    } else return;
    await draw();
  };
}
// Shows a precon and adds all of it with one tap
async function offerDeck(p, added) {
  onChange = null;
  sheet.innerHTML = '<div class="card"><h2>Opening decklist…</h2></div>'; sheet.onclick = e => { if (e.target === sheet) sheet.close(); };
  if (!sheet.open) sheet.showModal();
  let rows, w;
  try { rows = await D.deckCards(p); w = await worthAll(rows); } catch { sheet.close(); return toast('That decklist didn’t load. Check your connection.'); }
  const have = [...D.decks.values()].filter(d => d.key === p.key).length, n = D.deckSize(p), dup = D.spares({ cards: rows }).reduce((t, r) => t + r.qty, 0);
  sheet.innerHTML = `<div class="card"><div class="lead">${rows.filter(r => p.leaders.includes(r.card.name)).slice(0, 2).map(r => pic(r.card, 'normal', r.card.name)).join('')}</div>
    <div><h2>${esc(p.name)}</h2><p class="dim">${esc(setOf(p.set).name)}${year(p) ? `, ${year(p)}` : ''}</p></div>
    <p>${n} cards. TCGplayer ${usd(w.tcg)}, Card Kingdom ${D.meta.ck ? usd(w.ck) : '–'}.${p.lost ? ` ${p.lost} more couldn’t be matched.` : ''}</p>
    ${have ? `<p><b>You already have ${have === 1 ? 'this deck' : `${have} of these`}.</b></p>` : ''}
    ${dup ? `<label class="tick" style="justify-content:start;text-align:start"><input type="checkbox" id="usedup" checked><span>${dup} of these ${dup === 1 ? 'is' : 'are'} already in your single cards. Move ${dup === 1 ? 'it' : 'them'} into the deck so nothing counts twice.</span></label>` : ''}
    <button class="go" data-yes>${have ? 'Add another copy' : `Add all ${n} cards`}</button><button data-x>Cancel</button></div>`;
  let busyAdd = false;
  sheet.onclick = async e => {
    if (e.target === sheet || e.target.closest('[data-x]')) return sheet.close();
    if (!e.target.closest('[data-yes]') || busyAdd) return;
    busyAdd = true;
    const move = $('usedup')?.checked;
    try { const d = await D.ownDeck(p); if (move) await D.absorb(d.uid); sheet.close(); toast(`${p.name} added`); navigator.vibrate?.(40); added?.(d); }
    catch (err) { busyAdd = false; toast(err.message || 'Not saved: your phone’s storage may be full.'); }
  };
}
// The scanned card leads, or is in, more than one precon
async function pickDeck(card, { led, list }, added) {
  const art = await Promise.all(list.map(leader));
  onChange = null;
  sheet.innerHTML = `<div class="card"><h2>${led ? 'Which deck is it?' : `${esc(card.name)} isn’t a face commander`}</h2>${led ? '' : '<p>It comes in these precons:</p>'}<ul class="rows" style="padding:0">${list.map((d, i) => deckRow(`data-i="${i}"`, art[i], d)).join('')}</ul><button data-x>Cancel</button></div>`;
  sheet.onclick = e => {
    if (e.target === sheet || e.target.closest('[data-x]')) return sheet.close();
    const b = e.target.closest('[data-i]'); if (b) offerDeck(list[b.dataset.i], added);
  };
  if (!sheet.open) sheet.showModal();
}

// ---- find --------------------------------------------------------------
async function showFind() {
  const me = ++turn;
  view.innerHTML = '<div class="pad stack"><h1>Find a card</h1><input type="search" id="q" placeholder="Card name" aria-label="Card name"></div><ul class="rows" id="hits"></ul>';
  $('q').focus();
  await D.loadNames();
  if (me !== turn) return;
  const go = () => { const q = $('q')?.value.trim() ?? ''; if ($('hits')) $('hits').innerHTML = q.length < 2 ? '' : D.searchNames(q).map(n => `<li><button data-name="${esc(n.name)}"><span></span><b>${esc(n.name)}</b><span class="dim">${D.printsOf(n).length}</span></button></li>`).join('') || '<li>No card with that name</li>'; };
  $('q').oninput = go; go();
  view.onclick = e => { const b = e.target.closest('[data-name]'); if (b) showPrints(b.dataset.name, c => openCard(c)); };
}

// ---- more --------------------------------------------------------------
function showMore() {
  ++turn;
  const at = D.meta.at ? new Date(D.meta.at) : null, old = at && Date.now() - at > 3 * 864e5;
  view.innerHTML = `<div class="pad stack"><h1>More</h1>
    <p>Prices updated ${at ? at.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never'}.${old ? ' <b>That’s old: check the Actions tab of your GitHub repository.</b>' : ''}</p>
    <p class="dim">TCGplayer market prices come from Scryfall. Card Kingdom prices are near mint${D.meta.ck ? `, from ${esc(D.meta.ck)}` : ' and are unavailable today'}.</p>
    ${installer ? '<button id="install">Install on this phone</button>' : ''}
    <h2>Back up</h2><p>Your collection is saved only on this phone. Save a copy now and then.</p>
    <button id="out" class="go">Save a backup</button>
    <label class="btn" for="in">Import a backup or ManaBox file</label><input type="file" id="in" accept=".csv,text/csv,text/plain" hidden>
    <p class="dim">Decks in a ManaBox file go to Precon decks, and everything else to its set.</p>
    <p class="dim">Card data and images from Scryfall. Unofficial fan content, not approved or endorsed by Wizards of the Coast.</p></div>`;
  view.onclick = null;
  if ($('install')) $('install').onclick = () => { installer.prompt(); installer = null; $('install').remove(); };
  $('out').onclick = async () => {
    const d = new Date(), day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    const file = new File([D.toCSV(D.exportRows())], `binder-${day}.csv`, { type: 'text/csv' });
    if (navigator.canShare?.({ files: [file] })) try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
  $('in').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      toast('Reading your file…');
      const { list, skipped, missed, tokens, all, decks, manabox } = await D.readImport(await f.text());
      const say = ds => { const n = list.reduce((t, x) => t + x.by, 0), k = ds.length; return `${n.toLocaleString()} single card${n === 1 ? '' : 's'}${k ? ` and ${k} deck${k === 1 ? '' : 's'}` : ''}`; };
      const other = missed.length - tokens, full = D.owned.size + D.decks.size > 0, had = all.length - decks.length;
      const left = [tokens && 'tokens, which this app doesn’t track', other && `${other} row${other === 1 ? '' : 's'} that didn’t match a card (${missed.filter(m => !m.token).slice(0, 3).map(m => m.name).join(', ')}${other > 3 ? '…' : ''})`].filter(Boolean).join(' and ');
      $('toast').classList.remove('on');
      sheet.innerHTML = `<div class="card"><h2>${say(all)}</h2>
        ${all.length ? `<p>Decks: ${esc(all.map(d => `${d.name} (${D.deckSize(d)})`).join(', '))}</p>` : ''}
        ${skipped ? `<p>Left out: ${esc(left)}.</p>` : ''}
        ${full ? `<button class="go" data-all>Replace my collection with this</button><p class="dim">Best if this file has everything, or you’ve imported it before. Cards you only scanned here are removed${manabox && D.myScenes().length ? ', but your scenes stay' : ''}.</p>
          <button data-add>Add to what I have</button><p class="dim">Cards already here are counted again.${had ? ` ${had} deck${had === 1 ? ' you already have is' : 's you already have are'} skipped.` : ''}</p>` : '<button class="go" data-add>Import</button>'}
        <button data-x>Cancel</button></div>`;
      sheet.onclick = async ev => {
        if (ev.target === sheet || ev.target.closest('[data-x]')) return sheet.close();
        const swap = ev.target.closest('[data-all]'); if (!swap && !ev.target.closest('[data-add]')) return;
        sheet.onclick = null;
        try {
          if (!swap) { await D.addDecks(decks); await D.change(list); sheet.close(); return toast(`${say(decks)} added`); }
          // ManaBox doesn't know about scenes, so keep them and count their cards once
          const kept = manabox ? D.myScenes().map(d => ({ ...d, used: [] })) : [];
          const old = await D.replaceAll({ cards: D.asRows(list), decks: [...all, ...kept] });
          for (const d of kept) await D.absorb(d.uid);
          sheet.innerHTML = `<div class="card"><h2>Collection replaced</h2><p>You now have ${say(all)}.</p><button class="go" data-x>Done</button><button data-back>Undo</button></div>`;
          sheet.onclick = async e => {
            if (e.target.closest('[data-back]')) { try { await D.replaceAll(old); toast('Your old collection is back'); } catch { return toast('Not put back. Try again.'); } sheet.close(); }
            else if (e.target === sheet || e.target.closest('[data-x]')) sheet.close();
          };
        } catch { sheet.close(); toast('Not saved: your phone’s storage may be full.'); }
      };
      sheet.showModal();
    } catch (err) { toast(err.message); }
  };
}

// ---- scanner -----------------------------------------------------------
const cam = $('cam'), hint = t => $('hint').textContent = t;
let mode = 'card', lastLead = null;
function setMode(m) {
  mode = m; lastLead = null; $('seen').textContent = '';
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === m);
  for (const e of document.querySelectorAll('[data-for]')) e.hidden = e.dataset.for !== m;
  $('session').hidden = m !== 'card'; $('result').innerHTML = ''; last = null;
  if (stream) hint(ready());
  if (m === 'deck') D.loadPrecons().catch(() => {});
  if (watcher) watcher.armed = true;
}
const ready = () => mode === 'deck' ? 'Scan the deck’s commander' : 'Fill the frame with a card';
let wake, stream, timer, watcher, busy = false, last = null, tries = 0, lastTry = 0, session = { n: 0, tcg: 0, ck: 0 };
// The framed card plus some room around it, so its edges can be found when it's turned
function crop(src, w, h, box) {
  const m = box.h * .16, x = Math.max(0, box.x - m), y = Math.max(0, box.y - m), W = Math.min(w, box.x + box.w + m) - x, H = Math.min(h, box.y + box.h + m) - y;
  const k = Math.min(1, 1300 / box.h), c = document.createElement('canvas'); c.width = Math.round(W * k); c.height = Math.round(H * k);
  c.getContext('2d', { willReadFrequently: true }).drawImage(src, x, y, W, H, 0, 0, c.width, c.height);
  return { shot: c, box: { x: (box.x - x) * k, y: (box.y - y) * k, w: box.w * k, h: box.h * k } };
}
function grab() {
  const v = cam.getBoundingClientRect(), f = $('frame').getBoundingClientRect(), k = Math.max(v.width / cam.videoWidth, v.height / cam.videoHeight);
  const ox = (cam.videoWidth * k - v.width) / 2, oy = (cam.videoHeight * k - v.height) / 2;
  return { x: (f.left - v.left + ox) / k, y: (f.top - v.top + oy) / k, w: f.width / k, h: f.height / k };
}
async function start() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 2560 }, height: { ideal: 1440 } } });
  } catch { hint('No camera access. Allow it in your browser settings, or use Photo.'); return; }
  if ($('scan').hidden) return stop();
  cam.srcObject = stream; await cam.play().catch(() => {});
  $('start').hidden = true; hint('Loading the card reader…');
  const track = stream.getVideoTracks()[0], caps = track.getCapabilities?.() ?? {};
  $('torch').hidden = !caps.torch;
  if (caps.focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  try { await prepare(); } catch (e) { hint(e.message); return; }
  if (!stream) return;
  wake = await navigator.wakeLock?.request('screen').catch(() => null); // keep the screen on while scanning
  if (!stream) { wake?.release(); return; }
  hint(ready());
  watcher = new Watcher(); clearInterval(timer);
  timer = setInterval(() => {
    if (busy || !cam.videoWidth || sheet.open || document.hidden) return;
    const b = grab(), small = document.createElement('canvas'); small.width = 48; small.height = 67;
    small.getContext('2d').drawImage(cam, b.x, b.y, b.w, b.h, 0, 0, 48, 67);
    if (watcher.tick(small) && $('auto').checked && Date.now() - lastTry > 250) shoot(true);
  }, 120);
}
function stop() {
  clearInterval(timer); wake?.release().catch(() => {}); wake = null; stream?.getTracks().forEach(t => t.stop()); stream = null; cam.srcObject = null;
  $('start').hidden = false; $('torch').hidden = true; $('torch').setAttribute('aria-pressed', 'false'); hint('Tap Start to scan');
}
const shoot = auto => stream && cam.videoWidth ? read(crop(cam, cam.videoWidth, cam.videoHeight, grab()), auto) : hint('Start the camera first');
async function read({ shot, box }, auto) {
  if (busy) return;
  busy = true; $('seen').textContent = ''; hint('Reading…');
  try {
    const r = await identify(shot, box, mode === 'card' && $('lock').value || null, n => $('seen').textContent = n);
    if (!r) {
      if (++tries >= 4 && auto) { watcher.armed = false; tries = 0; hint('Can’t read it. Try more light, or use Find.'); }
      else hint(auto ? 'Still looking. Move a little closer' : 'Couldn’t read that one. Try again closer.');
      return;
    }
    tries = 0; if (watcher) watcher.armed = false;
    if (r.missed) return hint(`${r.missed} isn’t in the set you picked`);
    $('seen').textContent = r.card.name;
    if (mode === 'deck') return await foundLeader(r.card, auto);
    if (auto && last?.card.id === r.card.id) return hint('Same card. Tap + if it’s another copy');
    if (r.sure) await add(r.card);
    else { hint('Which printing?'); showPrints(r.card.name, c => { sheet.close(); add(c); }); }
  } catch (e) { hint(e.message || 'Something went wrong. Try again.'); if (watcher) watcher.armed = false; }
  finally { busy = false; lastTry = Date.now(); }
}
async function foundLeader(card, auto) {
  if (auto && lastLead === card.name) return hint('Same card. Tap Scan now to open it again');
  lastLead = card.name;
  const got = await D.deckFor(card);
  if (!got.list.length) return hint(`${card.name} doesn’t lead a precon`);
  hint(got.led ? 'Found it' : 'Not a face commander');
  const added = async d => {
    hint('Deck added. Scan the next commander');
    const c = await leader(d);
    $('result').innerHTML = `<div class="got">${c ? pic(c, 'small') : '<span></span>'}<div><b>${esc(d.name)}</b><p class="dim">All ${D.deckSize(d)} cards added to Precon decks</p></div><div class="acts"><a class="btn go more" href="#deck-${esc(d.uid)}">See the deck</a><button data-drop="${esc(d.uid)}">Undo</button></div></div>`;
  };
  if (got.led && got.list.length === 1) await offerDeck(got.list[0], added); else await pickDeck(card, got, added);
}
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => { if (!busy) setMode(b.dataset.mode); };
const count = (c, fin, by) => { session.n += by; session.tcg += by * (D.price(c, 'tcg', fin) ?? 0); session.ck += by * (D.price(c, 'ck', fin) ?? 0); $('session').textContent = session.n ? `This session: ${session.n} card${session.n === 1 ? '' : 's'}, TCGplayer ${usd(Math.abs(session.tcg))}, Card Kingdom ${usd(Math.abs(session.ck))}` : ''; };
async function add(c, by = 1) {
  const f = D.fins(c), fin = $('foil').checked ? (f.includes('f') ? 'f' : f.includes('e') ? 'e' : 'n') : f[0] ?? 'n';
  const isNew = !D.total(c.id);
  if (!await update([{ card: c, fin, by }])) return;
  last = { card: c, fin, isNew, n: by }; count(c, fin, by); navigator.vibrate?.(40);
  $('frame').classList.add('ok'); setTimeout(() => $('frame').classList.remove('ok'), 500);
  hint('Added. Next card'); showGot();
}
function showGot() {
  const { card: c, fin, isNew } = last;
  $('result').innerHTML = `<div class="got">${pic(c, 'small', '')}<div><b>${esc(c.name)}</b><p class="dim">${esc(setOf(c.set).name)} #${esc(c.num)}${fin === 'n' ? '' : `, ${D.FIN[fin].toLowerCase()}`}${isNew && last.n === 1 ? ', new' : `, you have ${D.total(c.id)}`}<br>TCG ${usd(D.price(c, 'tcg', fin))}, CK ${usd(D.price(c, 'ck', fin))}<span id="from"></span></p></div><div class="acts"><button class="go more" data-g="more">+ Repeat card</button><button data-g="wrong">Wrong?</button><button data-g="undo">Undo</button></div></div>`;
  sayPrecon(c);
}
// A card from a precon set is filed under Precon decks; say so, and name the deck when only one has it
async function sayPrecon(c) {
  if (!D.isPreconSet(c.set)) return;
  const f = await D.preconsWith([c]).catch(() => []);
  if (last?.card.id === c.id && $('from')) $('from').textContent = f.length === 1 ? ` · from the ${f[0].deck.name} precon` : ' · filed under Precon decks';
}
$('result').onclick = async e => {
  const uid = e.target.closest('[data-drop]')?.dataset.drop;
  if (uid) { try { await D.dropDeck(uid); $('result').innerHTML = ''; lastLead = null; hint('Deck removed'); } catch { toast('Not removed. Try again.'); } return; }
  const g = e.target.closest('[data-g]')?.dataset.g; if (!g || !last) return;
  const { card, fin, n } = last;
  if (g === 'more') { if (await update([{ card, fin, by: 1 }])) { last.n++; count(card, fin, 1); navigator.vibrate?.(40); hint(`${last.n} copies added`); showGot(); } return; }
  if (g === 'wrong') return showPrints(card.name, async c => { sheet.close(); if (await update([{ card, fin, by: -n }])) { count(card, fin, -n); await add(c, n); } });
  if (await update([{ card, fin, by: -1 }])) { count(card, fin, -1); hint('Removed one'); if (--last.n) showGot(); else { last = null; $('result').innerHTML = ''; $('seen').textContent = ''; } }
};
$('start').onclick = start; $('stop').onclick = stop; $('shoot').onclick = () => shoot(false);
$('torch').onclick = e => { const on = e.target.getAttribute('aria-pressed') !== 'true'; stream?.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }).then(() => e.target.setAttribute('aria-pressed', on), () => {}); };
$('photo').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const b = await createImageBitmap(f), h = Math.min(b.height, b.width / RATIO), w = h * RATIO; // largest centred card shape
    await read(crop(b, b.width, b.height, { x: (b.width - w) / 2, y: (b.height - h) / 2, w, h }), false);
  } catch { hint('That photo couldn’t be opened.'); }
};
document.addEventListener('visibilitychange', () => { if (document.hidden && stream) stop(); });

// Android offers a real install; show it on the More page
let installer;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installer = e; if (location.hash === '#more') showMore(); });
addEventListener('appinstalled', () => { installer = null; });

// ---- routes ------------------------------------------------------------
function route() {
  const h = location.hash.slice(1) || 'sets', scan = h === 'scan';
  if (sheet.open) sheet.close();
  if (!scan && stream) stop();
  $('scan').hidden = !scan; view.hidden = scan; view.onclick = null; scrollTo(0, 0);
  for (const a of document.querySelectorAll('nav a')) a.hash === '#' + (/^(set-|deck|up-|scene)/.test(h) ? 'sets' : h) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  const fail = e => { console.error(e); view.innerHTML = '<p class="pad">That didn’t load. Check your connection and try again.</p>'; };
  if (scan) { prepare().catch(() => {}); return; } // load the reader before the camera starts
  Promise.resolve(h.startsWith('set-') ? showSet(h.slice(4)) : h === 'decks' ? showDecks() : h === 'scenes' ? showScenes() : h.startsWith('scene_') ? showScene(h) : h.startsWith('deck-') ? showDeck(h.slice(5)) : h.startsWith('up-') ? showUpgrade(h.slice(3)) : h === 'find' ? showFind() : h === 'more' ? showMore() : showSets()).catch(fail);
}
try {
  await Promise.all([D.loadMeta(), D.openCollection()]);
  $('lock').innerHTML = '<option value="">Any set</option>' + [...D.meta.sets.values()].map(s => `<option value="${esc(s.code)}">${esc(s.name)}</option>`).join('');
  addEventListener('hashchange', route); route();
} catch (e) { console.error(e); view.innerHTML = '<div class="pad stack"><h1>My Binder</h1><p>Your binder couldn’t open. Check your connection, then reload.</p></div>'; }
navigator.serviceWorker?.register('sw.js').catch(() => {});
