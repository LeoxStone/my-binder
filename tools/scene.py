import json,sys,re,collections,io,tarfile
sys.path.insert(0,'tools'); import build as B
bulk=json.loads(B.fetch("https://api.scryfall.com/bulk-data"))["data"]
get=lambda t:B.iter_cards(B.fetch(next(b for b in bulk if b["type"]==t)["jsonl_download_uri"]))
ill=collections.defaultdict(dict); byid={}
for c in get("default_cards"):
    byid[c["id"]]=c
    for f in [c]+(c.get("card_faces") or []):
        if f.get("illustration_id"): ill[f["illustration_id"]][c["id"]]=c
sl=json.loads(B.fetch("https://mtgjson.com/api/v5/SetList.json"))["data"]
want={}
for s in sl:
    for p in s.get("sealedProduct") or []:
        if 'scene box' in p["name"].lower():
            for d in (p.get("contents") or {}).get("deck") or []: want[(d["name"],d["set"])]=(p["name"],s["code"])
print("want",len(want))
boxed=set()
for m in (tar:=tarfile.open(fileobj=io.BytesIO(B.fetch("https://mtgjson.com/api/v5/AllDeckFiles.tar.gz")))):
    if not m.name.endswith('.json'): continue
    k=json.load(tar.extractfile(m))["data"]
    for (n,st),v in want.items():
        if k["name"]==n and k["type"]=="Box Set":
            cs=[c for b in ("commander","mainBoard","sideBoard") for c in k.get(b) or []]
            print("BOX",v,"| deck",k["code"],st,k["releaseDate"],[(c["name"],c["setCode"],c["number"],c.get("isFoil"),c["count"],byid.get(c["identifiers"].get("scryfallId"),{}).get("collector_number")) for c in cs])
            boxed|={c["identifiers"].get("scryfallId") for c in cs}
tags=list(get("art_tags"))
S={'ltr','ltc','acr','fin','fic','spm','spe','tla','tle','tmt','tmc','msh','msc','hob','hoc','trk','trc','fra','sos','mar'}
for t in sorted((t for t in tags if t["slug"].startswith("panorama")),key=lambda t:t["slug"]):
    cs={c["id"]:c for g in t.get("taggings") or [] for c in ill.get(g.get("illustration_id"),{}).values() if c["set"] in S}
    if len(cs)>=4:
        print("TAG",t["slug"],"BOX" if set(cs)&boxed else "", [(c["set"],c["collector_number"],c["name"]) for c in sorted(cs.values(),key=lambda c:(c["set"],int(re.sub(r"\D","",c["collector_number"]) or 0)))])
