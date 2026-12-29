import json,sys,re,collections
sys.path.insert(0,'tools'); import build as B
bulk=json.loads(B.fetch("https://api.scryfall.com/bulk-data"))["data"]
get=lambda t:B.iter_cards(B.fetch(next(b for b in bulk if b["type"]==t)["jsonl_download_uri"]))
cards=list(get("default_cards")); ill=collections.defaultdict(list); byid={}
for c in cards:
    byid[c["id"]]=c
    for f in [c]+(c.get("card_faces") or []):
        if f.get("illustration_id"): ill[f["illustration_id"]].append(c)
tags=list(get("art_tags")); up={t["id"]:t for t in tags}
sc=[t for t in tags if re.search(r"scene|panorama|triptych|connected",t["slug"])]
print("ART TAGS",len(sc)); print({k:v for k,v in sc[0].items() if k!='taggings'} if sc else '')
for t in sc[:90]:
    g=t.get("taggings") or []; s=collections.Counter(c["set"] for x in g for c in {c["id"]:c for c in ill.get(x.get("illustration_id"),[])}.values())
    print(" ",t["slug"],len(g),[up[p]["slug"] for p in t.get("parent_ids") or [] if p in up],dict(s.most_common(6)))
sl=json.loads(B.fetch("https://mtgjson.com/api/v5/SetList.json"))["data"]
n=0
for s in sl:
    for p in s.get("sealedProduct") or []:
        if 'scene' in p["name"].lower():
            n+=1; print("SEALED",s["code"],p["name"],p.get("category"),p.get("subtype"),json.dumps(p.get("contents"))[:700])
print("sealed",n)
