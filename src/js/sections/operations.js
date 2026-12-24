import { invokeCommand } from '../tauri-bridge.js';
import { getBootstrap, allMechanics } from '../state.js';
import { $, $$, esc, fmtDate, fmtDateTime, fmtOpQty, KIND_META, showToast, todayLocalIso, mechanicOptions, toolOptions } from '../ui.js';

export function createOperationsSection(app) {
  const PAGE_SIZE = 50;
  let page = 1;
  let total = 0;
  let selectedKinds = new Set(['issue', 'return', 'write_off', 'loss']);
  let loadSeq = 0;
  let debounceTimer = null;

  function scheduleLoad() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => load(), 160);
  }

  function syncSelectors(b) {
    if (!b) return;
    const keep = (id, value) => {
      const el = $(id);
      if (value !== undefined && value !== null) el.value = String(value);
    };
    const prevSecMech = $('#sectionOpMechanic').value;
    const prevSecTool = $('#sectionOpTool').value;
    $('#sectionOpMechanic').innerHTML = mechanicOptions(b.mechanics || [], Number(prevSecMech) || b.mechanics?.[0]?.id || null);
    $('#sectionOpTool').innerHTML = toolOptions(b.tools || [], Number(prevSecTool) || b.tools?.[0]?.id || null);
    keep('#sectionOpMechanic', prevSecMech && b.mechanics.some(m => m.id === Number(prevSecMech)) ? prevSecMech : undefined);
    keep('#sectionOpTool', prevSecTool && b.tools.some(t => t.id === Number(prevSecTool)) ? prevSecTool : undefined);
    if (!$('#sectionOpDate').value) $('#sectionOpDate').value = b.today || todayLocalIso();

    const prevFM = $('#opMechanicFilter').value;
    $('#opMechanicFilter').innerHTML = mechanicOptions(allMechanics(), prevFM ? Number(prevFM) : null, { includeHidden: true, allLabel: 'Все механики (вкл. скрытых)' });
    const prevFT = $('#opToolFilter').value;
    $('#opToolFilter').innerHTML = toolOptions(b.tools || [], prevFT ? Number(prevFT) : null, 'Все инструменты');
  }

  async function load() {
    syncSelectors(getBootstrap());
    $$('.filter-chip[data-op-kind]').forEach(btn => {
      btn.classList.toggle('active', selectedKinds.has(btn.dataset.opKind));
    });
    const seq = ++loadSeq;
    try {
      const kinds = selectedKinds.size === 4 ? null : [...selectedKinds];
      const res = await invokeCommand('list_operations', {
        search: $('#opSearch').value.trim() || null,
        kinds,
        dateFrom: $('#opDateFrom').value || null,
        dateTo: $('#opDateTo').value || null,
        mechanicId: $('#opMechanicFilter').value ? Number($('#opMechanicFilter').value) : null,
        toolId: $('#opToolFilter').value ? Number($('#opToolFilter').value) : null,
        includeCancelled: $('#opIncludeCancelled').checked,
        sortBy: $('#opSortBy').value,
        sortDir: $('#opSortDir').value,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      });
      if (seq !== loadSeq) return;
      total = res.total;
      renderTable(res.items);
      renderFilterSummary();
    } catch (err) {
      showToast('Не удалось загрузить историю', err.message || 'Повторите попытку.', { isError: true });
    }
  }

  function renderTable(items) {
    const tbody = $('#operationsTableBody');
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">Операций по выбранным условиям нет. Измените фильтры или проведите новую операцию.</td></tr>`;
    } else {
      tbody.innerHTML = items.map(op => {
        const meta = KIND_META[op.kind] || KIND_META.issue;
        const isCancelled = Boolean(op.cancelledAt);
        return `<tr class="${isCancelled ? 'cancelled-row' : ''}">
          <td class="nowrap">${fmtDate(op.operationDate)}</td>
          <td><span class="kind-badge kind-${op.kind}">${meta.label}</span></td>
          <td>${esc(op.mechanicFullName)}${op.mechanicHidden ? '<small class="muted-inline"> (скрыт)</small>' : ''}</td>
          <td><strong class="tool-cell-name">${esc(op.toolName)}</strong> <small class="unit-cell">${esc(op.unit)}${op.isSpecial ? ' · спец.' : ''}</small></td>
          <td class="num qty-cell ${op.signedQuantity < 0 ? 'negative' : ''}">${fmtOpQty(op)}</td>
          <td>${isCancelled ? '<span class="status-pill cancelled">Отменена</span>' : '<span class="status-pill ok">Проведена</span>'}</td>
          <td class="nowrap muted-cell">${fmtDateTime(op.createdAt)}</td>
          <td class="num">${isCancelled ? '<span class="muted-inline">—</span>' : `<button type="button" class="secondary-button small-btn danger-text" data-cancel-op="${op.id}">Отменить операцию</button>`}</td>
        </tr>`;
      }).join('');
      // Сохраняем ссылки на объекты текущей страницы для отмены без повторного запроса
      tbody._pageItems = items;
    }
    const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (page > maxPage) { page = maxPage; }
    $('#operationsTotalText').textContent = `Найдено операций: ${total}`;
    $('#opPageInfo').textContent = `Стр. ${page} из ${maxPage}`;
    $('#opPrevPage').disabled = page <= 1;
    $('#opNextPage').disabled = page >= maxPage;
  }

  function renderFilterSummary() {
    const parts = [];
    if ($('#opSearch').value.trim()) parts.push(`поиск «${$('#opSearch').value.trim()}»`);
    if (selectedKinds.size < 4) parts.push(`видов: ${selectedKinds.size} из 4`);
    if ($('#opDateFrom').value || $('#opDateTo').value) parts.push(`период ${$('#opDateFrom').value ? fmtDate($('#opDateFrom').value) : '…'} — ${$('#opDateTo').value ? fmtDate($('#opDateTo').value) : '…'}`);
    if ($('#opMechanicFilter').value) parts.push('механик выбран');
    if ($('#opToolFilter').value) parts.push('инструмент выбран');
    if (!$('#opIncludeCancelled').checked) parts.push('без отменённых');
    $('#opActiveFilterSummary').textContent = parts.length ? `Фильтры: ${parts.join(' · ')}` : 'Фильтры не заданы — показана вся история';
  }

  function resetFilters() {
    $('#opSearch').value = '';
    $('#opDateFrom').value = '';
    $('#opDateTo').value = '';
    $('#opMechanicFilter').value = '';
    $('#opToolFilter').value = '';
    $('#opSortBy').value = 'createdAt';
    $('#opSortDir').value = 'desc';
    $('#opIncludeCancelled').checked = true;
    selectedKinds = new Set(['issue', 'return', 'write_off', 'loss']);
    page = 1;
    load();
  }

  function init() {
    $('#sectionOpDate').value = getBootstrap()?.today || todayLocalIso();
    syncSelectors(getBootstrap());
    $('#sectionOperationForm').addEventListener('submit', async e => {
      e.preventDefault();
      const errEl = $('#sectionOpError');
      errEl.hidden = true;
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const res = await invokeCommand('create_operation', {
          kind: $('#sectionOpKind').value,
          mechanicId: Number($('#sectionOpMechanic').value),
          toolId: Number($('#sectionOpTool').value),
          quantity: $('#sectionOpQty').value,
          operationDate: $('#sectionOpDate').value,
        });
        $('#sectionOpQty').value = '1';
        await app.refresh();
        await load();
        showToast(`${KIND_META[res.operation.kind].label} проведена`, `${res.operation.mechanicFullName} · ${res.operation.toolName}: остаток ${res.balance < 0 ? '−' + Math.abs(res.balance) : res.balance} ${res.operation.unit}`, {
          undoable: true,
          onUndo: () => app.dialogs.cancelOperationById(res.operation.id).then(() => load()),
        });
      } catch (err) {
        errEl.textContent = err.message || 'Не удалось провести операцию.';
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });

    const filterInputs = ['#opSearch', '#opDateFrom', '#opDateTo', '#opMechanicFilter', '#opToolFilter', '#opSortBy', '#opSortDir', '#opIncludeCancelled'];
    filterInputs.forEach(sel => {
      const el = $(sel);
      el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { page = 1; scheduleLoad(); });
    });
    $('#opSearch').addEventListener('input', () => { page = 1; scheduleLoad(); });
    $$('.filter-chip[data-op-kind]').forEach(btn => btn.addEventListener('click', () => {
      const k = btn.dataset.opKind;
      if (selectedKinds.has(k)) selectedKinds.delete(k); else selectedKinds.add(k);
      if (selectedKinds.size === 0) selectedKinds = new Set(['issue', 'return', 'write_off', 'loss']);
      page = 1;
      load();
    }));
    $('#resetOperationFilters').addEventListener('click', resetFilters);
    $('#opPrevPage').addEventListener('click', () => { if (page > 1) { page--; load(); } });
    $('#opNextPage').addEventListener('click', () => { if (page * PAGE_SIZE < total) { page++; load(); } });

    $('#operationsTableBody').addEventListener('click', async e => {
      const btn = e.target.closest('[data-cancel-op]');
      if (!btn) return;
      const items = $('#operationsTableBody')._pageItems || [];
      const op = items.find(x => x.id === Number(btn.dataset.cancelOp));
      if (!op) return;
      btn.disabled = true;
      const done = await app.dialogs.confirmCancelOperation(op);
      if (done) await load();
      else btn.disabled = false;
    });
  }

  function enter(params = {}) {
    syncSelectors(getBootstrap());
    if (params.resetFilters) resetFilters();
    else {
      if (params.toolId !== undefined) $('#opToolFilter').value = params.toolId ? String(params.toolId) : '';
      if (params.mechanicId !== undefined) $('#opMechanicFilter').value = params.mechanicId ? String(params.mechanicId) : '';
      if (params.includeCancelled !== undefined) $('#opIncludeCancelled').checked = Boolean(params.includeCancelled);
      page = 1;
      load();
    }
  }

  return { init, render: () => syncSelectors(getBootstrap()), enter, reload: load };
}
