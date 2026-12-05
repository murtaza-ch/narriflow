import {state,esc,saved,lane} from './check';import {clickText} from './ui';
await esc();for(let i=0;i<2;i++)await clickText('button[aria-label^="Undo"]','Undo');await lane(1);await state('15-undo-image-fill1');
await esc();for(let i=0;i<2;i++)await clickText('button[aria-label^="Redo"]','Redo');await saved();await lane(1);await state('16-redo-fill1-default');
