import {s,evaluate,cdp,sleep,openBg,panel} from './ui';
async function key(key:string,vk:number){for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:vk},s)}
await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]').focus()`);for(let i=0;i<52;i++)await key('ArrowRight',39);
const restoredSize=await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]').getAttribute('aria-valuenow')`);
const sample=()=>evaluate(s,`({display:[...document.querySelectorAll('p')].map(e=>e.innerText).filter(t=>/^\\d\\d:\\d\\d\\.\\d\\d$/.test(t)),media:[...document.querySelectorAll('video')].filter(v=>v.getBoundingClientRect().width>0).map(v=>({time:v.currentTime,paused:v.paused,ready:v.readyState}))})`);
await evaluate(s,`document.querySelector('button[aria-label="Play"]').click()`);await sleep(1100);const playing1=await sample();await sleep(1200);const playing2=await sample();await evaluate(s,`document.querySelector('button[aria-label="Pause"]').click()`);await sleep(400);const paused1=await sample();await sleep(1000);const paused2=await sample();
await openBg();await evaluate(s,`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Reset all same layout'&&e.getBoundingClientRect().width>0).click()`);
let saved=false;for(let i=0;i<30;i++){saved=await evaluate(s,`[...document.querySelectorAll('p')].some(e=>e.innerText.trim()==='Saved')`);if(saved)break;await sleep(500)}
const reset=await panel();
const ev:any[]=await(await fetch('http://127.0.0.1:9333/events')).json();const errors=ev.filter(e=>e.method==='Runtime.exceptionThrown'||e.method==='Runtime.consoleAPICalled'&&e.params.type==='error'||e.method==='Log.entryAdded'&&e.params.entry?.level==='error').map(e=>({method:e.method,text:(e.params.exceptionDetails?.exception?.description||e.params.entry?.text||e.params.args?.map(a=>a.value||a.description).join(' '))?.replace(/https?:\/\/\S+/g,'<url>')}));
const result={restoredSize,playing1,playing2,paused1,paused2,saved,reset,errors};console.log(result);await Bun.write(import.meta.dir+'/play-reset.json',JSON.stringify(result,null,2));
