import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const EXE = path.resolve(process.env.PROFINST_EXE || 'src-tauri/target/debug/profinst.exe');
const DATA_DIR = path.resolve('samples-test/perf-data');
const OUT_DIR = path.resolve('samples-test');
const PORT = 9350;
const sleep = ms => new Promise(r => setTimeout(r, ms));

fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const proc = spawn(EXE, [], {
  env: { ...process.env, PROFINST_DATA_DIR: DATA_DIR, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --remote-allow-origins=*` },
  stdio: 'ignore',
});

let ws;
const summary = { navigationMs: {}, operationMsMax: 0, filterMsMax: 0, layout: {} };

try {
  let mainTarget = null;
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      mainTarget = list.find(t => t.type === 'page' && t.title.includes('ProfInst'));
      if (mainTarget) break;
    } catch {}
    await sleep(300);
  }
  if (!mainTarget) throw new Error('no main target');
  ws = new WebSocket(mainTarget.webSocketDebuggerUrl);
  let id = 1; const pend = new Map();
  await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } });
  const send = (method, params = {}) => new Promise(r => { const i = id++; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r?.exceptionDetails) throw new Error('Eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r?.result?.value;
  };
  const invoke = async (cmd, args = {}) => {
    const r = await evalJs(`(async()=>{try{return {ok:true,v:await window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})};}catch(e){return {ok:false,e:String(e?.message||e)};}})()`);
    if (!r.ok) throw new Error(cmd + ': ' + r.e);
    return r.v;
  };

  for (let i = 0; i < 50; i++) { try { if (await evalJs('typeof window.__TAURI__?.core?.invoke === "function"')) break; } catch {} await sleep(200); }

  // Заполняем реалистичный объём ТЗ: 6 механиков, 30 инструментов, ~150 операций
  const mechs = [];
  for (let i = 0; i < 6; i++) mechs.push(await invoke('create_mechanic', { fullName: `Фамилия${i + 1} Имя${i + 1} Отчество` }));
  const tools = [];
  const units = ['шт.', 'набор', 'компл.'];
  for (let i = 0; i < 30; i++) {
    const t = await invoke('create_tool', { name: `Ключ и приспособление слесарное тип ${i + 1} усиленное`, unit: units[i % 3], isSpecial: i % 4 === 0 });
    tools.push(t);
  }
  for (let k = 0; k < 120; k++) {
    await invoke('create_operation', { kind: 'issue', toolId: tools[k % tools.length].id, mechanicId: mechs[k % mechs.length].id, quantity: (k % 5) + 1, operationDate: `2026-12-${String((k % 23) + 1).padStart(2, '0')}` });
  }

  const win = await send('Browser.getWindowForTarget');
  await send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { windowState: 'normal' } });
  await send('Browser.setWindowBounds', { windowId: win.windowId, bounds: { left: 0, top: 0, width: 1920, height: 1080 } });
  await sleep(800);

  for (const page of ['home', 'tools', 'mechanics', 'operations', 'balances', 'inventories', 'documents']) {
    const ms = await evalJs(`(async()=>{const t=performance.now();await window.__profinstApp.navigate('${page}');return Math.round(performance.now()-t);})()`);
    summary.navigationMs[page] = ms;
    await sleep(150);
    const over = await evalJs('document.documentElement.scrollWidth > window.innerWidth + 2');
    summary.layout['1920x1080_' + page] = !over;
  }

  // Замер проведения операции через UI-команду Rust
  for (let i = 0; i < 15; i++) {
    const t0 = Date.now();
    await invoke('create_operation', { kind: 'issue', toolId: tools[i].id, mechanicId: mechs[0].id, quantity: 1, operationDate: '2026-12-24' });
    const dt = Date.now() - t0;
    summary.operationMsMax = Math.max(summary.operationMsMax, dt);
  }
  for (let i = 0; i < 10; i++) {
    const t0 = Date.now();
    await invoke('list_operations', { search: 'ключ', includeCancelled: true, limit: 50 });
    await invoke('get_balances', { date: '2026-12-20', includeZero: true });
    summary.filterMsMax = Math.max(summary.filterMsMax, Date.now() - t0);
  }

  // Скриншоты разделов в реальном desktop
  await evalJs(`window.__profinstApp.navigate('tools')`);
  await sleep(400);
  const shotTools = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT_DIR, 'desktop-tools-real.png'), Buffer.from(shotTools.data, 'base64'));

  await evalJs(`window.__profinstApp.navigate('mechanics')`);
  await sleep(300);
  const shotMech = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT_DIR, 'desktop-mechanics-real.png'), Buffer.from(shotMech.data, 'base64'));

  // Эмуляция 125% DPI (CSS viewport 1536x864, deviceScaleFactor 1.25)
  await send('Emulation.setDeviceMetricsOverride', { width: 1536, height: 864, deviceScaleFactor: 1.25, mobile: false });
  await sleep(400);
  for (const page of ['home', 'tools', 'mechanics', 'operations', 'balances', 'inventories', 'documents']) {
    await evalJs(`window.__profinstApp.navigate('${page}')`);
    await sleep(150);
    const over = await evalJs('document.documentElement.scrollWidth > window.innerWidth + 2');
    summary.layout['125dpi_' + page] = !over;
  }
  await evalJs(`window.__profinstApp.navigate('home')`);
  await sleep(300);
  const shot125 = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT_DIR, 'desktop-home-125dpi.png'), Buffer.from(shot125.data, 'base64'));
  await send('Emulation.clearDeviceMetricsOverride');

  console.log('PERF_SUMMARY ' + JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'perf-summary.json'), JSON.stringify(summary, null, 2));
  console.log('PERF_CHECK_DONE');
} catch (e) {
  console.error('PERF_CHECK_FAILED ' + (e?.stack || e));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  try { execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
  setTimeout(() => process.exit(process.exitCode || 0), 500).unref();
}
