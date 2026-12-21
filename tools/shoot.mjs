// Headless Chrome over CDP for testing: own port, own profile, always closed at the end.
// usage: PORT=9480 node tools/shoot.mjs '<json>'
//   json: { url, w=1280, h=800, dpr=1, mobile=false, wait=1500, steps:[{eval?, cdp?, params?, wait?, out?}] }
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cfg = JSON.parse(process.argv[2] || '{}');
const PORT = +(process.env.PORT || 9480);
if (PORT === 9333) throw new Error('never 9333');
const BIN = process.env.HOME + '/Library/Caches/ms-playwright/chromium-1254/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const prof = mkdtempSync(join(tmpdir(), 'mr-prof-'));
const w = cfg.w || 1280, h = cfg.h || 800, dpr = cfg.dpr || 1;
const proc = spawn(BIN, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', `--window-size=${w},${h}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0; const pending = new Map(); const logs = [];
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const i = ++id; pending.set(i, { res, rej });
  ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
});
async function main() {
  let ver;
  for (let i = 0; i < 80; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; } catch { await sleep(150); } }
  if (!ver) throw new Error('browser did not start');
  ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type !== 'debug') logs.push(`[${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    else if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 400));
    else if (m.method === 'Log.entryAdded' && !/favicon/.test(m.params.entry.text)) logs.push(`[log:${m.params.entry.level}] ${m.params.entry.text}`.slice(0, 300));
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: s } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, s); await send('Log.enable', {}, s); await send('Page.enable', {}, s);
  await send('Network.enable', {}, s); await send('Network.setCacheDisabled', { cacheDisabled: true }, s);
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: !!cfg.mobile }, s);
  if (cfg.mobile) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s);
  await send('Page.navigate', { url: cfg.url }, s);
  await sleep(cfg.wait ?? 1500);
  const results = [];
  for (const st of cfg.steps || [{}]) {
    if (st.eval) {
      const r = await send('Runtime.evaluate', { expression: st.eval, awaitPromise: true, returnByValue: true, timeout: 60000 }, s);
      results.push(r.exceptionDetails ? 'EXC ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) : r.result?.value);
    }
    if (st.cdp) { try { results.push(JSON.stringify(await send(st.cdp, st.params || {}, s)).slice(0, 1500)); } catch (e) { results.push('CDP ' + e.message.slice(0, 300)); } }
    if (st.wait) await sleep(st.wait);
    if (st.out) {
      const { data } = await send('Page.captureScreenshot', { format: st.out.endsWith('.jpg') ? 'jpeg' : 'png', quality: 85 }, s);
      writeFileSync(st.out, Buffer.from(data, 'base64'));
      results.push('saved ' + st.out.split('/').pop());
    }
  }
  console.log(JSON.stringify({ results, logs: logs.slice(0, 40) }, null, 1));
}
try { await main(); } catch (e) { console.log('ERROR', e.message, JSON.stringify(logs.slice(0, 30))); }
finally {
  try { ws?.close(); } catch { /* ignore */ }
  proc.kill('SIGTERM'); await sleep(400); try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  try { rmSync(prof, { recursive: true, force: true }); } catch { /* ignore */ }
}
