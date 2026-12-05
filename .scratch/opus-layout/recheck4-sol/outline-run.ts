import {s,evaluate,sleep,text,click,focus,key,value,events,save} from './ui';
await text('Outline: Template');console.log(await evaluate(s,`[...document.querySelectorAll('[role=menuitem]')].map(e=>({text:e.textContent,role:e.getAttribute('role')}))`));
