"""Data for the deck upgrade planner: what each Commander card does, and two-card combos.

Sources: Scryfall (cards, prices, Game Changers, community tags) and Commander Spellbook (combos).
"""
import json, re
from collections import Counter

# The Game Changers that count as Permanent Fast Mana (Wizards, December 14, 2026).
# Scryfall marks Game Changers but not which group they are in.
FAST = {"Ancient Tomb", "Chrome Mox", "Gaea's Cradle", "Gemstone Caverns", "Grim Monolith", "Lion's Eye Diamond",
        "Mana Vault", "Mishra's Workshop", "Mox Amber", "Mox Diamond", "Mox Opal", "Serra's Sanctum"}
# Bit order is shared with site/upgrade.js
ROLES = [["ramp"], ["draw", "impulsive-draw", "repeatable-impulsive-draw", "long-term-impulsive-draw"], ["spot-removal", "multi-removal"], ["sweeper"],
         ["protects-creature", "protects-all", "protects-permanent"], ["tutor"], ["counterspell"], ["mass-land-denial"], ["extra-turn"], ["alternate-win-condition"]]
THEMES = set("""landfall lifegain repeatable-lifegain drain-life death-trigger sacrifice-outlet-creature free-sacrifice-outlet sacrifice-outlet-artifact
repeatable-creature-tokens multiple-bodies creates-bigger-body donate-token anthem power-boost-to-all p1-p1-counters-matter counters-matter gives-p1-p1-counters
gives-p1-p1-counters-to-all repeatable-p1-p1-counters counter-doubler reanimate-creature repeatable-reanimate regrowth-creature mill-self graveyard-fuel
castable-from-graveyard cards-in-graveyard-matter discard-outlet discard force-discard attack-trigger attacking-matters extra-combat gives-haste creaturefall
copy-creature copy-spell cast-trigger-you burn-player pinger group-slug group-hug selective-group-hug flicker blink bounce-self theft-creature theft-cast
castable-from-exile power-matters scales-with-power creature-count-matters repeatable-treasures repeatable-artifact-tokens draw-matters second-draw-matters
mana-value-matters low-mana-value-matters free-cast-another untapper-creature mana-dork gives-unblockable saboteur gives-saboteur curiosity token-doubler
m1-m1-counters-matter gives-m1-m1-counters energy mill-opponent proliferate land-count-matters extra-land hate-attacker goad crew life-for-cards life-payment
trigger-doubler enters-in-company power-matters-self tap-fuel-creature opponent-loses-life gives-evasion voltron""".split())
DULL = re.compile(r"synergy-(white|blue|black|red|green|basic|forest|plains|island|swamp|mountain|color-share|multicolor|commander|colorless|activated-ability)$"
                  r"|typal-(choose|share|coupling|non-human)$")


def tag_index(tags):
    """{oracle id: tag slugs}, where a tag also counts for everything above it."""
    up = {t["id"]: t for t in tags}
    memo = {}

    def line(i, seen=()):
        if i not in memo:
            t = up.get(i)
            memo[i] = {t["slug"]} | {s for p in t.get("parent_ids") or [] if p not in seen for s in line(p, (*seen, i))} if t else set()
        return memo[i]
    out = {}
    for t in tags:
        for g in t.get("taggings") or []:
            if g.get("oracle_id"):
                out.setdefault(g["oracle_id"], set()).update(line(t["id"]))
    return out


def advice(cards, tags, keep, top=7000):
    """cards: {name: {...}} from build(). keep: names in precons, wanted however rarely they're played."""
    by_card = tag_index(tags)
    pool = [c for n, c in cards.items() if n in keep or (c["legal"] and (c["rank"] or 1e9) <= top)]
    feats = {}
    for c in pool:
        t = by_card.get(c["oracle"], set())
        f = {x for x in t if x in THEMES or (x.startswith(("synergy-", "typal-")) and not DULL.match(x))}
        front = c["type"].split(" // ")[0]
        kind, _, sub = front.partition(" — ")
        f |= {"is-" + s.lower() for s in sub.split() if "Land" not in kind}
        f |= {"is-" + k.lower() for k in ("Artifact", "Enchantment", "Planeswalker") if k in kind}
        if "Instant" in kind or "Sorcery" in kind:
            f.add("is-spell")
        feats[c["name"]] = f
    common = Counter(x for f in feats.values() for x in f)
    names = [x for x, n in common.most_common() if n >= 6]
    at = {x: i for i, x in enumerate(names)}
    rows = []
    for c in pool:
        t = by_card.get(c["oracle"], set())
        land = "Land" in c["type"].split(" // ")[0]
        roles = sum(1 << i for i, r in enumerate(ROLES) if t & set(r) and not (land and i < 1))
        if roles & 32 and not (t & {"tutor-to-hand", "tutor-to-top", "tutor-to-battlefield"}
                               and not any(x.startswith("tutor-land") for x in t)):
            roles &= ~32  # finding a land is ramp, not tutoring
        spell = "Instant" in c["type"] or "Sorcery" in c["type"]
        if roles & 4 and not (spell or t & {"removal-destroy", "removal-exile"}):
            roles &= ~4  # a creature that pings isn't removal you can plan on
        cmc = min(c["cmc"], 4) if "cheaper-than-mv" in t else c["cmc"]
        kind = (1 if land else 0) + (2 if "Basic" in c["type"] else 0) + (4 if "Creature" in c["type"].split(" // ")[0] else 0) + (8 if c["tapped"] else 0) + (0 if c["legal"] else 16)
        rows.append([c["name"], c["ci"], kind, cmc, c["rank"] or 0, (2 if c["name"] in FAST else 1) if c["gc"] else 0, roles,
                     sorted(at[x] for x in feats[c["name"]] if x in at), c["print"], c["tcg"], c["ck"], c["mana"]])
    rows.sort(key=lambda r: r[4] or 1e9)
    return {"tags": names, "cards": rows}


def pairs(raw, names):
    """Two-card combos that win or go infinite, where both cards are ones the planner knows."""
    text = raw.decode("utf-8")
    dec, i, out = json.JSONDecoder(), text.index('"variants"'), set()
    i = text.index("[", i) + 1
    while True:
        while text[i] in ", \n\r\t":
            i += 1
        if text[i] == "]":
            return sorted(out)
        v, i = dec.raw_decode(text, i)
        uses = v.get("uses") or []
        if len(uses) != 2 or v.get("requires") or v.get("status") not in ("OK", "E"):
            continue
        made = " ".join((p.get("feature") or {}).get("name") or "" for p in v.get("produces") or [])
        a, b = sorted(u["card"]["name"] for u in uses)
        if a != b and a in names and b in names and re.search(r"infinite|win the game|lose the game", made, re.I):
            out.add((a, b))
