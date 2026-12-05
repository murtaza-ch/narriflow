import {state,esc,saved} from './check';import {s,clickText,openBg,evaluate,sleep} from './ui';
await esc();for(let i=0;i<2;i++)await clickText('button[aria-label^="Undo"]','Undo');
await openBg();await state('13-undo-restores-image');
console.log(await evaluate(s,`({urlExistsInState:document.querySelector('input[aria-label="Background image URL"]')?.value.length>0})`));
await esc();for(let i=0;i<2;i++)await clickText('button[aria-label^="Redo"]','Redo');await saved();await openBg();await state('14-redo-clears-image');
