import {s,cdp,evaluate,sleep} from './ui';
await cdp('Page.bringToFront',{},s);await cdp('Emulation.setFocusEmulationEnabled',{enabled:true},s);await sleep(1800);
console.log(await evaluate(s,`({path:location.pathname,text:document.body?.innerText.slice(-6000),lanes:document.querySelectorAll('[data-layout-kind]').length})`));
