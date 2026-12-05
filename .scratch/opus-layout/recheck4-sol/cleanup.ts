import {s,evaluate,sleep,text,click,key,value,save,events,cdp} from './ui';
await text('Sentence');await click('document.querySelector("[data-layout-kind]")');await text('Background');
console.log(await evaluate(s,`[...document.querySelectorAll('button')].filter(e=>/all same layout/.test(e.textContent)).map(e=>({t:e.textContent,disabled:e.disabled}))`));
await text('Reset all same layout');await save();const backgroundSaved=true;
await key('Escape',27);if(!await evaluate(s,`[...document.querySelectorAll('button,[role=tab]')].some(e=>e.textContent.trim()==='Customize'&&e.getBoundingClientRect().width>0)`))await text('Captions');await text('Customize');
await focusSize();async function focusSize(){await evaluate(s,`document.querySelector('[role=slider][aria-label="Size"]').focus()`)}
const size=await value('Size');if(size!=='128'){await key('Home',36);for(let i=0;i<112;i++)await key('ArrowRight',39)}await save();const result={backgroundSaved,size:await value('Size'),saved:true,outlineTemplate:await evaluate(s,`!!document.querySelector('button[aria-label="Outline: Template"]')`),...await events()};console.log(result);await Bun.write(import.meta.dir+'/cleanup.json',JSON.stringify(result,null,2));
