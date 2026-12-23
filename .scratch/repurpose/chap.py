import json,sys,re
# chap.py <out-name> <slug> [words]: each chapter with the words spoken there
n,slug=sys.argv[1:3]; W=int(sys.argv[3]) if len(sys.argv)>3 else 45
d=json.load(open(f'data/{slug}.json')); o=json.load(open(f'out/{n}/{slug}.json'))
sn=[w for w in o['written'] if w['type']=='show_notes'][0]['content']
def clock(s):
    s=int(s); return f"{s//3600}:{s%3600//60:02}:{s%60:02}"
for c in sn['chapters']:
    t=' '.join(f"<{u['speakerLabel'][-1]}> {u['text']}" for u in d['utterances'] if u['endSec']>c['startSec'] and u['startSec']<c['startSec']+90 and u['startSec']>=c['startSec']-0.5)
    print(f"{clock(c['startSec'])} **{c['title']}**\n     {' '.join(t.split()[:W])}")
