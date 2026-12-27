"""Builds the card data the app reads: one small file per set, plus a name index.

Sources: Scryfall bulk data (cards, TCGplayer prices), Card Kingdom's public
price list, and MTGJSON as the backup source for Card Kingdom prices.
Standard library only. Runs daily from .github/workflows/update.yml.
"""
import csv, gzip, io, json, os, re, sys, tarfile, time, urllib.request
from collections import defaultdict
from pathlib import Path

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


def is_main(card, size):
    """In the numbered main set, as opposed to alternate-art and promo extras."""
    n = card["collector_number"]
    if not size:
        return not card.get("promo") and not card.get("variation")
    return n.isascii() and n.isdigit() and int(n) <= size


def image(card):
    uris = card.get("image_uris") or (card.get("card_faces") or [{}])[0].get("image_uris") or {}
    url = (uris.get("small") or "").split("?")[0]
    i = card["id"]
    # 1 = the usual address, which the app works out from the id; 0 = no picture.
    return 1 if url == f"https://cards.scryfall.io/small/front/{i[0]}/{i[1]}/{i}.jpg" else url or 0


def build(cards, sets, ck, source, out, now):
    out = Path(out)
    (out / "sets").mkdir(parents=True, exist_ok=True)
    info = {s["code"]: s for s in sets if not s.get("digital") and s.get("set_type") not in SKIP_TYPES}
    by_set, index = defaultdict(list), defaultdict(list)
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
            int(is_main(c, s.get("printed_size"))), bits, image(c)])
        index[c["name"]].append(f'{c["set"]}:{c["collector_number"]}')
    order = lambda r: (int(re.sub(r"[^0-9]", "", r[1]) or 0), r[1])
    listing = []
    for code, rows in by_set.items():
        rows.sort(key=order)
        if not any(r[12] for r in rows):
            for r in rows:
                r[12] = 1
        s = info[code]
        listing.append([code, s["name"], s.get("released_at") or "", s["set_type"],
                        sum(r[12] for r in rows), len(rows), s.get("icon_svg_uri") or ""])
        # "con" and friends cannot be file names on Windows, hence the prefix
        write(out / "sets" / f"s_{code}.json", rows)
    listing.sort(key=lambda s: s[2], reverse=True)
    write(out / "names.json", [[n, " ".join(v)] for n, v in sorted(index.items())])
    write(out / "sets.json", {"at": now, "ck": source, "sets": listing})
    return len(listing), sum(map(len, by_set.values()))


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
    n_sets, n_cards = build(iter_cards(raw), sets, ck, source, out, now)
    print(f"{n_sets} sets, {n_cards} cards, {len(ck)} Card Kingdom prices from {source}")
    if n_cards < 50000:
        sys.exit("Far fewer cards than expected; not publishing.")


if __name__ == "__main__":
    main()
