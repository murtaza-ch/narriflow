import {test,expect} from 'bun:test';
import {DEFAULT_BACKGROUND_LOOK,defaultStudioBackground} from '@narriflow/validators';
const root=process.cwd()+'/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/';
const {laneSeekTimeSec,layoutSceneAt}=await import(root+'layout/layout-menu-model.ts');
const {setSceneLook,resetSameLayout}=await import(root+'layout/background-menu-model.ts');
const scene=(id:string,startSec:number,endSec:number,kind='fill')=>({id,startSec,endSec,layout:{kind,source:'ai',editId:null,range:{startSec,endSec}},editRange:{startSec,endSec}});
let n=0;const id=()=>`audit-${++n}`;const ok=(x:any)=>{if(!x||x==='limit')throw Error('no edit');return x};
const a=scene('a',0,4),b=scene('b',4,8,'split'),track=[a,b];
const url='https://example.com/background.webp';
test('Reset keeps the shared image when another ratio uses Image',()=>{
 const image=ok(setSceneLook(defaultStudioBackground(),'9:16',track,a,{style:'image'},id));
 const wide=ok(setSceneLook({...image,imageUrl:url},'16:9',track,a,{style:'image'},id));
 const reset=ok(resetSameLayout(wide,'9:16',track,a,id));expect(reset.imageUrl).toBe(url);expect(reset.scenes).toHaveLength(1);expect(reset.scenes[0].aspectRatio).toBe('16:9');
 expect(ok(resetSameLayout(reset,'16:9',track,a,id))).toEqual(defaultStudioBackground());
});
test('style-first UI order preserves a newly supplied URL through later edits',()=>{
 const image=ok(setSceneLook(defaultStudioBackground(),'9:16',track,a,{style:'image'},id));
 expect(image.imageUrl).toBeNull();const withUrl={...image,imageUrl:url};
 expect(ok(setSceneLook(withUrl,'9:16',track,a,{paddingPct:3},id)).imageUrl).toBe(url);
 expect(ok(setSceneLook(withUrl,'9:16',track,b,{cornerPct:3},id)).imageUrl).toBe(url);
});
for(const [name,start,end,fps] of [['short scene at 30fps',2.001,2.061,30],['long scene at supported 15fps',2.001,4,15]] as const){
 test(`lane click settles inside ${name}`,()=>{const target=scene('target',start,end,'split');const requested=laneSeekTimeSec(target);const settled=Math.floor(requested*fps)/fps;console.log(JSON.stringify({name,requested,settled,firstValidFrame:Math.ceil(start*fps)/fps}));expect(layoutSceneAt([scene('prev',0,start),target],settled)?.id).toBe('target')});
}
