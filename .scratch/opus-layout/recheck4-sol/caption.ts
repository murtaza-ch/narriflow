import {s,evaluate,cdp,sleep,text,value,focus,key,events,save} from './ui';
await fetch('http://127.0.0.1:9333/events');await text('Captions');await text('Customize');
console.log(await evaluate(s,`({text:document.body.innerText.slice(0,5000),sliders:[...document.querySelectorAll('[role=slider]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>({label:e.getAttribute('aria-label'),v:e.getAttribute('aria-valuenow')}))})`));
const initial=await value('Size');await focus('Size');await key('Home',36);await sleep(200);
for(let i=0;i<60;i++){await key('ArrowRight',39);await sleep(40)}const paced=await value('Size');
for(let i=0;i<52;i++)await key('ArrowRight',39);await sleep(500);const burst=await value('Size');
const result={initial,home:16,paced,burst,...await events()};console.log(result);await Bun.write(import.meta.dir+'/caption.json',JSON.stringify(result,null,2));
