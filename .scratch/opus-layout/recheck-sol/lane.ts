import {lane,state} from './check';import {setSlider} from './ui';
await lane(1);await setSlider('Padding',.35);await setSlider('Corner',.4);await setSlider('Amount',.78);await state('01-fill1-look');
for(const [i,n] of [[2,'02-split'],[3,'03-fill3'],[4,'04-fit'],[5,'05-fill5'],[1,'06-fill1-return']] as const){await lane(i);await state(n)}
