import {s,evaluate,cdp} from './ui';
console.log(await evaluate(s,`({url:location.href,title:document.title,text:document.body.innerText.slice(0,7000),ready:document.readyState,scripts:document.scripts.length})`));
const status=await fetch('http://127.0.0.1:9333/status').then(r=>r.json());console.log(status);
