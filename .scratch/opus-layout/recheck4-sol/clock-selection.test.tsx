import {test,expect} from 'bun:test';
import {Window} from '/Users/murtaza/Documents/dev/narriflow/apps/web/node_modules/happy-dom';
import * as React from '/Users/murtaza/Documents/dev/narriflow/apps/web/node_modules/react';
import {createRoot} from '/Users/murtaza/Documents/dev/narriflow/apps/web/node_modules/react-dom/client';
import {flushSync} from '/Users/murtaza/Documents/dev/narriflow/apps/web/node_modules/react-dom';
import {useClockSelection} from '/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/clock-selection';
test('paused input changes, cached objects, hysteresis, null clearing and clock replacement',async()=>{
 const win=new Window();const names=['window','document','navigator','HTMLElement','Element','Node','Text','DocumentFragment','MutationObserver'];const saved=new Map(names.map(k=>[k,globalThis[k]]));for(const k of names)globalThis[k]=k==='window'?win:k==='document'?win.document:k==='navigator'?win.navigator:win[k];
 function clock(t:number){let time=t;const listeners=new Set<()=>void>();let subscriptions=0;return {getSnapshot:()=>time,subscribe:(fn:()=>void)=>{subscriptions++;listeners.add(fn);return ()=>listeners.delete(fn)},tick:(t:number)=>{time=t;for(const l of listeners)l()},count:()=>({listeners:listeners.size,subscriptions})}}
 const a=clock(0),b=clock(50);let seen:any;let renders=0;const errors:any[]=[];const keep=(a:any,b:any)=>a&&b?Math.abs(a.x-b.x)<=2:a===b;
 function Probe({clock,offset,empty=false}:{clock:ReturnType<typeof a>,offset:number,empty?:boolean}){const select=React.useCallback((time:number)=>empty?null:{x:time+offset},[offset,empty]);seen=useClockSelection(clock,select,keep);renders++;return null}
 const host=win.document.createElement('div');win.document.body.append(host);const root=createRoot(host as any,{onUncaughtError:e=>errors.push(String(e))});const show=(c:any,o:number,empty=false)=>flushSync(()=>root.render(React.createElement(Probe,{clock:c,offset:o,empty})));
 show(a,0);const initial=seen;expect(initial).toEqual({x:0});show(a,1);expect(seen).toBe(initial);show(a,2);expect(seen).toBe(initial);show(a,3);expect(seen).toEqual({x:3});expect(a.count()).toEqual({listeners:1,subscriptions:1});
 const n=renders;flushSync(()=>a.tick(1));expect(renders).toBe(n);flushSync(()=>a.tick(3));expect(seen).toEqual({x:6});show(a,3,true);expect(seen).toBeNull();show(a,3);expect(seen).toEqual({x:6});show(b,3);expect(seen).toEqual({x:53});expect(a.count().listeners).toBe(0);expect(b.count().listeners).toBe(1);
 for(let i=0;i<60;i++)show(b,i*3);expect(seen).toEqual({x:227});expect(errors).toEqual([]);expect(b.count()).toEqual({listeners:1,subscriptions:1});root.unmount();expect(b.count().listeners).toBe(0);
 await new Promise(r=>setTimeout(r,25));for(const [k,v]of saved)if(v===undefined)delete globalThis[k];else globalThis[k]=v;await win.happyDOM.close();
});
