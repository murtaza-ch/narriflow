# python3 leads.py <name>  Which stories each writer was given, and whether two share a lead.
import json,glob,sys
for f in sorted(glob.glob(f'out/{sys.argv[1]}/*.json')):
    o=json.load(open(f)); b=[c for c in o['calls'] if c['name']=='editor'][0]['json']; a=b['assign']
    leads=[v[0] if v else None for v in a.values()]
    print(f.split('/')[-1][:-5].ljust(18), b['kind'].ljust(12), len(b['stories']), 'DUP' if len(set(leads))<4 else '   ', {k[:4]:[int(x[6:]) for x in v] for k,v in a.items()}, [s['last']-s['first'] for s in b['stories']])
