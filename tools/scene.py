import json,sys,re,io,tarfile,collections
sys.path.insert(0,'tools'); import build as B
d=json.loads(B.fetch("https://mtgjson.com/api/v5/DeckList.json"))["data"]
print("TYPES",collections.Counter(x["type"] for x in d).most_common())
hit=[x for x in d if 'scene' in (x["type"]+x["name"]).lower()]
print("SCENE DECKS",len(hit)); names={x["fileName"] for x in hit}
for x in hit: print("  ",x["code"],x["fileName"],"|",x["name"],"|",x["type"],x["releaseDate"])
tar=tarfile.open(fileobj=io.BytesIO(B.fetch("https://mtgjson.com/api/v5/AllDeckFiles.tar.gz")))
import pathlib
for m in tar:
    if pathlib.Path(m.name).stem in names:
        k=json.load(tar.extractfile(m))["data"]
        print("BOX",k["name"],{b:[(c["name"],c["setCode"],c["number"],c.get("isFoil"),c["count"],bool(c["identifiers"].get("scryfallId"))) for c in v] for b,v in k.items() if isinstance(v,list) and v and isinstance(v[0],dict)})
bulk=json.loads(B.fetch("https://api.scryfall.com/bulk-data"))["data"]
cards=B.iter_cards(B.fetch(next(b for b in bulk if b["type"]=="default_cards")["jsonl_download_uri"]))
c2=collections.defaultdict(list)
for c in cards:
    for p in c.get("promo_types") or []:
        if 'scene' in p: c2[(c["set"],c["set_name"],p)].append((c["collector_number"],c["name"],c.get("artist"),"".join(f[0] for f in c["finishes"])))
for k,v in c2.items(): print("PROMO",k,len(v),v)
