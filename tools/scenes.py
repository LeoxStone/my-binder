"""Scenes: groups of cards whose art joins into one picture.

Scene Boxes come from MTGJSON's list of sealed products, so new ones appear by themselves.
Booster scenes come from Scryfall's community art tags, named here because the tags aren't.
"""
import json, re
from collections import defaultdict

BOOSTER = {
    "panorama-ltr-birthday": "The Birthday Party", "panorama-ltr-khazad-dum": "Bridge of Khazad-dûm", "panorama-ltr-isengard": "Isengard",
    "panorama-ltr-pelennor-fields": "Pelennor Fields", "panorama-ltr-scouring": "Scouring of the Shire", "panorama-ltr-grey-havens": "The Grey Havens",
    "panorama-ltr-mount-doom": "Mount Doom", "panorama-acr-ezio": "Ezio", "panorama-spm-scene": "Spider-Verse",
    "panorama-tla-book1": "Book One", "panorama-tla-book2": "Book Two", "panorama-tla-book3": "Book Three",
    "panorama-tmt-turtletots": "Turtle Tots Pizza Party", "panorama-tmt-mutantmelee": "Mutant Melee", "panorama-tmt-rooftopbattle": "Shredder Rooftop Battle",
    "panorama-battling-hydra": "Cap Versus HYDRA", "panorama-cosmic-cube-battle": "Clash for the Cosmic Cube", "panorama-fantastic-four": "Fantastic Family",
    "panorama-gamma-infused": "Hulks Smash", "panorama-hell-s-kitchen": "Daredevil Street Fight", "panorama-super-hero-meal": "Avengers Balcony BBQ",
    "panorama-hob-five-armies": "The Five Armies Clash!", "panorama-hob-goblin": "Fight with the Great Goblin",
    "panorama-trk-unimatrix-zero": "Unimatrix Zero", "panorama-trk-deep-space-find": "Deep Space Find", "panorama-trk-mirror-mirror": "Mirror, Mirror",
    "panorama-trk-sector-001": "Showdown at Sector 001"}
# Boxes whose card list MTGJSON doesn't have yet, by the name of the product
BOX_TAG = {"Divergent Timelines": "panorama-trc-divergent", "Enterprise-Q": "panorama-trc-enterprise-q"}
WIDE = {4: 2, 5: 3, 6: 3, 9: 3, 18: 6}
TALL = {"panorama-trk-unimatrix-zero"}


def scenes(sets, decks, tags, known, art):
    """sets: MTGJSON SetList. decks: every deck in its archive. known: {id: (set, number, name)}. art: {illustration: ids}.
    Rows: [key, name, set, date, is box, columns, ["set:number|other printing", ...]]"""
    tagged = {t["slug"]: {i for g in t.get("taggings") or [] for i in art.get(g.get("illustration_id"), ())} for t in tags
              if t["slug"] in BOOSTER or t["slug"] in BOX_TAG.values() or t["slug"].startswith("panorama")}
    number = lambda i: int(re.sub(r"\D", "", known[i][1]) or 0)
    lists = defaultdict(list)
    for d in decks:
        lists[d.get("name")].append([(c.get("identifiers") or {}).get("scryfallId") for b in ("commander", "mainBoard") for c in d.get(b) or []])
    out = []

    def slots(ids):
        """One slot a card; a second printing with the same art fills the same slot."""
        by = {}
        same = next((t for t in tagged.values() if set(ids) <= t), set())
        for i in ids:
            by.setdefault(known[i][2], []).append(i)
        for i in sorted(same - set(ids), key=number):
            if known[i][2] in by:
                by[known[i][2]].append(i)
        return ["|".join(":".join(known[i][:2]) for i in v) for v in by.values()]

    for s in sets:
        for p in s.get("sealedProduct") or []:
            if "scene box" not in p["name"].lower() or not (p.get("contents") or {}).get("other"):
                continue  # cases and bundles of boxes list boxes, not an easel
            short = re.split(r"scene box", p["name"], flags=re.I)[1].strip()
            ids = [l for d in (p["contents"].get("deck") or []) for l in lists.get(d["name"], []) if 4 <= len(l) <= 12 and all(i in known for i in l)]
            ids = ids[0] if ids else sorted(tagged.get(BOX_TAG.get(short), ()), key=number)
            if ids:
                key = re.sub(r"[^a-z0-9]+", "_", f"{s['code']}_{short or 'box'}".lower()).strip("_")
                out.append(["scene_" + key, short or "Spider-Man", s["code"].lower(), p.get("releaseDate") or s.get("releaseDate") or "", 1, WIDE.get(len(ids), 3), slots(ids)])
    for slug, name in BOOSTER.items():
        ids = sorted(tagged.get(slug, ()), key=number)
        if ids:
            code = known[ids[0]][0]
            rows = slots(ids)
            out.append(["scene_" + slug.removeprefix("panorama-").replace("-", "_"), name, code, "", 0, 2 if slug in TALL else WIDE.get(len(rows), 3), rows])
    return out
