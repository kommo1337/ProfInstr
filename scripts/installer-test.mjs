import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SETUP = path.resolve('src-tauri/target/release/bundle/nsis/ProfInst_1.0.0_x64-setup.exe');
const INSTALL_DIR = path.resolve('samples-test/nsis-install');
const DATA_DIR = path.resolve('samples-test/nsis-userdata');
const PORT = 9360;
const sleep = ms => new Promise(r => setTimeout(r, ms));

fs.rmSync(INSTALL_DIR, { recursive: true, force: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(INSTALL_DIR, { recursive: true });

function psJson(script) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', timeout: 20000 });
  const txt = (r.stdout || '').trim();
  return txt ? JSON.parse(txt) : null;
}

async function waitStableInstall(timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const exe = path.join(INSTALL_DIR, 'ProfInst.exe');
    const un = path.join(INSTALL_DIR, 'uninstall.exe');
    if (fs.existsSync(exe) && fs.existsSync(un)) {
      const s1 = fs.statSync(exe).size;
      await sleep(3000);
      if (fs.existsSync(exe) && fs.statSync(exe).size === s1 && fs.statSync(exe).size > 1_000_000) return;
    }
    await sleep(1000);
  }
  throw new Error('Установка не завершилась (не появились файлы в каталоге назначения)');
}

async function launchAndConnect() {
  const proc = spawn(path.join(INSTALL_DIR, 'ProfInst.exe'), [], {
    env: { ...process.env, PROFINST_DATA_DIR: DATA_DIR, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT} --remote-allow-origins=*` },
    stdio: 'ignore',
  });
  let main = null;
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      main = list.find(t => t.type === 'page' && t.title.includes('ProfInst'));
      if (main) break;
    } catch {}
    await sleep(300);
  }
  if (!main) { killTree(proc.pid); throw new Error('Установленное приложение не открыло WebView2'); }
  const ws = new WebSocket(main.webSocketDebuggerUrl);
  let id = 1; const pend = new Map();
  const netUrls = [];
  await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Network.requestWillBeSent') netUrls.push(m.params.request.url);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise(r => { const i = id++; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r.result?.result?.value;
  };
  const invoke = async (cmd, args = {}) => {
    const r = await evalJs(`(async()=>{try{return {ok:true,v:await window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})};}catch(e){return {ok:false,msg:String(e?.message||e)};}})()`);
    if (!r.ok) throw new Error(cmd + ' error: ' + r.msg);
    return r.v;
  };
  await send('Network.enable');
  for (let i = 0; i < 50; i++) { try { if (await evalJs('typeof window.__TAURI__?.core?.invoke === "function" && document.documentElement.dataset.ready === "1"')) break; } catch {} await sleep(200); }
  return { proc, ws, invoke, netUrls };
}
function killTree(pid) {
  try { execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
}
function assert(c, msg) { if (!c) throw new Error('ASSERT FAILED: ' + msg); }

let inst;
const out = {};
try {
  console.log('1. Running silent NSIS install (/S /D=...)...');
  const s = spawnSync(SETUP, ['/S', `/D=${INSTALL_DIR}`], { timeout: 120000, stdio: 'ignore' });
  console.log('Installer exit code:', s.status);
  await waitStableInstall();
  assert(fs.existsSync(path.join(INSTALL_DIR, 'ProfInst.exe')), 'Установлен ProfInst.exe');
  out.installed = true;

  console.log('2. Checking desktop and Start Menu shortcuts...');
  const shortcutInfo = psJson(`
$desk = [Environment]::GetFolderPath('Desktop')
$deskLnk = Join-Path $desk 'ProfInst.lnk'
$smLnk = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\ProfInst\\ProfInst.lnk'
$ws = New-Object -ComObject WScript.Shell
$res = [ordered]@{ deskPath=$deskLnk; deskExists=(Test-Path $deskLnk); smPath=$smLnk; smExists=(Test-Path $smLnk); deskTarget=''; smTarget='' }
if ($res.deskExists) { $res.deskTarget = $ws.CreateShortcut($deskLnk).TargetPath }
if ($res.smExists) { $res.smTarget = $ws.CreateShortcut($smLnk).TargetPath }
$res | ConvertTo-Json -Compress
`);
  console.log('Shortcuts:', JSON.stringify(shortcutInfo));
  assert(shortcutInfo.deskExists && shortcutInfo.smExists, 'Ярлыки на рабочем столе и в меню «Пуск» созданы');
  assert(String(shortcutInfo.deskTarget).toLowerCase() === path.join(INSTALL_DIR, 'ProfInst.exe').toLowerCase(), 'Ярлык рабочего стола указывает на установленный exe');
  out.shortcutsOk = true;

  console.log('3. Launching installed app and checking offline behavior...');
  inst = await launchAndConnect();
  await sleep(1500);
  const external = inst.netUrls.filter(u => /^https?:\/\//i.test(u) && !u.startsWith('http://tauri.localhost') && !u.startsWith('http://ipc.localhost'));
  console.log('External network requests:', external);
  assert(external.length === 0, 'Программа не делает внешних сетевых запросов');
  const b0 = await inst.invoke('get_bootstrap');
  assert(b0.tools.length === 0 && b0.mechanics.length === 0, 'После установки чистая база без демо');

  const m = await inst.invoke('create_mechanic', { fullName: 'Проверка Установки' });
  const t = await inst.invoke('create_tool', { name: 'Проверочный ключ', unit: 'шт.', isSpecial: true });
  const op = await inst.invoke('create_operation', { kind: 'issue', toolId: t.id, mechanicId: m.id, quantity: 4, operationDate: '2026-12-24' });
  assert(op.balance === 4, 'Операция в установленной программе работает');
  out.launchCleanOffline = true;

  console.log('4. Restarting installed app and checking persistence...');
  inst.ws.close();
  killTree(inst.proc.pid);
  await sleep(1500);
  inst = await launchAndConnect();
  const b1 = await inst.invoke('get_bootstrap');
  assert(b1.mechanics.some(x => x.id === m.id) && b1.balances.some(r => r.toolId === t.id && r.quantity === 4), 'Данные сохранены после перезапуска');
  out.persistenceOk = true;

  console.log('5. Reinstalling (over top) and verifying data/shortcuts preserved...');
  inst.ws.close();
  killTree(inst.proc.pid);
  await sleep(1500);
  const s2 = spawnSync(SETUP, ['/S', `/D=${INSTALL_DIR}`], { timeout: 120000, stdio: 'ignore' });
  console.log('Reinstall exit code:', s2.status);
  await sleep(5000);
  await waitStableInstall();
  const sc2res = psJson(`$desk = [Environment]::GetFolderPath('Desktop'); @{ deskExists = (Test-Path (Join-Path $desk 'ProfInst.lnk')) } | ConvertTo-Json -Compress`);
  const sc2 = Boolean(sc2res?.deskExists);
  inst = await launchAndConnect();
  const b2 = await inst.invoke('get_bootstrap');
  assert(b2.mechanics.some(x => x.fullName === 'Проверка Установки') && b2.balances.some(r => r.quantity === 4), 'После установки поверх база и остатки целы');
  assert(sc2, 'Ярлык сохранён/пересоздан после установки поверх');
  out.reinstallOverOk = true;
  inst.ws.close();
  killTree(inst.proc.pid);
  await sleep(1500);
} catch (e) {
  console.error('INSTALLER_TEST_FAILED: ' + (e?.stack || e));
  process.exitCode = 1;
} finally {
  try {
    const un = path.join(INSTALL_DIR, 'uninstall.exe');
    if (fs.existsSync(un)) {
      console.log('6. Running silent uninstall...');
      spawnSync(un, ['/S'], { timeout: 90000, stdio: 'ignore' });
      await sleep(8000);
      // Повторный проход на случай перезапуска uninstaller-копии
      for (let i = 0; i < 20 && fs.existsSync(path.join(INSTALL_DIR, 'ProfInst.exe')); i++) await sleep(1000);
      const cleanup = psJson(`
$desk = [Environment]::GetFolderPath('Desktop')
$res = [ordered]@{ deskLeft=(Test-Path (Join-Path $desk 'ProfInst.lnk')); smLeft=(Test-Path (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\ProfInst')); exeLeft=(Test-Path '${INSTALL_DIR.replaceAll('\\', '\\\\')}\\\\ProfInst.exe') }
$res | ConvertTo-Json -Compress
`);
      console.log('After uninstall:', JSON.stringify(cleanup));
      out.uninstallClean = !cleanup.deskLeft && !cleanup.smLeft && !cleanup.exeLeft;
      // Удаляем пустые остатки папки, если uninstaller удалил основные файлы
      if (fs.existsSync(INSTALL_DIR) && !fs.existsSync(path.join(INSTALL_DIR, 'ProfInst.exe'))) {
        try { fs.rmSync(INSTALL_DIR, { recursive: true, force: true }); } catch {}
      }
    }
  } catch (ue) {
    console.error('Uninstall cleanup warning:', ue?.message || ue);
  }
  fs.writeFileSync('samples-test/installer-test-summary.json', JSON.stringify(out, null, 2));
  console.log('INSTALLER_TEST_RESULT ' + JSON.stringify(out));
  setTimeout(() => process.exit(process.exitCode || 0), 500).unref();
}
