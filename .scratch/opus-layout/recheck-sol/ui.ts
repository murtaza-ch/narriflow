import { cdp, evaluate, shot, sleep, clickAt } from "./lib";
export const s = (await Bun.file(import.meta.dir + "/session.txt").text()).trim();
export const EV = "/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/live-background-buttons/";
// Click the visible element matched by a JS predicate over candidates of `sel`, by text regex.
export async function clickText(sel: string, re: string, nth = 0) {
  const r = await evaluate(s, `(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && new RegExp(${JSON.stringify(re)}).test((e.getAttribute('aria-label')||'') + ' ' + (e.textContent||'').trim()); }); const e = els[${nth}]; if (!e) return null; e.scrollIntoView({block:'nearest'}); const b = e.getBoundingClientRect(); return {x: b.x + b.width/2, y: b.y + b.height/2, n: els.length, t: (e.textContent||'').trim().slice(0,60), dis: e.disabled || e.getAttribute('aria-disabled')==='true' || e.getAttribute('data-disabled')!==null}; })()`);
  if (!r) throw new Error(`no match ${sel} ${re}`);
  await clickAt(s, r.x, r.y); await sleep(400); return r;
}
export async function panel() {
  return evaluate(s, `(() => { const p = [...document.querySelectorAll('[role=dialog],[role=menu],[data-scope=popover][data-part=content],[data-part=content]')].filter(e => e.getBoundingClientRect().width>0 && /Background style/.test(e.textContent||'')).pop(); if (!p) return null; const btns = [...p.querySelectorAll('button')].map(b => ({t:(b.textContent||'').trim(), dis: b.disabled || b.getAttribute('aria-disabled')==='true'})); const sliders = [...p.querySelectorAll('[role=slider]')].map(e => ({label: e.getAttribute('aria-label'), v: e.getAttribute('aria-valuenow')})); const texts = []; const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const t = n.textContent.trim(); if (t) texts.push(t); } return {texts, btns, sliders}; })()`);
}
export async function playhead(sec: number) {
  return evaluate(s, `(() => { const v = document.querySelector('video'); return v ? v.currentTime : null })()`);
}
export { cdp, evaluate, shot, sleep, clickAt };
export async function setSlider(label: string, frac: number) {
  const r = await evaluate(s, `(() => { const th = [...document.querySelectorAll('[role=slider]')].find(e => e.getAttribute('aria-label') === ${JSON.stringify(label)} && e.getBoundingClientRect().width > 0); if (!th) return null; let c = th.closest('[data-part=control]') || th.parentElement; const tr = (c.querySelector('[data-part=track]') || c).getBoundingClientRect(); return {x: tr.x + tr.width * ${frac}, y: tr.y + tr.height/2}; })()`);
  if (!r) throw new Error("no slider " + label);
  await clickAt(s, r.x, r.y); await sleep(400);
}
export async function measure() {
  return evaluate(s, `(() => { const vids = [...document.querySelectorAll('video')].filter(v => v.getBoundingClientRect().width > 0).map(v => { const b = v.getBoundingClientRect(); return {x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), r: getComputedStyle(v).borderRadius, filter: getComputedStyle(v).filter}; }); const t = [...document.querySelectorAll('*')].find(e => /^\\d\\d:\\d\\d\\.\\d\\d$/.test((e.textContent||'').trim()) && e.children.length===0); return {vids, time: t && t.textContent}; })()`);
}
export async function seek(sec: number) {
  // click on the time ruler at the given second
  const r = await evaluate(s, `(() => { const v = document.querySelector('video'); return null })()`);
  return r;
}
export async function seekTo(sec: number) {
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s);
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, s);
  await sleep(300);
  const x = (75 + 46.4 * sec) * 0.756, y = 735 * 0.756;
  await clickAt(s, x, y); await sleep(800);
  return evaluate(s, `[...document.querySelectorAll('*')].filter(e => e.children.length===0 && /^\\d\\d:\\d\\d\\.\\d\\d$/.test((e.textContent||'').trim())).map(e=>e.textContent).join(' / ')`);
}
export async function openBg() { await clickText("button", "^\\s*Background"); await sleep(300); return panel(); }
