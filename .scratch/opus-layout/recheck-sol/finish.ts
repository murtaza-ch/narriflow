import {s,evaluate,cdp,shot,sleep} from './ui';import {saved,esc} from './check';
await saved();await esc();
const raw=await fetch('http://127.0.0.1:9333/events').then(r=>r.json());
const es=Array.isArray(raw)?raw:raw.events||[];
const sums=es.filter((e:any)=>/exceptionThrown|consoleAPICalled|entryAdded/.test(e.method)).map((e:any)=>({method:e.method,type:e.params?.type,level:e.params?.entry?.level,text:String(e.params?.entry?.text||e.params?.exceptionDetails?.text||e.params?.args?.filter((a:any)=>a.type==='string').map((a:any)=>a.value).join(' ')||'').replace(/https?:\/\/[^\s'"<>]+/g,'<URL omitted>').slice(0,450)}));
await Bun.write(import.meta.dir+'/../evidence/recheck-background-buttons-sol/final-console.json',JSON.stringify(sums,null,2));console.log({events:sums.length,errors:sums.filter((e:any)=>e.method==='Runtime.exceptionThrown'||e.type==='error'||e.level==='error')});
await cdp('Page.navigate',{url:'https://narriflow-dev.vercel.app/home'},s);await sleep(1800);console.log(await evaluate(s,'({url:location.href,title:document.title})'));await shot(s,import.meta.dir+'/../evidence/recheck-background-buttons-sol/19-returned-home.jpg');
for(const sessionId of [s,'542BADE7D7EFA6593FBCE165993DFD86']){await cdp('Target.detachFromTarget',{sessionId});}console.log('detached both review attachments; relay left running');
