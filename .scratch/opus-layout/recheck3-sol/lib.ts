export async function cdp(method: string, params: any = {}, sessionId?: string, timeoutMs = 60000): Promise<any> {
  const r = await fetch("http://127.0.0.1:9333/cdp", { method: "POST", body: JSON.stringify({ method, params, sessionId, timeoutMs }) });
  const j: any = await r.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}
export async function evaluate(session: string, expr: string): Promise<any> {
  const r = await cdp("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, session);
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function shot(session: string, path: string) {
  const r = await cdp("Page.captureScreenshot", { format: "jpeg", quality: 80 }, session);
  await Bun.write(path, Buffer.from(r.data, "base64"));
}
export async function clickAt(session: string, x: number, y: number) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, session);
  }
}
