import { invokeCommand } from '../tauri-bridge.js';
import { getBootstrap, allMechanics, initials } from '../state.js';
import { $, esc, fmtNum, fmtDate, showToast, mechanicOptions } from '../ui.js';

export function createBalancesSection(app) {
  let lastData = { rows: [], unitTotals: [], negativeCount: 0, nonzeroCount: 0 };
  let loadTimer = null;

  function scheduleLoad() {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => load(), 120);
  }

  async function load() {
    syncMechFilter(getBootstrap());
    try {
      const data = await invokeCommand('get_balances', {
        date: $('#balanceDateFilter').value || null,
        mechanicId: $('#balanceMechFilter').value ? Number($('#balanceMechFilter').value) : null,
        toolId: null,
        includeZero: $('#balanceIncludeZero').checked,
        onlyNegative: $('#balanceOnlyNegative').checked,
        search: $('#balanceSearch').value.trim() || null,
      });
      lastData = data;
      renderData();
    } catch (err) {
      showToast('Не удалось загрузить остатки', err.message || 'Проверьте дату среза.', { isError: true });
    }
  }

  function syncMechFilter(b) {
    if (!b) return;
    const prev = $('#balanceMechFilter').value;
    $('#balanceMechFilter').innerHTML = mechanicOptions(allMechanics(), prev ? Number(prev) : null, { includeHidden: true, allLabel: 'Все механики (вкл. скрытых с остатком)' });
    if (prev) $('#balanceMechFilter').value = prev;
  }

  function renderData() {
    const date = $('#balanceDateFilter').value;
    const mode = $('#balanceViewMode').value;
    const totalsText = lastData.unitTotals.length
      ? lastData.unitTotals.map(t => `${fmtNum(t.quantity)} ${t.unit}`).join(' · ')
      : '—';
    $('#balanceTotalsBar').innerHTML = `<span class="totals-main"><b>Итог по единицам измерения:</b> ${esc(totalsText)}</span><span>${date ? `Остатки на ${fmtDate(date)}` : 'Текущие остатки (все неотменённые операции)'}</span><span class="${lastData.negativeCount ? 'negative' : ''}">Отрицательных строк: <b>${lastData.negativeCount}</b></span><span>Строк с остатком ≠ 0: <b>${lastData.nonzeroCount}</b></span>`;

    if (mode === 'byMechanic') renderByMechanic();
    else if (mode === 'byTool') renderByTool();
    else renderMatrix();
  }

  function renderByMechanic() {
    const groups = new Map();
    for (const r of lastData.rows) {
      if (!groups.has(r.mechanicId)) groups.set(r.mechanicId, { id: r.mechanicId, name: r.mechanicFullName, hidden: r.mechanicHidden, rows: [] });
      groups.get(r.mechanicId).rows.push(r);
    }
    const list = [...groups.values()];
    const box = $('#balancesWorkspace');
    if (!list.length) {
      box.innerHTML = `<div class="catalog-empty"><strong>Подходящих остатков нет</strong><p>Сбросьте фильтры или включите «Показывать нулевые остатки».</p></div>`;
      return;
    }
    box.innerHTML = `<div class="mechanic-balance-grid">${list.map(g => {
      const neg = g.rows.filter(r => r.quantity < 0).length;
      const spec = g.rows.filter(r => r.isSpecial && r.quantity !== 0).length;
      return `<article class="mechanic-balance-card">
        <header class="mechanic-card-head"><div class="mechanic-card-person"><span class="mechanic-avatar">${esc(initials(g.name))}</span><div><h3>${esc(g.name)}</h3><span>${g.hidden ? 'скрыт · остатки сохраняются · ' : ''}${g.rows.length} позиций в выборке</span></div></div><button class="card-open-arrow" type="button" data-open-mech-bal="${g.id}" aria-label="Полный список: ${esc(g.name)}">↗</button></header>
        <div class="mechanic-summary-chips"><span><b>${spec}</b> спец.</span><span class="${neg ? 'has-neg' : ''}"><b>${neg}</b> с минусом</span></div>
        <div class="mechanic-preview-list">${g.rows.slice(0, 5).map(r => `<div class="mechanic-preview-row"><span title="${esc(r.toolName)}">${esc(r.toolName)}${r.isSpecial ? '<em>спец.</em>' : ''}</span><b class="${r.quantity < 0 ? 'negative' : ''}">${fmtNum(r.quantity)}<small>${esc(r.unit)}</small></b></div>`).join('') || '<p class="preview-empty">Нет строк</p>'}</div>
        <div class="mechanic-card-foot"><span>${g.rows.length > 5 ? `Ещё ${g.rows.length - 5} позиций в полном списке` : 'Все позиции видны выше'}</span><button type="button" data-open-mech-bal="${g.id}">Весь список <b>→</b></button></div>
      </article>`;
    }).join('')}</div>`;
  }

  function renderByTool() {
    const groups = new Map();
    for (const r of lastData.rows) {
      if (!groups.has(r.toolId)) groups.set(r.toolId, { id: r.toolId, name: r.toolName, unit: r.unit, special: r.isSpecial, rows: [] });
      groups.get(r.toolId).rows.push(r);
    }
    const tools = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    if (!tools.length) {
      $('#balancesWorkspace').innerHTML = `<div class="catalog-empty"><strong>Позиций не найдено</strong><p>Измените фильтры или включите показ нулевых остатков.</p></div>`;
      return;
    }
    $('#balancesWorkspace').innerHTML = `<div class="tool-balance-groups">${tools.map(t => {
      const total = t.rows.reduce((s, r) => s + r.quantity, 0);
      return `<section class="workspace-panel tool-balance-block">
        <div class="tool-balance-head"><div><strong>${esc(t.name)}</strong>${t.special ? '<em class="special-mini">Спец.</em>' : ''}<span class="muted-inline"> · ${esc(t.unit)}</span></div><div class="tool-balance-sum">Сумма по механикам: <b class="${total < 0 ? 'negative' : ''}">${fmtNum(total)} ${esc(t.unit)}</b><button class="text-button" type="button" data-tool-ops="${t.id}">История →</button></div></div>
        <div class="tool-mech-balance-list">${t.rows.map(r => `<div class="tool-mech-balance-item ${r.quantity < 0 ? 'is-negative' : ''}"><span>${esc(r.mechanicFullName)}${r.mechanicHidden ? ' <small>(скрыт)</small>' : ''}</span><b class="${r.quantity < 0 ? 'negative' : ''}">${fmtNum(r.quantity)} ${esc(r.unit)}</b></div>`).join('') || '<p class="preview-empty">Нет строк по выбранным механикам</p>'}</div>
      </section>`;
    }).join('')}</div>`;
  }

  function renderMatrix() {
    const rows = lastData.rows;
    const mechMap = new Map();
    const toolMap = new Map();
    for (const r of rows) {
      mechMap.set(r.mechanicId, { id: r.mechanicId, name: r.mechanicFullName, hidden: r.mechanicHidden });
      toolMap.set(r.toolId, { id: r.toolId, name: r.toolName, unit: r.unit, special: r.isSpecial });
    }
    const mechs = [...mechMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const tools = [...toolMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    if (!tools.length || !mechs.length) {
      $('#balancesWorkspace').innerHTML = `<div class="catalog-empty"><strong>Сводная таблица пуста</strong><p>При снятых фильтрах ненулевых остатков сводная таблица появится после первой операции.</p></div>`;
      return;
    }
    const byPair = new Map(rows.map(r => [`${r.toolId}:${r.mechanicId}`, r.quantity]));
    $('#balancesWorkspace').innerHTML = `<div class="workspace-panel table-scroll"><table class="data-table matrix-table"><thead><tr><th style="min-width:250px">Инструмент</th>${mechs.map(m => `<th class="num" title="${esc(m.name)}">${esc(m.name)}${m.hidden ? '<small> (скр.)</small>' : ''}</th>`).join('')}<th class="num">Сумма</th></tr></thead><tbody>
      ${tools.map(t => {
        const total = mechs.reduce((s, m) => s + (byPair.get(`${t.id}:${m.id}`) || 0), 0);
        return `<tr><td><strong>${esc(t.name)}</strong>${t.special ? '<em class="special-mini">Спец.</em>' : ''} <small class="unit-cell">${esc(t.unit)}</small></td>${mechs.map(m => {
          const v = byPair.get(`${t.id}:${m.id}`) || 0;
          return `<td class="num qty-cell ${v < 0 ? 'negative' : v === 0 ? 'zero-val' : ''}">${fmtNum(v)}</td>`;
        }).join('')}<td class="num qty-cell ${total < 0 ? 'negative' : ''}">${fmtNum(total)}</td></tr>`;
      }).join('')}
    </tbody></table></div>`;
  }

  function resetFilters() {
    $('#balanceDateFilter').value = '';
    $('#balanceViewMode').value = 'byMechanic';
    $('#balanceMechFilter').value = '';
    $('#balanceSearch').value = '';
    $('#balanceIncludeZero').checked = false;
    $('#balanceOnlyNegative').checked = false;
    load();
  }

  function init() {
    $('#balanceDateFilter').addEventListener('change', load);
    $('#balanceViewMode').addEventListener('change', load);
    $('#balanceMechFilter').addEventListener('change', load);
    $('#balanceSearch').addEventListener('input', scheduleLoad);
    $('#balanceIncludeZero').addEventListener('change', load);
    $('#balanceOnlyNegative').addEventListener('change', load);
    $('#balanceTodayButton').addEventListener('click', () => { $('#balanceDateFilter').value = ''; load(); });
    $('#resetBalanceFilters').addEventListener('click', resetFilters);
    $('#balancesWorkspace').addEventListener('click', e => {
      const mBtn = e.target.closest('[data-open-mech-bal]');
      if (mBtn) {
        app.dialogs.openMechanicBalanceList(Number(mBtn.dataset.openMechBal), { onlyNegative: $('#balanceOnlyNegative').checked });
        return;
      }
      const tBtn = e.target.closest('[data-tool-ops]');
      if (tBtn) app.navigate('operations', { toolId: Number(tBtn.dataset.toolOps) });
    });
  }

  function enter(params = {}) {
    syncMechFilter(getBootstrap());
    if (params.onlyNegative !== undefined) $('#balanceOnlyNegative').checked = Boolean(params.onlyNegative);
    if (params.mechanicId !== undefined) $('#balanceMechFilter').value = params.mechanicId ? String(params.mechanicId) : '';
    if (params.view) $('#balanceViewMode').value = params.view;
    load();
  }

  return { init, render: () => syncMechFilter(getBootstrap()), enter, reload: load };
}
