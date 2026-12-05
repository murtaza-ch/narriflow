import {s,cdp,evaluate,sleep,clickAt,openBg,panel} from './ui';
await fetch('http://127.0.0.1:9333/events');
const r=await evaluate(s,`(()=>{const e=document.querySelector('[data-layout-kind]');const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);await clickAt(s,r.x,r.y);await sleep(500);await openBg();
async function key(key:string,vk:number){for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:vk},s)}
async function focus(label:string){await evaluate(s,`[...document.querySelectorAll('[role=slider]')].find(e=>e.getAttribute('aria-label')===${JSON.stringify(label)}&&e.getBoundingClientRect().width>0).focus()`);if(await evaluate(s,`document.activeElement?.getAttribute('aria-label')`)!==label)throw Error('focus failed')}
for(const [label,n] of [['Corner',19],['Padding',7]] as const){await focus(label);await key('Home',36);for(let i=0;i<n;i++)await key('ArrowRight',39)}
await focus('Amount');await key('Home',36);await sleep(200);
for(let i=0;i<60;i++){await key('ArrowRight',39);await sleep(40)}
const paced=await panel();console.log('paced',paced);
for(let i=0;i<100;i++)await key('ArrowLeft',37);await sleep(300);const left=await panel();console.log('left',left);
for(let i=0;i<100;i++)await key('ArrowRight',39);await sleep(300);const right=await panel();console.log('right',right);
await key('Escape',27);
console.log('buttons',await evaluate(s,`[...document.querySelectorAll('button')].filter(e=>e.getBoundingClientRect().width>0).map(e=>({t:e.textContent?.trim(),a:e.getAttribute('aria-label')}))`));
await Bun.write(import.meta.dir+'/sliders.json',JSON.stringify({paced,left,right},null,2));
