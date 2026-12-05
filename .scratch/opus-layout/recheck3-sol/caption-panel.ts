import {s,evaluate,sleep} from './ui';
await evaluate(s,`document.querySelector('button[aria-label="Captions"]').click()`);await sleep(500);
console.log(await evaluate(s,`({text:document.body.innerText.slice(-5000),sliders:[...document.querySelectorAll('[role=slider]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>({a:e.getAttribute('aria-label'),v:e.getAttribute('aria-valuenow')}))})`));
