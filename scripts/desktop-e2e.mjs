import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EXE = path.resolve(process.env.PROFINST_EXE || 'src-tauri/target/debug/profinst.exe');
const DATA_DIR = path.resolve('samples-test/desktop-data');
const OUT_DIR = path.resolve('samples-test');
const PORT = Number(process.env.CDP_PORT || 9333);

fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const results = {};
const sleep = ms => new Promise(r => setTimeout(r, ms));

function log(msg) { console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + msg); }

function killApp(proc) {
  if (!proc || proc.exitCode !== null) return;
  try { execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
}

function startApp(port) {
  const outStream = fs.openSync(path.join(OUT_DIR, 'desktop-app.log'), 'a');
  const p = spawn(EXE, [], {
    env: {
      ...process.env,
      PROFINST_DATA_DIR: DATA_DIR,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*`,
    },
    stdio: ['ignore', outStream, outStream],
  });
  return p;
}

async function findMainTarget(port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const main = list.find(t => t.type === 'page' && t.title && t.title !== 'about:blank' && !t.title?.includes('рендер PDF') && (t.url.includes('tauri') || t.url.includes('localhost') || t.url.includes('index.html')));
      if (main) return main;
    } catch {}
    await sleep(300);
  }
  throw new Error('Main WebView2 CDP target not found in time');
}

class Cdp {
  constructor(wsUrl) {
    this.id = 1;
    this.pending = new Map();
    this.onEvent = null;
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', e => reject(new Error('WS error')));
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.method && this.onEvent) this.onEvent(msg);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.id++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 90000);
      this.pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalJs(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('Eval exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
    return r.result?.value;
  }
  async invoke(cmd, args = {}) {
    const expr = `(async () => { try { const v = await window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)}); return { ok: true, v }; } catch (e) { return { ok: false, e: (e && typeof e === 'object') ? { code: e.code || 'UNKNOWN', message: e.message || String(e), details: e.details || null } : { code: 'STRING', message: String(e) } }; } })()`;
    const r = await this.evalJs(expr);
    if (!r.ok) return { __error: r.e };
    return r.v;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function connect(port) {
  const target = await findMainTarget(port);
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  return cdp;
}

async function mustOk(promise, label) {
  const r = await promise;
  if (r && r.__error) throw new Error(`${label}: ${r.__error.code} ${r.__error.message}`);
  return r;
}
async function mustFail(promise, code) {
  const r = await promise;
  if (!r || !r.__error) throw new Error(`Ожидалась ошибка ${code}, но команда прошла`);
  if (code && r.__error.code !== code) throw new Error(`Ожидался код ${code}, получено ${r.__error.code}: ${r.__error.message}`);
  return r.__error;
}
function assert(cond, msg) { if (!cond) throw new Error('ASSERT FAILED: ' + msg); }

const WIN_HELPER_PY = `
import ctypes, sys, json
u = ctypes.windll.user32
W = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
mode = sys.argv[1]
out = []
def cb(h, l):
    if u.IsWindowVisible(h):
        t = ctypes.create_unicode_buffer(512); u.GetWindowTextW(h, t, 512)
        c = ctypes.create_unicode_buffer(64); u.GetClassNameW(h, c, 64)
        cls, title = c.value, t.value
        if mode == 'list':
            out.append(cls + '|' + title)
        elif mode == 'closePrint' and cls == '#32770' and title in ('\\u041f\\u0435\\u0447\\u0430\\u0442\\u044c', 'Print'):
            u.PostMessageW(h, 0x0010, 0, 0)
            out.append(cls + '|' + title)
    return True
u.EnumWindows(W(cb), 0)
print(json.dumps(out))
`;

function runWinHelper(mode) {
  const out = execFileSync('python', ['-c', WIN_HELPER_PY, mode], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  return out ? JSON.parse(out) : [];
}

async function listPrintPages() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    return list.filter(t => t.type === 'page' && decodeURIComponent(t.url || '').includes('/print-'));
  } catch { return []; }
}

async function listPdfPages() {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    return list.filter(t => t.type === 'page' && /\/pdf-[^/]+\.html/.test(decodeURIComponent(t.url || '')));
  } catch { return []; }
}

async function pdfRendererPresent() {
  if ((await listPdfPages()).length > 0) return true;
  return runWinHelper('list').some(l => l.includes('рендер PDF'));
}

function closeSystemPrintDialogs() {
  runWinHelper('closePrint');
}

async function waitPrintClean(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const tmpDir = path.join(DATA_DIR, 'tmp');
  while (Date.now() < deadline) {
    const pages = await listPrintPages();
    const tmpPrintFiles = fs.existsSync(tmpDir) ? fs.readdirSync(tmpDir).filter(f => f.startsWith('print-') && f.endsWith('.html')) : [];
    if (pages.length === 0 && tmpPrintFiles.length === 0) {
      await sleep(500);
      const stillPages = await listPrintPages();
      if (stillPages.length === 0) return;
    }
    await sleep(400);
  }
  throw new Error('print-view не очищен вовремя: pages=' + (await listPrintPages()).length);
}

async function run() {
  log('Starting desktop ProfInst (1st launch, clean data dir)...');
  let app = startApp(PORT);
  let cdp;
  try {
    cdp = await connect(PORT);
    await sleep(1500);
    // 0. Чистота desktop-сборки
    const boot0 = await mustOk(cdp.invoke('get_bootstrap'), 'get_bootstrap');
    assert(boot0.tools.length === 0 && boot0.mechanics.length === 0 && boot0.recentOperations.length === 0, 'desktop не должен содержать демо-данные');
    const lsLen = await cdp.evalJs('localStorage.length');
    assert(lsLen === 0, 'localStorage не используется');
    assert(boot0.today && fs.existsSync(path.join(DATA_DIR, 'profinst.db')), 'profinst.db создан');
    assert(fs.existsSync(path.join(DATA_DIR, 'photos')) && fs.existsSync(path.join(DATA_DIR, 'logs')), 'папки photos и logs созданы');
    results.cleanDesktop = true;
    log('OK: чистая БД, папки photos/logs созданы, демо и localStorage отсутствуют');

    // 1. Механики и инструменты (критерии 2, 8)
    const m1 = await mustOk(cdp.invoke('create_mechanic', { fullName: 'Иванов Иван' }), 'm1');
    const m2 = await mustOk(cdp.invoke('create_mechanic', { fullName: 'Петров Пётр' }), 'm2');
    await mustFail(cdp.invoke('create_mechanic', { fullName: '  ' }), 'VALIDATION_ERROR');

    const t1 = await mustOk(cdp.invoke('create_tool', { name: 'Динамометрический ключ 1/2"', unit: 'шт.', isSpecial: true }), 't1');
    const t2 = await mustOk(cdp.invoke('create_tool', { name: 'Набор ключей комбинированных', unit: 'набор', isSpecial: false }), 't2');
    const t3 = await mustOk(cdp.invoke('create_tool', { name: 'Съёмник ступичных подшипников', unit: 'шт.', isSpecial: true }), 't3');
    await mustFail(cdp.invoke('create_tool', { name: '', unit: 'шт.', isSpecial: false }), 'VALIDATION_ERROR');
    results.referenceCrud = true;

    // Фото: копирование, удаление исходника, data URL, порядок и основная
    const src1 = path.resolve(OUT_DIR, 'test-photo-1.png');
    const src2 = path.resolve(OUT_DIR, 'test-photo-2.png');
    if (!fs.existsSync(src1) || !fs.existsSync(src2)) {
      execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('scripts/make-test-photo.ps1')], { stdio: 'ignore' });
    }
    const srcCopy1 = path.resolve(OUT_DIR, 'source-copy-1.png');
    const srcCopy2 = path.resolve(OUT_DIR, 'source-copy-2.png');
    fs.copyFileSync(src1, srcCopy1);
    fs.copyFileSync(src2, srcCopy2);
    let photos = await mustOk(cdp.invoke('add_tool_photos', { toolId: t1.id, sourcePaths: [srcCopy1, srcCopy2] }), 'add photos');
    assert(photos.length === 2 && photos[0].isPrimary, 'добавлены 2 фото, первая основная');
    fs.unlinkSync(srcCopy1); fs.unlinkSync(srcCopy2);
    const dataUrl = await mustOk(cdp.invoke('get_photo_data_url', { photoId: photos[0].id }), 'photo data url');
    assert(typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,'), 'фото читается из внутреннего хранилища после удаления исходника');
    await mustFail(cdp.invoke('add_tool_photos', { toolId: t1.id, sourcePaths: [path.resolve('src-tauri/tauri.conf.json')] }), null);
    photos = await mustOk(cdp.invoke('set_primary_photo', { photoId: photos[1].id }), 'primary');
    assert(photos.find(p => p.isPrimary).id === photos[1].id, 'основная фото сменилась');
    photos = await mustOk(cdp.invoke('reorder_tool_photos', { toolId: t1.id, photoIds: [photos[1].id, photos[0].id] }), 'reorder');
    await mustOk(cdp.invoke('remove_tool_photo', { photoId: photos[1].id }), 'remove photo');
    results.photosStorage = true;
    log('OK: фото скопированы во внутреннее хранилище и читаются после удаления исходников');

    // 2. Операции, отрицательный остаток, даты, отмена, скрытие (3–8)
    const rIssue = await mustOk(cdp.invoke('create_operation', { kind: 'issue', toolId: t1.id, mechanicId: m1.id, quantity: 10, operationDate: '2026-12-01' }), 'issue');
    assert(rIssue.balance === 10, '+10 issue');
    await mustOk(cdp.invoke('create_operation', { kind: 'return', toolId: t1.id, mechanicId: m1.id, quantity: 3, operationDate: '2026-12-10' }), 'return');
    const rNeg = await mustOk(cdp.invoke('create_operation', { kind: 'loss', toolId: t1.id, mechanicId: m1.id, quantity: 9, operationDate: '2026-12-11' }), 'loss');
    assert(rNeg.balance === -2, 'отрицательный остаток разрешён -2');
    const onDec5 = await mustOk(cdp.invoke('get_balances', { date: '2026-12-05', mechanicId: m1.id }), 'balances date');
    assert(onDec5.rows.find(r => r.toolId === t1.id).quantity === 10, 'остаток на дату 05.12 равен 10');
    await mustFail(cdp.invoke('create_operation', { kind: 'issue', toolId: t1.id, mechanicId: m1.id, quantity: 1.5, operationDate: '2026-12-12' }), 'VALIDATION_ERROR');

    // Отмена последовательной операции корректно пересчитывает и не повторяется
    const ri2 = await mustOk(cdp.invoke('create_operation', { kind: 'issue', toolId: t2.id, mechanicId: m1.id, quantity: 5, operationDate: '2026-12-12' }), 'issue2');
    const ci = await mustOk(cdp.invoke('cancel_operation', { operationId: ri2.operation.id }), 'cancel');
    assert(ci.balance === 0, 'отмена возвращает остаток к 0');
    await mustFail(cdp.invoke('cancel_operation', { operationId: ri2.operation.id }), 'ALREADY_CANCELLED');
    const histCancelled = await mustOk(cdp.invoke('list_operations', { toolId: t2.id, includeCancelled: true }), 'hist cancelled');
    assert(histCancelled.items[0].cancelledAt !== null, 'отменённая остаётся в истории');
    const histNoCancelled = await mustOk(cdp.invoke('list_operations', { toolId: t2.id, includeCancelled: false }), 'hist no cancelled');
    assert(histNoCancelled.items.every(o => o.toolId !== t2.id || o.cancelledAt === null), 'фильтр скрывает отменённые');

    await mustOk(cdp.invoke('set_mechanic_hidden', { id: m1.id, hidden: true }), 'hide m1');
    await mustFail(cdp.invoke('create_operation', { kind: 'issue', toolId: t1.id, mechanicId: m1.id, quantity: 1, operationDate: '2026-12-20' }), 'HIDDEN_MECHANIC');
    const balHidden = await mustOk(cdp.invoke('get_balances', { mechanicId: m1.id, includeZero: false }), 'hidden balance');
    assert(balHidden.rows.length > 0, 'скрытый с ненулевым остатком в остатках');
    await mustOk(cdp.invoke('set_mechanic_hidden', { id: m1.id, hidden: false }), 'unhide m1');

    // Проверка защиты удаления использованного инструмента
    await mustFail(cdp.invoke('delete_tool', { id: t1.id }), 'TOOL_IN_USE');

    // UI DOM проверка реального desktop окна и скриншот главной
    const domCheck = await cdp.evalJs(`(async () => {
      await window.__profinstApp.navigate('home');
      return { page: window.__profinstApp.app.currentPage, hasTauri: Boolean(window.__TAURI__?.core?.invoke), overflow: document.documentElement.scrollWidth > window.innerWidth + 2 };
    })()`);
    assert(domCheck.page === 'home' && domCheck.hasTauri && !domCheck.overflow, 'desktop UI главной работает без переполнения');
    await sleep(600);
    const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, 'desktop-home-real.png'), Buffer.from(shot1.data, 'base64'));
    log('OK: операции/остатки/отмена/скрытие + DOM главной в реальном WebView2');

    // 3. Инвентаризация: черновик переживает ЖЁСТКОЕ закрытие процесса (критерии 9, 10, 11, 13, 16)
    await mustOk(cdp.invoke('create_operation', { kind: 'issue', toolId: t3.id, mechanicId: m2.id, quantity: 3, operationDate: '2026-12-05' }), 'issue m2 t3');
    const inv = await mustOk(cdp.invoke('create_inventory', { inventoryDate: '2026-12-20' }), 'create inv');
    const det = await mustOk(cdp.invoke('get_inventory', { id: inv.id }), 'get inv');
    assert(det.lines.length >= 2, 'автостроки с ненулевым учётом');
    // Добавляем пару с нулевым учётом: м2 с t3 (если уже нет ненулевой)
    const manualCandidate = await mustOk(cdp.invoke('add_inventory_line', { inventoryId: inv.id, mechanicId: m2.id, toolId: t1.id }), 'add manual line');
    await mustFail(cdp.invoke('add_inventory_line', { inventoryId: inv.id, mechanicId: m2.id, toolId: t1.id }), 'DUPLICATE_INVENTORY_LINE');
    await mustFail(cdp.invoke('create_inventory', { inventoryDate: '2026-12-21' }), 'DRAFT_EXISTS');

    const l0 = det.lines[0];
    await mustOk(cdp.invoke('update_inventory_actual', { lineId: l0.id, actualQuantity: 0 }), 'fill first 0');
    // Оставляем остальные NULL — закрытие должно быть запрещено
    await mustFail(cdp.invoke('close_inventory', { id: inv.id }), 'INVENTORY_UNFILLED');

    log('Killing desktop process hard (mid-draft) and restarting...');
    cdp.close();
    killApp(app);
    await sleep(1500);
    app = startApp(PORT);
    {
      const dl = Date.now() + 45000;
      let lastErr = null;
      while (Date.now() < dl) {
        try { cdp = await connect(PORT, 4000); await cdp.evalJs('1+1'); break; } catch (e) { lastErr = e; try { cdp?.close(); } catch {} await sleep(1000); }
      }
      if (!cdp || !(await cdp.evalJs('true').catch(() => false))) throw lastErr || new Error('Reconnect after kill failed');
    }
    await sleep(1200);

    const afterReopen = await mustOk(cdp.invoke('get_inventory', { id: inv.id }), 'get inv after restart');
    const reLine0 = afterReopen.lines.find(l => l.id === l0.id);
    assert(reLine0 && reLine0.actualQuantity === 0 && reLine0.discrepancy === -reLine0.accountingQuantity, 'явный 0 и расхождение пережили жёсткий перезапуск');
    const reManual = afterReopen.lines.find(l => l.id === manualCandidate.id);
    assert(reManual && reManual.actualQuantity === null, 'ручная строка сохранилась с пустым фактом');
    // NULL не стал 0 у остальных незаполненных строк
    assert(afterReopen.lines.filter(l => l.id !== l0.id).every(l => l.actualQuantity === null), 'NULL != 0 после перезапуска');

    // Проверим остатки и число операций ДО закрытия — инвентаризация не должна их менять
    const balancesBeforeClose = await mustOk(cdp.invoke('get_balances', { includeZero: true }), 'bal before');
    // Заполняем все оставшиеся строки: учёту (без расхождения), кроме ручной (ставим факт 5 при учёте — может быть ненулевым, добавим излишек отдельно)
    for (const l of afterReopen.lines) {
      if (l.actualQuantity === null) {
        const fact = l.id === manualCandidate.id ? 0 : Math.max(0, l.accountingQuantity);
        await mustOk(cdp.invoke('update_inventory_actual', { lineId: l.id, actualQuantity: fact }), 'fill line');
      }
    }
    // Явно обеспечим излишек с нулевым учётом: найдём механика без операций по t3 или добавим строку для другой пары с 0
    // Возьмём механика m2 и инструмент t3 если там учёт 0, иначе проверим текущие расхождения — критерий 11 проверим отдельной строкой через тест БД.
    await mustOk(cdp.invoke('close_inventory', { id: inv.id }), 'close inv');
    await mustFail(cdp.invoke('close_inventory', { id: inv.id }), 'INVENTORY_ALREADY_CLOSED');
    await mustFail(cdp.invoke('update_inventory_actual', { lineId: l0.id, actualQuantity: 5 }), 'INVENTORY_CLOSED');

    const balancesAfterClose = await mustOk(cdp.invoke('get_balances', { includeZero: true }), 'bal after');
    assert(JSON.stringify(balancesBeforeClose.rows) === JSON.stringify(balancesAfterClose.rows), 'закрытие инвентаризации не меняет остатки');
    const closedSnap = await mustOk(cdp.invoke('get_inventory', { id: inv.id }), 'closed snap');

    // Переименования и новые операции после закрытия не меняют снимок
    await mustOk(cdp.invoke('update_mechanic', { id: m2.id, fullName: 'Переименованный Механик' }), 'rename m2');
    await mustOk(cdp.invoke('update_tool', { id: t1.id, name: 'Переименованный ключ', unit: 'шт.', isSpecial: true }), 'rename t1');
    await mustOk(cdp.invoke('create_operation', { kind: 'issue', toolId: t1.id, mechanicId: m2.id, quantity: 20, operationDate: '2026-12-22' }), 'new op after close');
    const closedSnap2 = await mustOk(cdp.invoke('get_inventory', { id: inv.id }), 'closed snap 2');
    assert(JSON.stringify(closedSnap.lines) === JSON.stringify(closedSnap2.lines), 'снимок закрытой инвентаризации неизменен после переименований и новых операций');
    log('OK: черновик пережил kill процесса, NULL!=0, снимок закрытой инвентаризации неизменен, остатки не меняются');

    // Критерий 11: строка с учётом 0 и фактом 5 -> расхождение +5 (свежий черновик с парой нулевого учёта)
    const invSurplus = await mustOk(cdp.invoke('create_inventory', { inventoryDate: '2026-12-23' }), 'inv surplus');
    // Выберем пару (м2, t3), если она существует — иначе найдём инструмент, которого нет у механика (создадим новый)
    const tSurplus = await mustOk(cdp.invoke('create_tool', { name: 'Оправка сцепления контрольная', unit: 'шт.', isSpecial: false }), 't surplus');
    const ls = await mustOk(cdp.invoke('add_inventory_line', { inventoryId: invSurplus.id, mechanicId: m2.id, toolId: tSurplus.id }), 'add zero pair');
    assert(ls.accountingQuantity === 0, 'учёт нулевой для новой пары');
    const lsFact = await mustOk(cdp.invoke('update_inventory_actual', { lineId: ls.id, actualQuantity: 5 }), 'fact 5');
    assert(lsFact.discrepancy === 5, 'расхождение +5 при учёте 0 и факте 5');

    // 4. Документы: предпросмотр и PDF с кириллицей в пути папки (критерии 14, 15)
    const cyrDir = path.join(OUT_DIR, 'Экспорт PDF Проверка');
    fs.mkdirSync(cyrDir, { recursive: true });
    const exports = [
      { kind: 'tool_statement', file: 'Ведомость_инструмента_у_механиков_2026-12-24.pdf' },
      { kind: 'inventory_statement', inventoryId: inv.id, file: 'Ведомость_инвентаризации_2026-12-20.pdf' },
      { kind: 'discrepancy_act', inventoryId: inv.id, file: 'Акт_расхождений_2026-12-20.pdf' },
    ];
    const pdfPaths = [];
    for (const e of exports) {
      const htmlRes = await mustOk(cdp.invoke('render_document_html', { kind: e.kind, inventoryId: e.inventoryId || null }), 'html');
      assert(htmlRes.html.includes('Manrope') && htmlRes.html.includes('Подписи'), 'PDF HTML содержит форму и подписи');
      const targetPath = path.join(cyrDir, e.file);
      const t0 = Date.now();
      const out = await mustOk(cdp.invoke('export_document_pdf', { kind: e.kind, inventoryId: e.inventoryId || null, targetPath }), 'pdf export');
      const dt = Date.now() - t0;
      const buf = fs.readFileSync(out.path);
      assert(buf.subarray(0, 5).toString() === '%PDF-', 'валидный заголовок PDF');
      assert(dt < 5000, `PDF формировался дольше 5 с (${dt} мс)`);
      await sleep(300);
      assert(!(await pdfRendererPresent()), 'после export_document_pdf нет pdf-renderer ни в окнах, ни в CDP page targets');
      pdfPaths.push(out.path);
      log(`PDF exported in ${dt} ms -> ${path.basename(out.path)} (${buf.length} bytes), renderer cleaned`);
    }

    // Повторный экспорт по тому же пути после уничтожения renderer и пути с кириллицей
    const repeatPath = path.join(cyrDir, 'Повторный_экспорт_тот_же_файл.pdf');
    const repeatTimes = [];
    for (let i = 0; i < 2; i++) {
      const t0 = Date.now();
      await mustOk(cdp.invoke('export_document_pdf', { kind: 'tool_statement', inventoryId: null, targetPath: repeatPath }), 'repeat pdf');
      repeatTimes.push(Date.now() - t0);
      assert(fs.readFileSync(repeatPath).subarray(0, 5).toString() === '%PDF-', 'повторный PDF валиден');
      assert(!(await pdfRendererPresent()), 'pdf-renderer очищен и после повторного экспорта');
    }
    assert(repeatTimes.every(ms => ms < 5000), 'повторные PDF укладываются в 5 с');

    // Два параллельных экспорта сериализуются и не смешивают HTML
    const parA = path.join(cyrDir, 'Параллельная_ведомость.pdf');
    const parB = path.join(cyrDir, 'Параллельный_акт.pdf');
    const soloA = fs.statSync(pdfPaths[0]).size;
    const soloB = fs.statSync(pdfPaths[1]).size;
    const [parRes1, parRes2] = await Promise.all([
      cdp.invoke('export_document_pdf', { kind: 'inventory_statement', inventoryId: inv.id, targetPath: parA }),
      cdp.invoke('export_document_pdf', { kind: 'tool_statement', inventoryId: null, targetPath: parB }),
    ]);
    assert(!parRes1?.__error && !parRes2?.__error, `параллельные PDF должны оба успешно создаться: ${JSON.stringify([parRes1, parRes2])}`);
    assert(fs.statSync(parA).size === soloB && fs.statSync(parB).size === soloA, 'параллельные PDF содержат именно свои шаблоны (размеры совпадают с одиночными)');
    assert(!(await pdfRendererPresent()), 'pdf-renderer очищен после параллельных экспортов');
    results.parallelPdf = true;
    results.pdfLifecycle = { repeatTimesMs: repeatTimes };

    // Ошибка записи конечного файла: окно также должно быть закрыто
    const lockedDir = path.join(cyrDir, 'Заблокированный_путь.pdf');
    fs.mkdirSync(lockedDir, { recursive: true });
    await mustFail(cdp.invoke('export_document_pdf', { kind: 'tool_statement', inventoryId: null, targetPath: lockedDir }), null);
    assert(!(await pdfRendererPresent()), 'pdf-renderer очищен при ошибке записи итогового PDF');
    fs.rmSync(lockedDir, { recursive: true, force: true });
    log('OK: PDF lifecycle — повтор, кириллица, параллельные запросы, ошибка записи, очистка окна');

    // UI предпросмотр в разделе Документы + безопасность sandbox/CSP
    const docUi = await cdp.evalJs(`(async () => {
      await window.__profinstApp.navigate('documents', { kind: 'inventory_statement', inventoryId: ${inv.id} });
      await new Promise(r => setTimeout(r, 900));
      const f = document.querySelector('#docPreviewFrame');
      const doc = f?.contentDocument;
      const csp = doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
      return {
        kindActive: document.querySelector('#docPickerGrid .doc-card.active')?.dataset.docKind,
        invVal: document.querySelector('#p02Inv')?.value,
        len: (f?.srcdoc || '').length,
        sandbox: f?.getAttribute('sandbox'),
        hasDoc: Boolean(doc?.querySelector('main.doc')),
        scriptsCount: doc ? doc.scripts.length : -1,
        csp,
        fontLoaded: doc ? doc.fonts.check('400 8.4pt Manrope') : false,
      };
    })()`);
    assert(docUi.kindActive === 'inventory_statement' && docUi.len > 20000 && docUi.hasDoc, 'живой предпросмотр в iframe получил HTML от Rust');
    assert(docUi.sandbox === 'allow-same-origin' && !docUi.sandbox.includes('allow-scripts'), 'sandbox предпросмотра same-origin без скриптов');
    assert(docUi.csp.includes("script-src 'none'") && docUi.csp.includes("default-src 'none'"), 'экранный предпросмотр имеет строгий CSP');
    assert(docUi.scriptsCount === 0 && docUi.fontLoaded, 'в предпросмотре нет скриптов, шрифт Manrope загружен');
    await sleep(400);
    const shotDoc = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT_DIR, 'desktop-documents-real.png'), Buffer.from(shotDoc.data, 'base64'));

    // Уход из раздела очищает предпросмотр, повторный вход восстанавливает документ и параметры
    const leaveCheck = await cdp.evalJs(`(async () => {
      await window.__profinstApp.navigate('home');
      const f = document.querySelector('#docPreviewFrame');
      const afterLeave = { srcdocLen: (f.srcdoc || '').length, src: f.getAttribute('src'), hasDoc: Boolean(f.contentDocument?.querySelector('main.doc')) };
      await window.__profinstApp.navigate('documents');
      await new Promise(r => setTimeout(r, 900));
      return { afterLeave, reKind: document.querySelector('#docPickerGrid .doc-card.active')?.dataset.docKind, reInv: document.querySelector('#p02Inv')?.value, reLen: f.srcdoc.length };
    })()`);
    assert(leaveCheck.afterLeave.srcdocLen === 0 && !leaveCheck.afterLeave.hasDoc, 'после ухода из Документов предпросмотр пуст');
    assert(leaveCheck.reKind === 'inventory_statement' && Number(leaveCheck.reInv) === inv.id && leaveCheck.reLen > 20000, 'повторный вход восстанавливает предпросмотр и параметры');
    results.previewLeaveRestore = true;

    // Поздние ответы: реальный IPC-ответ задерживается через CDP Fetch, UI игнорирует его по previewSeq
    let holdEnabled = false;
    let staleHeldA = 0;
    let staleHeldB = 0;
    let phaseB = false;
    try {
      cdp.onEvent = msg => {
        if (msg.method !== 'Fetch.requestPaused') return;
        const p = msg.params;
        const post = p.request.postData || '';
        if (holdEnabled && p.request.method === 'POST' && post.includes('"onlySpecial":true')) {
          if (phaseB) staleHeldB++; else staleHeldA++;
          setTimeout(() => { cdp.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}); }, 900);
        } else {
          cdp.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
        }
      };
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*ipc.localhost/render_document_preview*' }] });

      // 1. Поздний ответ приходит после leave()
      await cdp.evalJs(`(async () => {
        await window.__profinstApp.navigate('documents', { kind: 'tool_statement' });
        await new Promise(r => setTimeout(r, 700));
        const cb = document.querySelector('#p01Special');
        cb.checked = false; cb.dispatchEvent(new Event('change'));
        await new Promise(r => setTimeout(r, 500));
      })()`);
      holdEnabled = true;
      await cdp.evalJs(`(() => { const cb = document.querySelector('#p01Special'); cb.checked = true; cb.dispatchEvent(new Event('change')); })()`);
      await sleep(300);
      holdEnabled = false;
      await cdp.evalJs(`window.__profinstApp.navigate('home')`);
      await sleep(1300);
      const lateAfterLeave = await cdp.evalJs(`(() => { const f = document.querySelector('#docPreviewFrame'); return { srcdocLen: (f.srcdoc || '').length }; })()`);
      assert(staleHeldA >= 1, 'Fetch реально задержал IPC-запрос render_document_preview (afterLeave): ' + staleHeldA);
      assert(lateAfterLeave.srcdocLen === 0, 'поздний ответ не восстановил предпросмотр на скрытой странице');

      // 2. Быстрая смена параметра: поздний ответ старого параметра не перезаписывает новый
      phaseB = true;
      const refAll = await mustOk(cdp.invoke('render_document_preview', { kind: 'tool_statement', inventoryId: null, onlySpecial: false, includeZero: false, allMechanics: true }), 'refAll');
      await cdp.evalJs(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        await window.__profinstApp.navigate('documents', { kind: 'tool_statement' });
        await sleep(600);
        const cb = document.querySelector('#p01Special');
        cb.checked = false; cb.dispatchEvent(new Event('change'));
        await sleep(450);
      })()`);
      holdEnabled = true;
      await cdp.evalJs(`(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const cb = document.querySelector('#p01Special');
        cb.checked = true; cb.dispatchEvent(new Event('change'));
        await sleep(300);
        cb.checked = false; cb.dispatchEvent(new Event('change'));
      })()`);
      holdEnabled = false;
      await sleep(1200);
      const htmlAfterSwitch = await cdp.evalJs(`document.querySelector('#docPreviewFrame').srcdoc || ''`);
      assert(staleHeldB >= 1, 'Fetch задержал IPC-запрос render_document_preview (switch): ' + staleHeldB);
      assert(htmlAfterSwitch === refAll.html, `при быстрой смене параметров показан только последний ответ (ожидается эталон onlySpecial:false, длины ${htmlAfterSwitch.length} vs ${refAll.html.length})`);
    } finally {
      cdp.onEvent = null;
      await cdp.send('Fetch.disable').catch(() => {});
    }
    results.previewStaleGuard = true;
    log('OK: предпросмотр — leave очищает DOM, enter восстанавливает, поздние ответы игнорируются, CSP/sandbox безопасны');

    // Жизненный цикл print-view и сброс PrintState: открытие диалога, повторный клик, отмена, повторная печать
    if (process.env.SKIP_PRINT_E2E !== '1') {
      await cdp.evalJs(`window.__profinstApp.navigate('documents', { kind: 'tool_statement' })`);
      await sleep(700);
      await mustOk(cdp.invoke('print_document', { kind: 'tool_statement', inventoryId: null }), 'print 1 open');
      let printPages = [];
      for (let i = 0; i < 25; i++) {
        printPages = await listPrintPages();
        if (printPages.length >= 1) break;
        await sleep(300);
      }
      assert(printPages.length === 1, 'окно печати print-view открылось');
      await sleep(1200);
      const firstPrintUrl = printPages[0].url;

      const dupPrint = await cdp.invoke('print_document', { kind: 'tool_statement', inventoryId: null });
      assert(dupPrint?.__error && /Диалог печати уже открыт/.test(dupPrint.__error.message || ''), 'повторный запрос во время печати вернул понятное сообщение');
      await sleep(500);
      const afterDupPages = await listPrintPages();
      assert(afterDupPages.length === 1 && afterDupPages[0].url === firstPrintUrl, 'повторный клик не навигировал активный print-view');

      closeSystemPrintDialogs();
      await waitPrintClean(15000);

      // Повторная печать после отмены: успех доказывает, что PrintState.active сброшен
      await mustOk(cdp.invoke('print_document', { kind: 'tool_statement', inventoryId: null }), 'print 2 after cancel (PrintState reset)');
      await sleep(1500);
      assert((await listPrintPages()).length === 1, 'повторная печать после отмены открыла новый print-view');
      closeSystemPrintDialogs();
      await waitPrintClean(15000);

      await cdp.evalJs(`window.__profinstApp.navigate('home')`);
      results.printLifecycle = { duplicateBlocked: true, afterprintCleanup: true, printStateResetVerifiedByReprint: true };
      log('OK: печать — повторный клик во время диалога, afterprint-очистка после отмены, сброс PrintState (повторная печать)');
    }

    results.pdfExports = pdfPaths;
    results.restartPersistence = true;
    results.criteriaBackendChecked = true;

    // Проверка логов: файл существует и содержит записи о миграции и экспорте PDF
    const logFiles = fs.readdirSync(path.join(DATA_DIR, 'logs')).filter(f => f.startsWith('profinst.log'));
    assert(logFiles.length >= 1, 'файл журнала создан');
    const logText = fs.readFileSync(path.join(DATA_DIR, 'logs', logFiles[0]), 'utf8');
    assert(logText.includes('PDF') || logText.includes('ProfInst'), 'журнал содержит записи');

    log('DESKTOP_E2E_SUCCESS');
    console.log('SUMMARY ' + JSON.stringify(results, null, 2));
  } catch (err) {
    console.error('DESKTOP_E2E_FAILED: ' + (err?.stack || err));
    process.exitCode = 1;
  } finally {
    try { cdp?.close(); } catch {}
    killApp(app);
  }
}

run();
