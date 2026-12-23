import json,sys
n,slug=sys.argv[1:3]
o=json.load(open(f'out/{n}/{slug}.json')); b=[c for c in o['calls'] if c['name']=='editor'][0]['json']
print(b['kind'],[ (p['labels'],p['name'],p['role']) for p in b['people']]); print(b['names'])
for i,s in enumerate(b['stories'],1): print(i,s['first'],s['last'],s['what'][:170],'| CTX',s['context'][:120])
print(b['assign'])
