// Демо-адаптер для просмотра визуала в обычном браузере (без Tauri).
// Состояние живёт только в памяти вкладки и НИКОГДА не используется в desktop-сборке.
// В приложении Tauri все вызовы уходят напрямую в Rust-команды SQLite.

const pad = n => String(n).padStart(2, '0');
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function nowIso() {
  const d = new Date();
  return `${todayIso()}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function err(code, message, details = null) {
  const e = new Error(message);
  e.code = code;
  e.message = message;
  e.details = details;
  return e;
}
function norm(s) { return String(s || '').toLowerCase().replaceAll('ё', 'е'); }
function fmtDate(iso) { return iso && iso.length >= 10 ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso; }
function fmtNum(n) { return n < 0 ? `−${Math.abs(n)}` : String(n); }

const state = {
  seq: 1,
  mechanics: [],
  tools: [],
  photos: [],
  operations: [],
  inventories: [],
  inventoryLines: [],
  photoData: new Map(),
};

function id() { return state.seq++; }
function addMech(name, hidden = false) {
  const m = { id: id(), fullName: name, isHidden: hidden, createdAt: nowIso(), updatedAt: nowIso() };
  state.mechanics.push(m);
  return m;
}
function addTool(name, unit, special = false) {
  const t = { id: id(), name, unit, isSpecial: special, createdAt: nowIso(), updatedAt: nowIso() };
  state.tools.push(t);
  return t;
}
function addOp(kind, toolId, mechanicId, quantity, date) {
  const t = state.tools.find(x => x.id === Number(toolId));
  const m = state.mechanics.find(x => x.id === Number(mechanicId));
  const op = {
    id: id(), toolId: Number(toolId), mechanicId: Number(mechanicId), kind, quantity: Number(quantity),
    signedQuantity: kind === 'issue' ? Number(quantity) : -Number(quantity), operationDate: date,
    createdAt: nowIso(), cancelledAt: null, cancellationNote: null, comment: null,
    toolName: t?.name || '', unit: t?.unit || '', isSpecial: Boolean(t?.isSpecial),
    mechanicFullName: m?.fullName || '', mechanicHidden: Boolean(m?.isHidden),
  };
  state.operations.push(op);
  return op;
}

if (typeof window !== 'undefined' && !window.__TAURI__) {
  const m1 = addMech('Иван Петров'), m2 = addMech('Алексей Смирнов'), m3 = addMech('Денис Волков'), m4 = addMech('Максим Орлов');
  const t1 = addTool('Динамометрический ключ 1/2"', 'шт.', true), t2 = addTool('Набор комбинированных ключей', 'набор');
  const t3 = addTool('Съёмник ступичных подшипников', 'шт.', true), t4 = addTool('Головка торцевая ударная 17 мм', 'шт.');
  addOp('issue', t1.id, m1.id, 6, todayIso());
  addOp('issue', t1.id, m2.id, 4, todayIso());
  addOp('issue', t2.id, m1.id, 12, todayIso());
  addOp('issue', t2.id, m2.id, 8, todayIso());
  addOp('issue', t3.id, m1.id, 1, todayIso());
  addOp('return', t3.id, m2.id, 1, todayIso());
  addOp('issue', t4.id, m1.id, 8, todayIso());
  addOp('issue', t4.id, m2.id, 4, todayIso());
  void m3; void m4;
}

function enrichTools(tools) {
  return tools.map(t => {
    const pairs = new Map();
    for (const o of state.operations) {
      if (o.toolId !== t.id || o.cancelledAt) continue;
      pairs.set(o.mechanicId, (pairs.get(o.mechanicId) || 0) + (o.kind === 'issue' ? o.quantity : -o.quantity));
    }
    let total = 0, nonzero = 0, neg = 0;
    for (const q of pairs.values()) {
      total += q;
      if (q !== 0) nonzero++;
      if (q < 0) neg++;
    }
    const photos = state.photos.filter(p => p.toolId === t.id).sort((a, b) => a.sortOrder - b.sortOrder).map(p => ({ ...p }));
    return { ...t, photos, totalQuantity: total, nonzeroCount: nonzero, negativeCount: neg, inUse: state.operations.some(o => o.toolId === t.id) || state.inventoryLines.some(l => l.toolId === t.id) };
  });
}

function pairBalance(toolId, mechanicId, date = null) {
  let sum = 0;
  for (const o of state.operations) {
    if (o.toolId !== toolId || o.mechanicId !== mechanicId || o.cancelledAt) continue;
    if (date && o.operationDate > date) continue;
    sum += o.kind === 'issue' ? o.quantity : -o.quantity;
  }
  return sum;
}

function publicOp(o) {
  const m = state.mechanics.find(x => x.id === o.mechanicId);
  const t = state.tools.find(x => x.id === o.toolId);
  return { ...o, mechanicHidden: Boolean(m?.isHidden), toolName: t?.name || o.toolName, unit: t?.unit || o.unit };
}

function invSummary(lines) {
  const total = lines.length;
  const filled = lines.filter(l => l.actualQuantity !== null).length;
  const shortageCount = lines.filter(l => l.discrepancy !== null && l.discrepancy < 0).length;
  const surplusCount = lines.filter(l => l.discrepancy !== null && l.discrepancy > 0).length;
  return { total, filled, remaining: total - filled, shortageCount, surplusCount, discrepancyCount: shortageCount + surplusCount };
}

function invDetail(inv) {
  const lines = state.inventoryLines.filter(l => l.inventoryId === inv.id).map(l => {
    if (inv.status === 'draft') {
      const t = state.tools.find(x => x.id === l.toolId);
      const m = state.mechanics.find(x => x.id === l.mechanicId);
      return { ...l, toolName: t?.name || l.toolName, unit: t?.unit || l.unit, isSpecial: t ? t.isSpecial : l.isSpecial, mechanicFullName: m?.fullName || l.mechanicFullName };
    }
    return { ...l };
  });
  return { inventory: { ...inv, lineCount: lines.length, filledCount: lines.filter(l => l.actualQuantity !== null).length }, lines, summary: invSummary(lines) };
}

function unitTotalsFromRows(rows, field = 'quantity') {
  const m = new Map();
  for (const r of rows) {
    const v = r[field];
    if (v === null || v === undefined) continue;
    m.set(r.unit, (m.get(r.unit) || 0) + v);
  }
  return [...m.entries()].sort().map(([unit, quantity]) => ({ unit, quantity }));
}

function buildDocHtml(params) {
  const kind = params.kind;
  const genDate = fmtDate(todayIso());
  const title = kind === 'inventory_statement' ? 'Ведомость инвентаризации' : kind === 'discrepancy_act' ? 'Акт расхождений' : 'Ведомость инструмента у механиков';
  let inner = `<div class="topline"><div class="brand"><span class="brand-mark"></span>ProfInst</div><div class="form-code">Печатная форма · ${kind === 'inventory_statement' ? '02' : kind === 'discrepancy_act' ? '03' : '01'}</div></div><h1 style="font-size:20pt;margin:5mm 0 2mm">${title}</h1><p style="margin:0 0 4mm;color:#647189">Демонстрационный HTML для браузерного режима</p>`;
  if (kind === 'tool_statement') {
    const rows = calcBalances(params).rows.filter(r => (!params.onlySpecial || r.isSpecial));
    const groups = new Map();
    for (const r of rows) { if (!groups.has(r.mechanicFullName)) groups.set(r.mechanicFullName, []); groups.get(r.mechanicFullName).push(r); }
    inner += `<p>Дата формирования: ${genDate}</p><table><thead><tr><th>Наименование</th><th>Ед.</th><th>Количество</th></tr></thead>`;
    for (const [name, list] of groups) {
      inner += `<tbody><tr><td colspan="3"><b>${name}</b></td></tr>${list.map(r => `<tr><td>${r.toolName}</td><td>${r.unit}</td><td class="num">${fmtNum(r.quantity)}</td></tr>`).join('')}</tbody>`;
    }
    inner += `</table><p><b>Итоги:</b> ${unitTotalsFromRows(rows).map(t => `${fmtNum(t.quantity)} ${t.unit}`).join(' · ') || '—'}</p>`;
  } else {
    const inv = state.inventories.find(i => i.id === Number(params.inventoryId));
    if (!inv) throw err('VALIDATION_ERROR', 'Выберите инвентаризацию.');
    const d = invDetail(inv);
    if (inv.status === 'draft') inner += `<p style="padding:8px;border:1px dashed #0b5bd3;color:#0b5bd3"><b>${kind === 'discrepancy_act' ? 'Предварительные данные, инвентаризация не закрыта' : 'Черновик, не закрыта'}</b></p>`;
    const lines = kind === 'discrepancy_act' ? d.lines.filter(l => l.discrepancy && (!params.mechanicId || params.allMechanics || l.mechanicId === Number(params.mechanicId))) : d.lines;
    if (kind === 'discrepancy_act' && !lines.length) {
      inner += `<div style="padding:24px;border-top:1px solid #172033;border-bottom:1px solid #172033;text-align:center;font-weight:700">Расхождений между учётным и фактическим количеством не выявлено</div>`;
    } else {
      inner += `<table><thead><tr><th>Механик</th><th>Инструмент</th><th>Учёт</th><th>Факт</th><th>±</th></tr></thead><tbody>${lines.map(l => `<tr><td>${l.mechanicFullName}</td><td>${l.toolName}</td><td>${fmtNum(l.accountingQuantity)}</td><td>${l.actualQuantity === null ? '—' : fmtNum(l.actualQuantity)}</td><td>${l.discrepancy === null ? '—' : (l.discrepancy > 0 ? '+' : '') + fmtNum(l.discrepancy)}</td></tr>`).join('')}</tbody></table>`;
    }
  }
  inner += `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #d9e1ee;display:flex;gap:40px"><span>Составил ______________</span><span>Проверил ______________</span></div>`;
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:Arial,sans-serif;padding:28px;color:#172033}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #d9e1ee;padding:7px;text-align:left;font-size:12px}.num{text-align:right}thead th{background:#f1f5fc}</style></head><body>${inner}</body></html>`;
  const prefix = kind === 'inventory_statement' ? 'Ведомость_инвентаризации' : kind === 'discrepancy_act' ? 'Акт_расхождений' : 'Ведомость_инструмента_у_механиков';
  return { html, fileName: `${prefix}_${todayIso()}.pdf`, title, draftWarning: false };
}

function calcBalances(p = {}) {
  const date = p.date || null;
  const includeZero = Boolean(p.includeZero);
  const onlyNegative = Boolean(p.onlyNegative);
  const mechFilter = p.mechanicId ? Number(p.mechanicId) : null;
  const toolFilter = p.toolId ? Number(p.toolId) : null;
  const q = norm(p.search || '');
  const rows = [];
  for (const m of state.mechanics) {
    if (mechFilter && m.id !== mechFilter) continue;
    for (const t of state.tools) {
      if (toolFilter && t.id !== toolFilter) continue;
      const qty = pairBalance(t.id, m.id, date);
      if (m.isHidden && qty === 0 && !mechFilter) continue;
      if (!includeZero && qty === 0) continue;
      if (onlyNegative && qty >= 0) continue;
      if (q && !norm(t.name).includes(q) && !norm(m.fullName).includes(q)) continue;
      rows.push({ toolId: t.id, toolName: t.name, unit: t.unit, isSpecial: t.isSpecial, mechanicId: m.id, mechanicFullName: m.fullName, mechanicHidden: m.isHidden, quantity: qty });
    }
  }
  return { rows, unitTotals: unitTotalsFromRows(rows), negativeCount: rows.filter(r => r.quantity < 0).length, nonzeroCount: rows.filter(r => r.quantity !== 0).length };
}

export async function demoInvoke(command, p = {}) {
  await new Promise(r => setTimeout(r, 20));
  switch (command) {
    case 'get_bootstrap': {
      const allTools = enrichTools(state.tools);
      const allM = [...state.mechanics].sort((a, b) => Number(a.isHidden) - Number(b.isHidden) || a.fullName.localeCompare(b.fullName, 'ru'));
      const bal = calcBalances();
      const openDrafts = state.inventories.filter(i => i.status === 'draft').map(i => ({ ...i }));
      const dp = openDrafts[0] ? (() => { const d = invDetail(openDrafts[0]); const s = d.summary; return { id: openDrafts[0].id, inventoryDate: openDrafts[0].inventory_date || openDrafts[0].inventoryDate, filled: s.filled, total: s.total, percent: s.total ? Math.round(s.filled * 100 / s.total) : 0 }; })() : null;
      return {
        tools: allTools, mechanics: allM.filter(m => !m.isHidden), hiddenMechanics: allM.filter(m => m.isHidden),
        balances: bal.rows, recentOperations: state.operations.filter(o => !o.cancelledAt).slice(-8).reverse().map(publicOp),
        stats: { onHandsTotal: bal.rows.filter(r => r.quantity > 0).reduce((s, r) => s + r.quantity, 0), monthOpsCount: state.operations.filter(o => !o.cancelledAt).length, weekOpsCount: state.operations.filter(o => !o.cancelledAt).length, negativeCount: bal.negativeCount, monthLabel: 'ТЕКУЩИЙ МЕСЯЦ', draftProgress: dp },
        openDraftCount: openDrafts.length, openDrafts: openDrafts.map(normalizeInvOut), today: todayIso(),
      };
    }
    case 'list_mechanics': return state.mechanics.filter(m => p.includeHidden || !m.isHidden).map(m => ({ ...m }));
    case 'create_mechanic': {
      const name = String(p.fullName || '').trim();
      if (!name) throw err('VALIDATION_ERROR', 'Укажите ФИО механика — поле не должно быть пустым.');
      return addMech(name);
    }
    case 'update_mechanic': {
      const m = state.mechanics.find(x => x.id === Number(p.id));
      if (!m) throw err('NOT_FOUND', 'Механик не найден.');
      const name = String(p.fullName || '').trim();
      if (!name) throw err('VALIDATION_ERROR', 'Укажите ФИО механика.');
      m.fullName = name; m.updatedAt = nowIso();
      return { ...m };
    }
    case 'set_mechanic_hidden': {
      const m = state.mechanics.find(x => x.id === Number(p.id));
      if (!m) throw err('NOT_FOUND', 'Механик не найден.');
      m.isHidden = Boolean(p.hidden);
      return { ...m };
    }
    case 'list_tools': {
      const q = norm(p.search || '');
      return enrichTools(state.tools).filter(t => (!q || norm(t.name).includes(q)) && (p.kindFilter === 'special' ? t.isSpecial : p.kindFilter === 'regular' ? !t.isSpecial : true));
    }
    case 'create_tool': {
      const name = String(p.name || '').trim(), unit = String(p.unit || '').trim();
      if (!name) throw err('VALIDATION_ERROR', 'Укажите название инструмента.');
      if (!unit) throw err('VALIDATION_ERROR', 'Укажите единицу измерения.');
      return enrichTools([addTool(name, unit, p.isSpecial)])[0];
    }
    case 'update_tool': {
      const t = state.tools.find(x => x.id === Number(p.id));
      if (!t) throw err('NOT_FOUND', 'Инструмент не найден.');
      if (!String(p.name || '').trim() || !String(p.unit || '').trim()) throw err('VALIDATION_ERROR', 'Заполните название и единицу измерения.');
      Object.assign(t, { name: p.name.trim(), unit: p.unit.trim(), isSpecial: Boolean(p.isSpecial) });
      return enrichTools([t])[0];
    }
    case 'delete_tool': {
      const tid = Number(p.id);
      if (state.operations.some(o => o.toolId === tid) || state.inventoryLines.some(l => l.toolId === tid)) throw err('TOOL_IN_USE', 'Инструмент используется в операциях или инвентаризациях, физическое удаление запрещено');
      state.tools = state.tools.filter(t => t.id !== tid);
      state.photos = state.photos.filter(ph => ph.toolId !== tid);
      return null;
    }
    case 'add_tool_photos': {
      // В браузерном демо-адаптере стандартный системный диалог недоступен — добавляем метку-уведомление.
      throw err('VALIDATION_ERROR', 'Выбор файлов фотографий работает в desktop-окне ProfInst (Tauri).');
    }
    case 'remove_tool_photo': {
      state.photos = state.photos.filter(ph => ph.id !== Number(p.photoId));
      return null;
    }
    case 'set_primary_photo': {
      const ph = state.photos.find(x => x.id === Number(p.photoId));
      state.photos.forEach(x => { x.isPrimary = x.toolId === ph?.toolId && x.id === ph.id; });
      return state.photos.filter(x => x.toolId === ph?.toolId);
    }
    case 'reorder_tool_photos': {
      const ids = p.photoIds || [];
      ids.forEach((idVal, idx) => { const ph = state.photos.find(x => x.id === Number(idVal)); if (ph) ph.sortOrder = idx; });
      return state.photos.filter(x => x.toolId === Number(p.toolId)).sort((a, b) => a.sortOrder - b.sortOrder);
    }
    case 'get_photo_data_url': return state.photoData.get(Number(p.photoId)) || null;
    case 'create_operation': {
      const qty = Number(p.quantity);
      if (!Number.isInteger(qty) || qty <= 0) throw err('VALIDATION_ERROR', 'Количество операции должно быть целым числом больше 0.');
      const m = state.mechanics.find(x => x.id === Number(p.mechanicId));
      if (!m || m.isHidden) throw err('HIDDEN_MECHANIC', 'Скрытый механик недоступен для новой операции.');
      const t = state.tools.find(x => x.id === Number(p.toolId));
      if (!t) throw err('VALIDATION_ERROR', 'Инструмент не найден.');
      const op = addOp(p.kind, t.id, m.id, qty, p.operationDate || todayIso());
      return { operation: publicOp(op), balance: pairBalance(t.id, m.id) };
    }
    case 'cancel_operation': {
      const op = state.operations.find(x => x.id === Number(p.operationId));
      if (!op) throw err('NOT_FOUND', 'Операция не найдена.');
      if (op.cancelledAt) throw err('ALREADY_CANCELLED', 'Операция уже отменена');
      op.cancelledAt = nowIso();
      return { operation: publicOp(op), balance: pairBalance(op.toolId, op.mechanicId) };
    }
    case 'list_operations': {
      const q = norm(p.search || '');
      const kinds = p.kinds?.length ? p.kinds : null;
      const items = state.operations.filter(o =>
        (p.includeCancelled !== false || !o.cancelledAt) &&
        (!kinds || kinds.includes(o.kind)) &&
        (!p.mechanicId || o.mechanicId === Number(p.mechanicId)) &&
        (!p.toolId || o.toolId === Number(p.toolId)) &&
        (!p.dateFrom || o.operationDate >= p.dateFrom) &&
        (!p.dateTo || o.operationDate <= p.dateTo) &&
        (!q || norm(o.toolName).includes(q) || norm(o.mechanicFullName).includes(q))
      ).map(publicOp).reverse();
      return { items: items.slice(Number(p.offset || 0), Number(p.limit || 500)), total: items.length };
    }
    case 'get_balances': return calcBalances(p);
    case 'list_inventories': {
      let list = state.inventories;
      if (p.status === 'draft' || p.status === 'closed') list = list.filter(i => i.status === p.status);
      return list.map(normalizeInvOut);
    }
    case 'create_inventory': {
      const date = p.inventoryDate || todayIso();
      const drafts = state.inventories.filter(i => i.status === 'draft');
      if (drafts.length && !p.allowMultipleDrafts) {
        throw err('DRAFT_EXISTS', `У вас уже есть незакрытый черновик от ${fmtDate(drafts[0].inventoryDate)}. Откройте его или создайте дополнительный.`, { drafts: drafts.map(normalizeInvOut) });
      }
      const inv = { id: id(), inventoryDate: date, status: 'draft', accountingAsOf: nowIso(), createdAt: nowIso(), updatedAt: nowIso(), closedAt: null, lineCount: 0, filledCount: 0 };
      state.inventories.unshift(inv);
      for (const m of state.mechanics) {
        for (const t of state.tools) {
          const acc = pairBalance(t.id, m.id, date);
          if (acc !== 0) insertInvLine(inv.id, m.id, t.id, acc, false);
        }
      }
      return normalizeInvOut(inv);
    }
    case 'get_inventory': {
      const inv = state.inventories.find(i => i.id === Number(p.id));
      if (!inv) throw err('NOT_FOUND', 'Инвентаризация не найдена.');
      return invDetail(inv);
    }
    case 'add_inventory_line': {
      const inv = state.inventories.find(i => i.id === Number(p.inventoryId));
      if (!inv || inv.status !== 'draft') throw err('INVENTORY_CLOSED', 'Инвентаризация закрыта и доступна только для просмотра');
      const mid = Number(p.mechanicId), tid = Number(p.toolId);
      if (state.inventoryLines.some(l => l.inventoryId === inv.id && l.mechanicId === mid && l.toolId === tid)) throw err('DUPLICATE_INVENTORY_LINE', 'Эта позиция уже есть в инвентаризации');
      const line = insertInvLine(inv.id, mid, tid, pairBalance(tid, mid, inv.inventoryDate), true);
      return { ...line };
    }
    case 'remove_inventory_line': {
      const line = state.inventoryLines.find(l => l.id === Number(p.lineId));
      const inv = line && state.inventories.find(i => i.id === line.inventoryId);
      if (!inv || inv.status !== 'draft') throw err('INVENTORY_CLOSED', 'Инвентаризация закрыта и доступна только для просмотра');
      if (!line.isManual) throw err('LINE_NOT_MANUAL', 'Можно удалить только позицию, добавленную вручную');
      state.inventoryLines = state.inventoryLines.filter(l => l.id !== line.id);
      return null;
    }
    case 'update_inventory_actual': {
      const line = state.inventoryLines.find(l => l.id === Number(p.lineId));
      if (!line) throw err('NOT_FOUND', 'Строка не найдена.');
      const inv = state.inventories.find(i => i.id === line.inventoryId);
      if (inv.status !== 'draft') throw err('INVENTORY_CLOSED', 'Инвентаризация закрыта и доступна только для просмотра');
      const val = p.actualQuantity;
      if (val !== null && val !== undefined && (!Number.isInteger(Number(val)) || Number(val) < 0)) throw err('VALIDATION_ERROR', 'Фактическое количество должно быть целым числом не меньше 0.');
      line.actualQuantity = val === null || val === undefined || val === '' ? null : Number(val);
      line.discrepancy = line.actualQuantity === null ? null : line.actualQuantity - line.accountingQuantity;
      return { ...line };
    }
    case 'recalculate_inventory': {
      const inv = state.inventories.find(i => i.id === Number(p.inventoryId));
      if (!inv || inv.status !== 'draft') throw err('INVENTORY_CLOSED', 'Инвентаризация закрыта и доступна только для просмотра');
      let changedFilled = 0, changedAcc = 0, added = 0;
      for (const l of state.inventoryLines.filter(x => x.inventoryId === inv.id)) {
        const newAcc = pairBalance(l.toolId, l.mechanicId, inv.inventoryDate);
        if (newAcc !== l.accountingQuantity) {
          changedAcc++;
          if (l.actualQuantity !== null) changedFilled++;
        }
      }
      if (!p.confirmChanges && changedFilled > 0) return { applied: false, changedFilledCount: changedFilled, changedAccountingCount: changedAcc, addedLines: 0, detail: invDetail(inv) };
      for (const l of state.inventoryLines.filter(x => x.inventoryId === inv.id)) {
        l.accountingQuantity = pairBalance(l.toolId, l.mechanicId, inv.inventoryDate);
        l.discrepancy = l.actualQuantity === null ? null : l.actualQuantity - l.accountingQuantity;
      }
      for (const m of state.mechanics) {
        for (const t of state.tools) {
          const acc = pairBalance(t.id, m.id, inv.inventoryDate);
          if (acc !== 0 && !state.inventoryLines.some(l => l.inventoryId === inv.id && l.toolId === t.id && l.mechanicId === m.id)) {
            insertInvLine(inv.id, m.id, t.id, acc, false); added++;
          }
        }
      }
      inv.accountingAsOf = nowIso();
      return { applied: true, changedFilledCount: changedFilled, changedAccountingCount: changedAcc, addedLines: added, detail: invDetail(inv) };
    }
    case 'close_inventory': {
      const inv = state.inventories.find(i => i.id === Number(p.id));
      if (!inv) throw err('NOT_FOUND', 'Инвентаризация не найдена.');
      if (inv.status !== 'draft') throw err('INVENTORY_ALREADY_CLOSED', 'Инвентаризация уже закрыта');
      const s = invSummary(state.inventoryLines.filter(l => l.inventoryId === inv.id));
      if (s.remaining > 0) throw err('INVENTORY_UNFILLED', `Нельзя закрыть инвентаризацию: не заполнено позиций — ${s.remaining}.`);
      for (const l of state.inventoryLines.filter(l => l.inventoryId === inv.id)) {
        const t = state.tools.find(x => x.id === l.toolId), m = state.mechanics.find(x => x.id === l.mechanicId);
        l.toolName = t?.name || l.toolName; l.unit = t?.unit || l.unit; l.isSpecial = t ? t.isSpecial : l.isSpecial; l.mechanicFullName = m?.fullName || l.mechanicFullName;
      }
      inv.status = 'closed'; inv.closedAt = nowIso();
      return normalizeInvOut(inv);
    }
    case 'render_document_html': return buildDocHtml(p);
    case 'render_document_preview': return buildDocHtml(p);
    case 'get_document_data': {
      const r = buildDocHtml(p);
      return { kind: p.kind, title: r.title, htmlPreview: r.html };
    }
    case 'export_document_pdf': {
      throw err('PDF_ERROR', 'Экспорт PDF работает в desktop-окне ProfInst. Используйте режим desktop-сборки.');
    }
    case 'print_document': {
      const r = buildDocHtml(p);
      const w = window.open('', '_blank');
      if (w) { w.document.write(r.html); w.document.close(); setTimeout(() => w.print(), 300); }
      return null;
    }
    case 'open_file_location': return null;
    default:
      throw err('UNKNOWN', `Неизвестная команда демо-адаптера: ${command}`);
  }
}

function normalizeInvOut(inv) {
  const countLines = state.inventoryLines.filter(l => l.inventoryId === inv.id);
  return {
    ...inv,
    lineCount: countLines.length,
    filledCount: countLines.filter(l => l.actualQuantity !== null).length,
  };
}

function insertInvLine(invId, mechId, toolId, acc, isManual) {
  const t = state.tools.find(x => x.id === toolId), m = state.mechanics.find(x => x.id === mechId);
  const line = {
    id: id(), inventoryId: invId, toolId, mechanicId: mechId, accountingQuantity: acc,
    actualQuantity: null, discrepancy: null, toolName: t?.name || '', unit: t?.unit || '',
    isSpecial: Boolean(t?.isSpecial), mechanicFullName: m?.fullName || '', isManual,
  };
  state.inventoryLines.push(line);
  return line;
}
