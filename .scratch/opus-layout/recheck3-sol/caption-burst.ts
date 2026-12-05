import {s,evaluate,cdp,sleep} from './ui';
async function key(key:string,vk:number){for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:vk},s)}
const initial=await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]').getAttribute('aria-valuenow')`);
await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]').focus()`);await key('Home',36);await sleep(200);
for(let i=0;i<60;i++){await key('ArrowRight',39);await sleep(40)}
const end=await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]')?.getAttribute('aria-valuenow')`);
const ev:any[]=await(await fetch('http://127.0.0.1:9333/events')).json();
const errors=ev.filter(e=>e.method==='Runtime.exceptionThrown').map(e=>e.params.exceptionDetails.exception?.description?.replace(/https?:\/\/\S+/g,'<url>'));
const consoleErrors=ev.filter(e=>e.method==='Runtime.consoleAPICalled'&&e.params.type==='error').map(e=>e.params.args?.map(a=>a.value||a.description).join(' ').replace(/https?:\/\/\S+/g,'<url>'));
const result={initial,end,errors,consoleErrors};console.log(result);await Bun.write(import.meta.dir+'/caption-burst.json',JSON.stringify(result,null,2));
