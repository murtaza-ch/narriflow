import {s,evaluate,clickText,sleep} from './ui';
console.log(await evaluate(s,`[...document.querySelectorAll('button')].filter(e=>e.getBoundingClientRect().width>0).slice(-70).map(e=>({t:e.textContent?.trim(),a:e.getAttribute('aria-label')}))`));
await clickText('button','^Captions$');await sleep(400);
console.log(await evaluate(s,`({text:document.body.innerText.slice(-4500),sliders:[...document.querySelectorAll('[role=slider]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>({a:e.getAttribute('aria-label'),v:e.getAttribute('aria-valuenow')}))})`));
