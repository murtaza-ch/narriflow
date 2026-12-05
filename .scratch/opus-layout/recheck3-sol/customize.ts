import {s,evaluate,sleep} from './ui';
await evaluate(s,`[...document.querySelectorAll('button,[role=tab]')].find(e=>e.textContent.trim()==='Customize'&&e.getBoundingClientRect().width>0).click()`);await sleep(300);
console.log(await evaluate(s,`({text:document.body.innerText.slice(1000,4200),sliders:[...document.querySelectorAll('[role=slider]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>({a:e.getAttribute('aria-label'),v:e.getAttribute('aria-valuenow'),min:e.getAttribute('aria-valuemin'),max:e.getAttribute('aria-valuemax')}))})`));
