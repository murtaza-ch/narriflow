import {cdp,evaluate,sleep,clickAt,shot} from './lib';
export const s=(await Bun.file(import.meta.dir+'/session.txt').text()).trim();
export {cdp,evaluate,sleep,clickAt,shot};
export async function key(key:string,vk:number){for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:vk},s)}
export async function click(expr:string){const b=await evaluate(s,`(()=>{const e=${expr};if(!e)return null;e.scrollIntoView({block:'nearest'});const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);if(!b)throw Error('No element '+expr);await clickAt(s,b.x,b.y);await sleep(300)}
export async function text(t:string){await click(`[...document.querySelectorAll('button,[role=tab]')].find(e=>(e.getAttribute('aria-label')===${JSON.stringify(t)}||e.textContent.trim()===${JSON.stringify(t)})&&e.getBoundingClientRect().width>0)`)}
export const value=(label:string)=>evaluate(s,`document.querySelector('[role=slider][aria-label=${JSON.stringify(label)}]')?.getAttribute('aria-valuenow')`);
export async function focus(label:string){await evaluate(s,`(()=>{const e=document.querySelector('[role=slider][aria-label=${JSON.stringify(label)}]');e.scrollIntoView({block:'nearest'});e.focus();return e===document.activeElement})()`)}
export async function save(){for(let i=0;i<30;i++){if(await evaluate(s,`[...document.querySelectorAll('p')].some(e=>e.innerText.trim()==='Saved')`))return true;await sleep(300)}throw Error('Not saved')}
export async function events(){const ev:any[]=await(await fetch('http://127.0.0.1:9333/events')).json();return {exceptions:ev.filter(e=>e.method==='Runtime.exceptionThrown').map(e=>e.params.exceptionDetails.exception?.description?.replace(/https?:\/\/\S+/g,'<url>')),consoleErrors:ev.filter(e=>e.method==='Runtime.consoleAPICalled'&&e.params.type==='error').map(e=>e.params.args?.map(a=>a.value||a.description).join(' ').replace(/https?:\/\/\S+/g,'<url>'))}}
