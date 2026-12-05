import {s,evaluate,sleep,text,click,key,focus,value,events,save} from './ui';
await text('Outline: Custom');await click(`[...document.querySelectorAll('[role^=menuitem]')].find(e=>e.textContent.trim()==='Template'&&e.getBoundingClientRect().width>0)`);
await key('Escape',27);await click('document.querySelector("[data-layout-kind]")');await text('Background');
const initial={amount:await value('Amount'),corner:await value('Corner'),padding:await value('Padding')};
async function set(label:string,n:number){await focus(label);await key('Home',36);for(let i=0;i<n;i++)await key('ArrowRight',39)}
await set('Corner',19);await set('Padding',7);await fetch('http://127.0.0.1:9333/events');await focus('Amount');await key('Home',36);await sleep(200);
for(let i=0;i<60;i++){await key('ArrowRight',39);await sleep(40)}const paced=await value('Amount');
for(let i=0;i<100;i++)await key('ArrowLeft',37);const left=await value('Amount');for(let i=0;i<100;i++)await key('ArrowRight',39);await sleep(400);const right=await value('Amount');
const result={initial,paced,left,right,corner:await value('Corner'),padding:await value('Padding'),...await events()};console.log(result);await Bun.write(import.meta.dir+'/background.json',JSON.stringify(result,null,2));
