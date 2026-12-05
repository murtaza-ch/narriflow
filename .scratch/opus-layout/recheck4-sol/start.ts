import {cdp,sleep,evaluate} from './lib';
const {sessionId:s}=await cdp('Target.attachToTarget',{targetId:'325AE291158CF60EDCEEFBA0B3AFBB5F',flatten:true});
await Bun.write(import.meta.dir+'/session.txt',s);
for(const method of ['Runtime.enable','Log.enable','Page.enable'])await cdp(method,{},s);
await cdp('Emulation.setFocusEmulationEnabled',{enabled:true},s);
await cdp('Page.bringToFront',{},s);
await cdp('Page.navigate',{url:'https://narriflow-dev.vercel.app/projects/e1fb3684-1e8a-49f3-bfa3-9c2dd95c3fbc/clips/3f4f41fc-7261-4d4b-a469-5161cb3ac532/studio'},s);
await sleep(1500);await cdp('Page.reload',{ignoreCache:true},s);await sleep(3000);
console.log(await evaluate(s,'({text:document.body.innerText.slice(-5500),title:document.title})'));
