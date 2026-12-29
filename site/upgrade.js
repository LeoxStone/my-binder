// Works out swaps that move a Commander deck toward a bracket. No page code here, so it can be tested on its own.
// Limits are Wizards' Commander Brackets as of December 14, 2026.
export const BRACKETS = {
  2: { name: 'Battlecruiser', gc: 0, fast: 0, combos: false, turns: false, land: false, swaps: 10, about: 'No Game Changers or two-card combos. Games run about 8 turns.' },
  3: { name: 'Clash', gc: 3, fast: 0, combos: false, turns: false, land: false, swaps: 16, about: 'Up to 3 Game Changers, but no fast mana ones, and no two-card combos. About 7 turns.' },
  4: { name: 'High-Power', gc: 6, fast: 3, combos: true, turns: true, land: false, swaps: 26, about: 'Up to 6 Game Changers, at most 3 of them fast mana. About 5 turns.' },
  5: { name: 'Unlimited', gc: 99, fast: 99, combos: true, turns: true, land: true, swaps: 36, about: 'No limits. Think of this as the start of a rebuild, not a finished competitive deck.' },
};
export const ROLE = { ramp: 1, draw: 2, removal: 4, sweeper: 8, protect: 16, tutor: 32, counter: 64, landDenial: 128, extraTurn: 256, win: 512 };
const LAND = 1, BASIC = 2, TAPPED = 8, BANNED = 16;
const WANT = { ramp: 11, draw: 11, removal: 9, sweeper: 3, protect: 4 };
const SAY = { ramp: 'more mana', draw: 'more card draw', removal: 'more removal', sweeper: 'a board wipe', protect: 'protects your board' };

export function load(advice, combos) {
  const cards = new Map(advice.cards.map(([name, ci, kind, cmc, rank, gc, roles, tags, print, tcg, ck, mana]) =>
    [name, { name, ci, kind, cmc, rank, gc, roles, tags, print, tcg, ck, mana }]));
  const pairs = new Map();
  for (const [a, b] of combos.pairs) { (pairs.get(a) ?? pairs.set(a, []).get(a)).push(b); (pairs.get(b) ?? pairs.set(b, []).get(b)).push(a); }
  return { cards, pairs, tags: advice.tags };
}
const nice = t => t.replace(/^(is|typal|synergy)-/, '').replace(/^repeatable-/, '').replace(/p1-p1/g, '+1/+1').replace(/m1-m1/g, '-1/-1').replace(/-/g, ' ');
const LIKE = { 'synergy-instant': ['is-spell'], 'synergy-sorcery': ['is-spell'] };

/** Some printings carry the same card on both sides: "Sol Ring // Sol Ring" is Sol Ring. */
export const canon = n => { const p = n.split(' // '); return p.length > 1 && p[0] === p.at(-1) ? p.slice(0, -1).join(' // ') : n; };

/** What the deck is about: a weight for each tag its cards share more than cards in its colours usually do. */
export function profile(data, deck, leaders, pool) {
  const n = new Float64Array(data.tags.length), base = new Float64Array(data.tags.length), lead = new Set(leaders.flatMap(c => c.tags));
  const spells = deck.filter(c => !(c.kind & LAND));
  for (const c of spells) for (const t of c.tags) n[t]++;
  for (const c of pool) for (const t of c.tags) base[t]++;
  const typal = t => { const i = data.tags.indexOf(data.tags[t].replace(/^is-/, 'typal-')); return i >= 0 && i !== t && lead.has(i); };
  // The commander's own themes also favour the cards that feed them (a dragon commander wants dragons)
  const fed = new Set([...lead].flatMap(t => { const s = data.tags[t], w = LIKE[s] ?? [s.replace(/^(typal|synergy)-/, 'is-')]; return w.map(x => data.tags.indexOf(x)).filter(i => i >= 0 && i !== t); }));
  return Float64Array.from(n, (k, t) => {
    const kin = data.tags[t].startsWith('is-'), sure = !kin || fed.has(t) || typal(t) || k >= 15; // a commander being a Bard doesn't make it a Bard deck
    const has = k + (lead.has(t) && !kin ? 5 : 0) + (fed.has(t) ? 7 : 0);
    if (has < 5) return 0;
    const share = has / (spells.length + 8), usual = (base[t] + 2) / (pool.length + 40);
    return Math.max(0, Math.log(share / usual)) * Math.sqrt(share) * (sure ? 1 : .4);
  });
}

/** deck: [{name, qty}], leaders: names. opts: {bracket, budget (dollars or null), own: Set of names, only (own cards only), keep: Set, skip: Set, done: swaps already made} */
export function plan(data, deck, leaders, opts) {
  deck = deck.map(d => ({ ...d, name: canon(d.name) })); leaders = leaders.map(canon);
  const B = BRACKETS[opts.bracket], own = opts.own ?? new Set(), keep = opts.keep ?? new Set(), skip = opts.skip ?? new Set();
  const inDeck = deck.map(d => data.cards.get(d.name)).filter(Boolean), names = new Set(deck.map(d => d.name)), lead = leaders.map(n => data.cards.get(n)).filter(Boolean);
  const colors = new Set(lead.flatMap(c => [...c.ci])), fits = c => [...c.ci].every(x => colors.has(x));
  const pool = [...data.cards.values()].filter(c => !(c.kind & (LAND | BANNED)) && fits(c));
  const w = profile(data, inDeck, lead, pool), top = [...w].map((x, i) => [x, i]).sort((a, b) => b[0] - a[0]);
  const themes = [...new Set(top.filter(([x]) => x > .25).map(([, i]) => nice(data.tags[i])))].slice(0, 4);
  const syn = c => { const s = c.tags.map(t => w[t]).sort((a, b) => b - a); return Math.min(1.15, (s[0] ?? 0) + (s[1] ?? 0) * .6 + (s[2] ?? 0) * .3 + (s[3] ?? 0) * .15); };
  const fame = c => c.rank ? Math.max(0, 1 - Math.log(c.rank) / Math.log(20000)) : 0;
  const hard = opts.bracket - 2; // faster brackets want cheaper, stronger cards
  const roleCount = {};
  for (const r of Object.keys(WANT)) roleCount[r] = inDeck.filter(c => c.roles & ROLE[r]).length;
  const need = c => { let s = 0; for (const r of Object.keys(WANT)) if (c.roles & ROLE[r]) s += Math.max(-.3, Math.min(.35, (WANT[r] + (hard && r !== 'sweeper' ? 1 : 0) - roleCount[r]) * .07)); return s; };
  // What a good card for each job is worth on its own, whatever the theme
  const job = c => { const v = [c.roles & ROLE.ramp && (c.cmc <= 2 ? .36 : c.cmc <= 4 ? .26 : .12), c.roles & ROLE.removal && (c.cmc <= 3 ? .34 : .2), c.roles & ROLE.sweeper && .24,
    c.roles & ROLE.draw && (c.cmc <= 4 ? .2 : .12), c.roles & ROLE.protect && .14, c.roles & ROLE.counter && .22, c.roles & ROLE.tutor && .1 + .08 * hard].map(x => x || 0).sort((a, b) => b - a); return v[0] + v[1] * .4; };
  const worth = c => 1.35 * fame(c) + .86 * syn(c) + job(c) - Math.max(0, c.cmc - 3 - (c.roles & ROLE.sweeper ? 2 : 0)) * (.05 + .025 * hard);

  const count = { gc: inDeck.filter(c => c.gc).length, fast: inDeck.filter(c => c.gc === 2).length };
  const combosIn = set => { const out = []; for (const n of set) for (const m of data.pairs.get(n) ?? []) if (n < m && set.has(m)) out.push([n, m]); return out; };
  const now = { gc: inDeck.filter(c => c.gc).map(c => c.name), combos: combosIn(names), land: inDeck.filter(c => c.roles & ROLE.landDenial).map(c => c.name) };
  now.bracket = now.land.length || count.gc > 6 || count.fast > 3 ? 5 : count.fast || count.gc > 3 || now.combos.length ? 4 : count.gc ? 3 : 2;

  const leadSet = new Set(leaders), swaps = [], outNames = new Set(), limit = Math.max(0, B.swaps - (opts.done ?? 0));
  let left = opts.budget ?? Infinity, spent = 0, spentCk = 0;
  const cost = c => own.has(c.name) ? 0 : c.tcg;
  const allowed = c => {
    if (names.has(c.name) || outNames.has(c.name) || skip.has(c.name) || c.kind & BANNED || !fits(c)) return false;
    if (opts.only && !own.has(c.name)) return false;
    const p = cost(c); if (p == null || p > left) return false;
    if (c.gc && (count.gc >= B.gc || (c.gc === 2 && count.fast >= B.fast))) return false;
    if (!B.land && c.roles & ROLE.landDenial || !B.turns && c.roles & ROLE.extraTurn) return false;
    return B.combos || !(data.pairs.get(c.name) ?? []).some(n => names.has(n));
  };
  const why = c => {
    const out = [];
    if (c.gc) out.push('Game Changer');
    if (B.combos) { const m = (data.pairs.get(c.name) ?? []).find(n => names.has(n)); if (m) out.push(`combos with ${m}`); }
    for (const r of Object.keys(WANT)) if (c.roles & ROLE[r] && out.length < 2) out.push(SAY[r]);
    if (c.roles & ROLE.tutor && out.length < 2) out.push('finds the card you need');
    if (c.roles & ROLE.counter && out.length < 2) out.push('counters a spell');
    const t = c.tags.filter(t => w[t] > .25).sort((a, b) => w[b] - w[a])[0];
    if (t !== undefined && out.length < 3) out.push(`fits your ${nice(data.tags[t])} theme`);
    if (!out.length) out.push('a stronger card in these colors');
    return out.join(', ');
  };
  const price = c => { // spreads a limited budget over the plan
    const p = cost(c) ?? 0; return isFinite(left) && left > 0 ? .9 * p / left * Math.sqrt(Math.max(1, limit - swaps.length)) / 3.2 : Math.min(.25, p / 400);
  };
  const addScore = c => worth(c) + need(c) + (own.has(c.name) ? .22 : 0) + (c.gc ? .3 + .08 * hard : 0) + (hard > 1 && c.roles & ROLE.tutor ? .12 : 0)
    + (hard > 1 && (data.pairs.get(c.name) ?? []).some(n => names.has(n)) ? .15 : 0) - price(c);
  const take = (out, add, reason) => {
    names.delete(out.name); names.add(add.name); outNames.add(out.name);
    for (const [c, d] of [[out, -1], [add, 1]]) { if (c.gc) count.gc += d; if (c.gc === 2) count.fast += d; for (const r of Object.keys(WANT)) if (c.roles & ROLE[r]) roleCount[r] += d; }
    const p = cost(add) ?? 0; left -= p; spent += p; spentCk += own.has(add.name) ? 0 : add.ck ?? 0;
    swaps.push({ out: out.name, outWhy: reason, add: add.name, addWhy: why(add), tcg: add.tcg, ck: add.ck, print: add.print, own: own.has(add.name), gc: add.gc, land: !!(add.kind & LAND) });
  };
  const cuttable = () => inDeck.filter(c => names.has(c.name) && !leadSet.has(c.name) && !keep.has(c.name) && !(c.kind & LAND) && !swaps.some(s => s.add === c.name));
  const cutWhy = c => syn(c) < .3 && c.cmc >= 6 ? `costs ${c.cmc} and doesn’t fit the theme` : syn(c) < .3 && !job(c) ? 'doesn’t fit the theme' : c.cmc >= 6 ? `slow at ${c.cmc} mana` : fame(c) < .25 ? 'there are stronger cards for this job' : 'the weakest card left';
  const bestAdd = cond => { let b = null, s = -1e9; for (const c of pool) if ((!cond || cond(c)) && allowed(c)) { const x = addScore(c); if (x > s) { s = x; b = c; } } return b && { c: b, s }; };

  // 1. Anything the bracket doesn't allow has to go first
  for (;;) {
    if (swaps.length >= limit) break;
    const live = inDeck.filter(c => names.has(c.name) && !leadSet.has(c.name)), pair = !B.combos && combosIn(names)[0];
    const over = live.filter(c => c.gc === 2 && count.fast > B.fast)[0] ?? (count.gc > B.gc ? live.filter(c => c.gc).sort((a, b) => worth(a) - worth(b))[0] : null)
      ?? (!B.land ? live.find(c => c.roles & ROLE.landDenial) : null);
    const c = over ?? (pair ? live.filter(c => pair.includes(c.name)).sort((a, b) => worth(a) - worth(b))[0] : null);
    if (!c) break;
    const add = bestAdd(x => !x.gc); if (!add) break;
    take(c, add.c, over ? c.gc ? 'a Game Changer over the limit for this bracket' : 'land destruction isn’t allowed here' : `two-card combo with ${pair.find(n => n !== c.name)}`);
  }
  // 2. Lands that slow the deck down
  const many = colors.size >= 2, landMax = Math.min(opts.bracket + 1, 6);
  if (many) {
    const lands = [...data.cards.values()].filter(c => c.kind & LAND && !(c.kind & (BASIC | BANNED | TAPPED)) && fits(c) && [...c.mana].filter(m => colors.has(m)).length >= 2);
    const slow = inDeck.filter(c => names.has(c.name) && c.kind & LAND && !(c.kind & BASIC) && c.kind & TAPPED && !keep.has(c.name)).sort((a, b) => fame(a) - fame(b));
    for (const o of slow.slice(0, landMax)) {
      if (swaps.length >= limit) break;
      const c = lands.filter(allowed).map(c => ({ c, s: fame(c) + (own.has(c.name) ? .2 : 0) - price(c) * 1.5 })).sort((a, b) => b.s - a.s)[0];
      if (!c || c.s < fame(o) + .06) break;
      take(o, c.c, 'enters tapped'); swaps.at(-1).addWhy = 'fixes your mana without slowing you down';
    }
  }
  // 3. Best addition for the weakest card, until it stops being worth it
  while (swaps.length < limit) {
    const add = bestAdd(); if (!add) break;
    const cut = cuttable().map(c => ({ c, s: worth(c) + need(c) * .8 })).sort((a, b) => a.s - b.s)[0];
    if (!cut || add.s - cut.s < .12) break;
    take(cut.c, add.c, cutWhy(cut.c));
  }
  const rank = s => (s.gc ? 0 : 1);
  return { now, themes, swaps: swaps.sort((a, b) => rank(a) - rank(b)), spent, spentCk, after: { ...count, combos: combosIn(names).length } };
}
