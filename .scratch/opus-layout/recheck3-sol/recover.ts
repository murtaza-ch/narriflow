import {s,evaluate,cdp,sleep} from './ui';
await cdp('Page.reload',{ignoreCache:true},s);await cdp('Page.bringToFront',{},s);await sleep(2500);
console.log(await evaluate(s,`({text:document.body?.innerText.slice(0,350),time:[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&/^\\d\\d:\\d\\d\\.\\d\\d$/.test(e.textContent.trim())).map(e=>({tag:e.tagName,text:e.textContent}))})`));
