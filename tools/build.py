"""Builds the card data the app reads: one small file per set, plus a name index.

Sources: Scryfall bulk data (cards, TCGplayer prices), Card Kingdom's public
price list, and MTGJSON as the backup source for Card Kingdom prices.
Standard library only. Runs daily from .github/workflows/update.yml.
"""
import csv, gzip, io, json, os, re, sys, tarfile, time, urllib.request
from collections import defaultdict
from pathlib import Path

import advice
import scenes

UA = {"User-Agent": "MyBinder/1.0 (personal collection app)", "Accept": "application/json;q=0.9,*/*;q=0.8"}
SKIP_TYPES = {"token", "memorabilia", "minigame"}
SKIP_LAYOUTS = {"art_series", "token", "double_faced_token", "emblem"}
UUID = re.compile(r"^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$")


def fetch(url, tries=3):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r:
                data = r.read()
            return gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data
        except Exception as e:
            print(f"{url}: {e}", file=sys.stderr)
            if n == tries - 1 or getattr(e, "code", 0) in (401, 403, 404):
                raise
            time.sleep(10 * (n + 1))


def num(x):
    try:
        v = round(float(x), 2)
        return v if v > 0 else None
    except (TypeError, ValueError):
        return None


def iter_cards(raw):
    """Scryfall puts one card on each line; read them one at a time to save memory."""
    count = 0
    for line in io.BytesIO(raw):
        line = line.strip().rstrip(b",")
        if line.startswith(b"{") and line.endswith(b"}"):
            count += 1
            yield json.loads(line)
    if not count:
        yield from json.loads(raw)


def parse_ck(doc):
    """{scryfall_id: {"n"|"f": (price, url)}}; plain printings win over The List reprints."""
    base = (doc.get("meta") or {}).get("base_url") or "https://www.cardkingdom.com/"
    out, rank = defaultdict(dict), {}
    for r in doc.get("data") or []:
        sid = str(r.get("scryfall_id") or "").lower()
        price = num((r.get("condition_values") or {}).get("nm_price")) or num(r.get("price_retail"))
        if not UUID.match(sid) or price is None:
            continue
        fin = "f" if str(r.get("is_foil")).lower() in ("true", "1") else "n"
        reprint = bool(re.search(r"the list|mystery booster", str(r.get("edition")), re.I))
        key = (sid, fin)
        if key in rank and rank[key] <= (reprint, price):
            continue
        rank[key] = (reprint, price)
        out[sid][fin] = (price, base.rstrip("/") + "/" + str(r.get("url") or "").lstrip("/"))
    return dict(out)


def parse_mtgjson(prices, id_rows):
    ids = {r["uuid"]: r.get("scryfallId") for r in id_rows}
    out = {}
    for uuid, formats in (prices.get("data") or {}).items():
        retail = ((formats.get("paper") or {}).get("cardkingdom") or {}).get("retail") or {}
        sid, entry = ids.get(uuid), {}
        for name, fin in (("normal", "n"), ("foil", "f")):
            points = retail.get(name) or {}
            price = num(points[max(points)]) if points else None
            if price:
                entry[fin] = (price, "")
        if sid and entry:
            out[sid] = entry
    return out


def card_kingdom():
    try:
        ck = parse_ck(json.loads(fetch("https://api.cardkingdom.com/api/v2/pricelist")))
        if len(ck) > 10000:
            return ck, "Card Kingdom"
        print(f"Card Kingdom list looks short ({len(ck)})", file=sys.stderr)
    except Exception as e:
        print(f"Card Kingdom list unavailable: {e}", file=sys.stderr)
    try:
        prices = json.loads(fetch("https://mtgjson.com/api/v5/AllPricesToday.json.gz"))
        tar = tarfile.open(fileobj=io.BytesIO(fetch("https://mtgjson.com/api/v5/AllPrintingsCSVFiles.tar.gz")))
        member = next(m for m in tar if m.name.endswith("cardIdentifiers.csv"))
        rows = csv.DictReader(io.TextIOWrapper(tar.extractfile(member), "utf-8"))
        ck = parse_mtgjson(prices, rows)
        if ck:
            return ck, "Card Kingdom via MTGJSON"
    except Exception as e:
        print(f"MTGJSON unavailable: {e}", file=sys.stderr)
    return {}, None


FANCY = {"showcase", "extendedart", "inverted", "shatteredglass"}


def is_fancy(c):
    """A special treatment: alternate frame, borderless, promo and so on."""
    return bool(c.get("promo") or c.get("variation") or c.get("border_color") == "borderless"
                or "boosterfun" in (c.get("promo_types") or []) or FANCY & set(c.get("frame_effects") or []))


def number(n):
    return int(n) if n.isascii() and n.isdigit() else None


def main_numbers(rows, size):
    """Collector numbers in the main set. rows: [(number text, name, fancy)].

    Newer sets have no printed size. There the extras are numbered after the main
    set, so it ends at the first special version of a card that also has a plain one.
    """
    if size:
        return {n for n, _, _ in rows if number(n) is not None and number(n) <= size}
    plain = {name for _, name, fancy in rows if not fancy}
    twins = {n for n, name, fancy in rows if fancy and name in plain}
    end = min((number(n) for n in twins if number(n) is not None), default=None)
    if end is not None:
        main = {n for n, _, _ in rows if number(n) is not None and number(n) < end}
        if len({name for n, name, _ in rows if n in main}) * 2 >= len({name for _, name, _ in rows}):
            return main
    return {n for n, _, _ in rows if n not in twins}


def image(card):
    uris = card.get("image_uris") or (card.get("card_faces") or [{}])[0].get("image_uris") or {}
    url = (uris.get("small") or "").split("?")[0]
    i = card["id"]
    # 1 = the usual address, which the app works out from the id; 0 = no picture.
    return 1 if url == f"https://cards.scryfall.io/small/front/{i[0]}/{i[1]}/{i}.jpg" else url or 0


_archive = []


def archive():
    if not _archive:
        _archive.append(fetch("https://mtgjson.com/api/v5/AllDeckFiles.tar.gz"))
    return _archive[0]


def all_decks(data):
    with tarfile.open(fileobj=io.BytesIO(data)) as tar:
        for m in tar:
            if m.name.endswith(".json"):
                yield json.load(tar.extractfile(m)).get("data") or {}


def precons(archive):
    """Yields (file name, deck) for each printed Commander precon in MTGJSON's deck archive."""
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        for m in tar:
            if not m.name.endswith(".json"):
                continue
            deck = json.load(tar.extractfile(m)).get("data") or {}
            kind = str(deck.get("type")).lower()
            if "commander" in kind and "mtgo" not in kind and "arena" not in kind:
                yield Path(m.name).stem, deck


def build_decks(decks, known):
    """known: {scryfall id: (set, number, name)}. One compact row per deck, newest first:
    [key, name, set, date, [commanders], [other legends], "set:number:finish:count ...", cards not found]"""
    out = []
    for key, d in decks:
        leaders = d.get("commander") or d.get("displayCommander") or []
        lead = {(c.get("identifiers") or {}).get("scryfallId") for c in leaders}
        rows, legends, lost, seen = {}, [], 0, set()
        for c in leaders + (d.get("mainBoard") or []):
            sid, count = (c.get("identifiers") or {}).get("scryfallId"), int(c.get("count") or 1)
            if c.get("side") not in (None, "a"):
                continue  # the back of a card already counted
            if c in leaders:
                seen.add(sid)
            elif sid in seen:
                continue  # commander repeated in the main list
            if sid not in known:
                lost += count
                continue
            code, number_, name = known[sid]
            fin = "e" if c.get("isEtched") or c.get("finishes") == ["etched"] else "f" if c.get("isFoil") else "n"
            k = f"{code}:{number_}:{fin}"
            rows[k] = rows.get(k, 0) + count
            if sid not in lead and "Legendary" in (c.get("supertypes") or []) and "Creature" in str(c.get("type")):
                legends.append(name)
        names = list(dict.fromkeys(known[s][2] for s in (((c.get("identifiers") or {}).get("scryfallId")) for c in leaders) if s in known))
        if names and rows:
            out.append([key, d.get("name") or key, str(d.get("code") or "").lower(), d.get("releaseDate") or "", names,
                        sorted(set(legends)), " ".join(f"{k}:{n}" for k, n in rows.items()), lost])
    out.sort(key=lambda r: (r[3], r[1]), reverse=True)
    return out


def write_decks(out, known, live):
    """A bad day at the source keeps yesterday's decks instead of losing them."""
    try:
        decks = build_decks(precons(archive()), known)
        if len(decks) < 50:
            raise ValueError(f"only {len(decks)} decks")
    except Exception as e:
        print(f"Decklists unavailable: {e}", file=sys.stderr)
        try:
            decks = json.loads(fetch(live.rstrip("/") + "/data/decks.json", 1))
        except Exception:
            decks = []
    write(Path(out) / "decks.json", decks)
    size = lambda d: sum(int(r.rsplit(":", 1)[1]) for r in d[6].split())
    whole = [d for d in decks if size(d) == 100]
    print(f"{len(decks)} Commander precons, {len(whole)} with exactly 100 cards")
    for d in [d for d in decks if size(d) != 100 or d[7]][:25]:
        print(f"  check {d[0]}: {size(d)} cards, {d[7]} not found")
    for d in decks[:6]:
        print(f"  {d[3]} {d[1]}: {', '.join(d[4])}")


def note(facts, c, tcg, ck):
    """Remembers what a card is and its cheapest printing at each shop."""
    if c.get("layout") == "reversible_card":
        return  # the same card printed on both sides; its normal printings cover it
    f = facts.get(c["name"])
    if not f:
        faces = c.get("card_faces") or [{}]
        text = c.get("oracle_text") or faces[0].get("oracle_text") or ""
        f = facts[c["name"]] = {
            "name": c["name"], "oracle": c.get("oracle_id") or faces[0].get("oracle_id"), "ci": "".join(c.get("color_identity") or []),
            "type": c.get("type_line") or faces[0].get("type_line") or "", "cmc": int(c.get("cmc") or 0), "rank": c.get("edhrec_rank"),
            "gc": bool(c.get("game_changer")), "legal": (c.get("legalities") or {}).get("commander") == "legal",
            "mana": "".join(m for m in c.get("produced_mana") or [] if m in "WUBRG"),
            "tapped": bool(re.search(r"enters (the battlefield )?tapped(?! unless)", text)) and not re.search(r"if you don.t|you may pay", text, re.I), "print": None, "tcg": None, "ck": None}
    if f["print"] is None or (tcg and (f["tcg"] is None or tcg < f["tcg"])):
        f["print"], f["tcg"] = f'{c["set"]}:{c["collector_number"]}', tcg or f["tcg"]
    if ck and (f["ck"] is None or ck < f["ck"]):
        f["ck"] = ck


def write_scenes(out, known, art, bulk, live):
    try:
        entry = next(b for b in bulk if b["type"] == "art_tags")
        tags = iter_cards(fetch(entry.get("jsonl_download_uri") or entry["download_uri"]))
        found = scenes.scenes(json.loads(fetch("https://mtgjson.com/api/v5/SetList.json"))["data"], all_decks(archive()), list(tags), known, art)
        if len(found) < 30:
            raise ValueError(f"only {len(found)} scenes")
    except Exception as e:
        print(f"Scenes unavailable: {e!r}", file=sys.stderr)
        try:
            found = json.loads(fetch(live.rstrip("/") + "/data/scenes.json", 1))
        except Exception:
            found = []
    write(Path(out) / "scenes.json", found)
    print(f"{len(found)} scenes, {sum(s[4] for s in found)} of them boxes, {sum(len(s[6]) for s in found)} cards")
    for s in found:
        print(f"  scene {s[2]} {'box' if s[4] else 'booster'} {s[1]}: {len(s[6])}")


def write_advice(out, facts, bulk, live):
    """The upgrade planner's data. If a source fails, yesterday's file stays."""
    def old(name):
        return json.loads(fetch(f"{live.rstrip('/')}/data/{name}", 1))
    out = Path(out)
    try:
        decks = json.loads((out / "decks.json").read_text("utf-8"))
        at = {}
        for p in (out / "sets").glob("s_*.json"):
            for r in json.loads(p.read_text("utf-8")):
                at[f"{p.stem[2:]}:{r[1]}"] = r[2]
        keep = {at.get(x.rsplit(":", 2)[0]) for d in decks for x in d[6].split()}
        entry = next(b for b in bulk if b["type"] == "oracle_tags")
        data = advice.advice(facts, list(iter_cards(fetch(entry.get("jsonl_download_uri") or entry["download_uri"]))), keep)
        write(out / "advice.json", data)
        print(f"{len(data['cards'])} cards for the planner, {sum(1 for c in data['cards'] if c[5])} Game Changers, {sum(1 for c in data['cards'] if c[5] == 2)} fast mana")
    except Exception as e:
        print(f"Planner data unavailable: {e!r}", file=sys.stderr)
        try:
            data = old("advice.json"); write(out / "advice.json", data)
        except Exception:
            return
    # The combo list is large and changes slowly: fetch it weekly
    combos = None
    try:
        combos = old("combos.json")
    except Exception:
        pass
    if not combos or time.time() - combos["at"] > 6.5 * 86400:
        try:
            found = advice.pairs(fetch("https://json.commanderspellbook.com/variants.json.gz"), {c[0] for c in data["cards"]})
            if len(found) < 100:
                raise ValueError(f"only {len(found)} combos")
            combos = {"at": int(time.time()), "pairs": found}
        except Exception as e:
            print(f"Combos unavailable: {e!r}", file=sys.stderr)
    write(out / "combos.json", combos or {"at": 0, "pairs": []})
    print(f"{len((combos or {}).get('pairs', []))} two-card combos")


def build(cards, sets, ck, source, out, now):
    out = Path(out)
    (out / "sets").mkdir(parents=True, exist_ok=True)
    info = {s["code"]: s for s in sets if not s.get("digital") and s.get("set_type") not in SKIP_TYPES}
    by_set, index, known = defaultdict(list), defaultdict(list), {}
    facts, art = {}, defaultdict(set)
    for c in cards:
        s = info.get(c["set"])
        if not s or c.get("digital") or c.get("oversized") or c.get("layout") in SKIP_LAYOUTS:
            continue
        p, k = c.get("prices") or {}, ck.get(c["id"], {})
        fins = c.get("finishes") or ["nonfoil"]
        bits = ("nonfoil" in fins) + 2 * ("foil" in fins) + 4 * ("etched" in fins)
        kn, kf = k.get("n", (None, "")), k.get("f", (None, ""))
        # Column order is shared with site/data.js
        by_set[c["set"]].append([
            c["id"], c["collector_number"], c["name"], c["rarity"][0],
            num(p.get("usd")), num(p.get("usd_foil")), num(p.get("usd_etched")),
            kn[0], kf[0], kn[1], kf[1], c.get("tcgplayer_id") or c.get("tcgplayer_etched_id") or 0,
            int(is_fancy(c)), bits, image(c)])
        note(facts, c, num(p.get("usd")) or num(p.get("usd_foil")), kn[0] or kf[0])
        for f in [c, *(c.get("card_faces") or [])]:
            if f.get("illustration_id"):
                art[f["illustration_id"]].add(c["id"])
        known[c["id"]] = (c["set"], c["collector_number"], c["name"])
        index[c["name"]].append(f'{c["set"]}:{c["collector_number"]}')
    order = lambda r: (int(re.sub(r"[^0-9]", "", r[1]) or 0), r[1])
    listing = []
    for code, rows in by_set.items():
        rows.sort(key=order)
        s = info[code]
        main = main_numbers([(r[1], r[2], r[12]) for r in rows], s.get("printed_size"))
        for r in rows:
            r[12] = int(not main or r[1] in main)
        listing.append([code, s["name"], s.get("released_at") or "", s["set_type"],
                        sum(r[12] for r in rows), len(rows), s.get("icon_svg_uri") or ""])
        # "con" and friends cannot be file names on Windows, hence the prefix
        write(out / "sets" / f"s_{code}.json", rows)
    listing.sort(key=lambda s: s[2], reverse=True)
    write(out / "names.json", [[n, " ".join(v)] for n, v in sorted(index.items())])
    write(out / "sets.json", {"at": now, "ck": source, "sets": listing})
    return len(listing), known, facts, art


def write(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), "utf-8")


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "site/data"
    ck, source = card_kingdom()
    live = os.environ.get("LIVE_URL")
    if not ck and live:
        try:
            fetch(live.rstrip("/") + "/data/sets.json", 1)
        except Exception:
            print("No Card Kingdom prices today; publishing without them.")
        else:
            sys.exit("No Card Kingdom prices today; keeping the site that is already up.")
    sets = json.loads(fetch("https://api.scryfall.com/sets"))["data"]
    bulk = json.loads(fetch("https://api.scryfall.com/bulk-data"))["data"]
    entry = next(b for b in bulk if b["type"] == "default_cards")
    raw = fetch(entry.get("jsonl_download_uri") or entry["download_uri"])
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    n_sets, known, facts, art = build(iter_cards(raw), sets, ck, source, out, now)
    n_cards = len(known)
    write_decks(out, known, live or "")
    write_advice(out, facts, bulk, live or "")
    write_scenes(out, known, art, bulk, live or "")
    listing = json.loads((Path(out) / "sets.json").read_text("utf-8"))["sets"]
    for s in [s for s in listing if s[3] in ("core", "expansion", "masters")][:40]:
        print(f"  {s[0]} {s[1]}: main {s[4]} of {s[5]}")
    print(f"{n_sets} sets, {n_cards} cards, {len(ck)} Card Kingdom prices from {source}")
    if n_cards < 50000:
        sys.exit("Far fewer cards than expected; not publishing.")


if __name__ == "__main__":
    main()
