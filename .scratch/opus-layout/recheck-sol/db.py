from pathlib import Path
import os,subprocess,json
u=next(x.split('=',1)[1].strip().strip('"') for x in Path('packages/db/.env').read_text().splitlines() if x.startswith('DIRECT_URL=')).replace('sslmode=require','sslmode=verify-full')
q='select json_build_object(\'revision\',"editorRevision",\'background\',"studioEdits"->\'background\',\'layout\',"studioEdits"->\'layout\') from "Clip" where id=\'3f4f41fc-7261-4d4b-a469-5161cb3ac532\';'
r=subprocess.run(['psql',u,'-Atc',q],env={**os.environ,'PGSSLROOTCERT':'system'},capture_output=True,text=True)
if r.returncode: print('DB read failed'); raise SystemExit(1)
data=json.loads(r.stdout); b=data['background']; print(json.dumps({'revision':data['revision'],'background':{'scenes':b['scenes'],'imageUrl':None if b.get('imageUrl') is None else '<present>'}}))
