import {s,evaluate,cdp,sleep} from './ui';
await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]').focus()`);for(let i=0;i<2;i++)for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37},s);
let saved=false;for(let i=0;i<25;i++){saved=await evaluate(s,`[...document.querySelectorAll('p')].some(e=>e.innerText.trim()==='Saved')`);if(saved)break;await sleep(500)}
const size=await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]').getAttribute('aria-valuenow')`);console.log({size,saved});await Bun.write(import.meta.dir+'/restored.json',JSON.stringify({size,saved}));
await cdp('Page.navigate',{url:'https://narriflow-dev.vercel.app/home'},s);await sleep(700);console.log(await evaluate(s,'({path:location.pathname})'));await cdp('Target.detachFromTarget',{sessionId:s});console.log('detached');
