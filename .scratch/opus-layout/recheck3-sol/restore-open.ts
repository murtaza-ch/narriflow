import {s,evaluate,cdp,sleep} from './ui';
await cdp('Page.bringToFront',{},s);await sleep(1200);
await evaluate(s,`document.querySelector('button[aria-label="Captions"]').click()`);await sleep(150);await evaluate(s,`[...document.querySelectorAll('button,[role=tab]')].find(e=>e.textContent.trim()==='Customize'&&e.getBoundingClientRect().width>0).click()`);await sleep(150);
console.log(await evaluate(s,`({slider:document.querySelector('[role=slider][aria-label="Size"]')?.outerHTML,clock:[...document.querySelectorAll('*')].filter(e=>e.children.length===0&&/00:/.test(e.textContent)).map(e=>({tag:e.tagName,text:e.textContent.slice(0,80)})).slice(-15)})`));
