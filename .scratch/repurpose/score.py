import json,sys,collections
key=json.load(open("out/blind-key.json"))
judges=[j for j in ("astra","sol","opus") if __import__("os").path.exists(f"reviews/blind-{j}.json")]
F=["blog_post","x_thread","linkedin_post","newsletter","show_notes","quote_cards"]
first=collections.Counter(); human=collections.defaultdict(list); post=collections.defaultdict(collections.Counter); h2h=collections.defaultdict(collections.Counter)
per=collections.defaultdict(lambda: collections.defaultdict(list)); err=collections.defaultdict(collections.Counter); errs=[]
for j in judges:
    d=json.load(open(f"reviews/blind-{j}.json"))
    for t in d["taste"]:
        k=key[t["video"]][t["format"]]; f=t["format"]
        r=[k[x] for x in t["rank"]]; first[(f,r[0])]+=1
        for L,v in t["human"].items(): human[(f,k[L])].append(v); per[j][(k[L])].append(v)
        for L,v in t["post"].items(): post[(f,k[L])][v]+=1
        if "luna" in r: h2h[f]["terra" if r.index("terra")<r.index("luna") else "luna"]+=1
    for e in d["errors"]:
        arm=key[e["video"]][e["format"]].get(e["version"],"?"); err[(e["format"],arm)][e["severity"]]+=1; errs.append((j,e["video"],e["format"],arm,e["severity"],e["words"],e["proof"]))
print("judges",judges)
for f in F:
    print(f)
    for a in ("old","luna","terra","new"):
        h=human.get((f,a))
        if h: p=post[(f,a)]; n=sum(p.values()); print(f"   {a:6} first {first[(f,a)]:2}  human {sum(h)/len(h):.2f}  as_is {p['as_is']/n:.0%} light {p['light_edit']/n:.0%} no {p['no']/n:.0%}  errors serious {err[(f,a)]['serious']} minor {err[(f,a)]['minor']}")
    if h2h[f]: print("   terra vs luna:",dict(h2h[f]))
for j in judges: print(j,{a:round(sum(v)/len(v),2) for a,v in per[j].items()})
if len(sys.argv)>1:
    for e in errs:
        if e[3]!="old": print("\n",e[0],e[1],e[2],e[3],e[4].upper(),"\n  W:",e[5][:300],"\n  P:",e[6][:420])
