import {esc,state} from './check';import {clickText,openBg} from './ui';
await esc();await clickText('button[aria-label="Go to end"]','Go to end');await openBg();await state('17-toolbar-end');await esc();await clickText('button[aria-label^="Back to start"]','Back to start');await openBg();await state('18-toolbar-start');
