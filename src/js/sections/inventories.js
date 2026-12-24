import { invokeCommand } from '../tauri-bridge.js';
import { getBootstrap, allMechanics } from '../state.js';
import {
  $, $$, esc, fmtDate, fmtDateTime, fmtNum, fmtSigned, normText,
  openModal, closeModal, showToast, nowTimeHms, todayLocalIso,
} from '../ui.js';

export function createInventoriesSection(app) {
  let listStatus = 'all';
  let currentId = null;
  let detail = null;
  const lineFilters = { query: '', mechanicId: '', onlyDiscrepancy: false, onlyUnfilled: false };
  const pendingSaves = new Map(); // lineId -> { raw, version, timer }
  const failedValues = new Map(); // lineId -> raw
  const lineVersions = new Map();
  const invalidLines = new Map(); // lineId -> raw
  let inFlightSaves = 0;
  let summarySyncTimer = null;
  let autosaveLabel = 'Все изменения сохраняются автоматически';
  let highlightedLineIds = new Set();

  const isClosed = () => detail?.inventory?.status === 'closed';

  async function loadList() {
    try {
      const items = await invokeCommand('list_inventories', { status: listStatus === 'all' ? null : listStatus });
      $$('[data-inv-status]').forEach(b => b.classList.toggle('active', b.dataset.invStatus === listStatus));
      $('#inventoriesCountText').textContent = `Показано документов: ${items.length}`;
      $('#inventoriesTableBody').innerHTML = items.length ? items.map(inv => {
        const draft = inv.status === 'draft';
        return `<tr class="clickable-row" data-open-inv="${inv.id}">
          <td class="nowrap"><strong>${fmtDate(inv.inventoryDate)}</strong></td>
          <td><span class="status-pill ${draft ? 'draft' : 'ok'}">${draft ? 'Черновик' : 'Закрыта'}</span></td>
          <td><b>${inv.filledCount}</b> из ${inv.lineCount} строк${draft && inv.lineCount > inv.filledCount ? ' <small class="negative inline-neg-tag">осталось ' + (inv.lineCount - inv.filledCount) + '</small>' : ''}</td>
          <td class="muted-cell nowrap">${fmtDateTime(inv.accountingAsOf)}</td>
          <td class="muted-cell nowrap">${inv.closedAt ? fmtDateTime(inv.closedAt) : '—'}</td>
          <td class="num nowrap">
            <button type="button" class="secondary-button small-btn" data-open-inv-btn="${inv.id}">${draft ? 'Продолжить' : 'Открыть'}</button>
            <button type="button" class="text-button" data-inv-doc="inventory_statement" data-inv-doc-id="${inv.id}" title="Ведомость инвентаризации">ф.02</button>
            <button type="button" class="text-button" data-inv-doc="discrepancy_act" data-inv-doc-id="${inv.id}" title="Акт расхождений">акт</button>
          </td>
        </tr>`;
      }).join('') : `<tr><td colspan="6" class="empty-cell">${listStatus === 'draft' ? 'Открытых черновиков нет. Нажмите «Новая инвентаризация», чтобы начать проверку.' : listStatus === 'closed' ? 'Закрытых инвентаризаций пока нет.' : 'Инвентаризаций пока нет.'}</td></tr>`;
    } catch (err) {
      showToast('Не удалось загрузить инвентаризации', err.message || 'Повторите попытку.', { isError: true });
    }
  }

  function setAutosaveStatus(text, stateClass = '') {
    autosaveLabel = text;
    const el = $('#autosaveStatusText');
    if (el) {
      el.textContent = text;
      el.className = `autosave-indicator ${stateClass}`;
    }
  }

  function updateSummaryWidgets() {
    if (!detail) return;
    const s = detail.summary;
    $('#invSummaryCards').innerHTML = `
      <div class="inv-mini-card"><span>${isClosed() ? 'Проверено позиций' : 'Заполнено позиций'}</span><strong>${isClosed() ? s.total : `${s.filled} из ${s.total}`}</strong><small>${isClosed() ? `Заполнено ${s.filled} из ${s.total}` : `осталось ${s.remaining}`}</small></div>
      <div class="inv-mini-card ${s.remaining ? 'coral-accent' : 'ok-accent'}"><span>Осталось заполнить</span><strong>${s.remaining}</strong><small>пустое поле не равно 0</small></div>
      <div class="inv-mini-card ${s.discrepancyCount ? 'coral-accent' : ''}"><span>Всего с расхождениями</span><strong>${s.discrepancyCount}</strong><small>факт − учёт ≠ 0</small></div>
      <div class="inv-mini-card"><span>Недостачи / излишки</span><strong class="dual-num">${s.shortageCount} <em>/</em> ${s.surplusCount}</strong><small>позиций по видам отклонения</small></div>`;
    $('#invProgressLine').innerHTML = `Заполнено <b>${s.filled}</b> из <b>${s.total}</b>, осталось <b class="${s.remaining ? 'negative' : ''}">${s.remaining}</b>`;
  }

  function rowFeedbackHtml(l) {
    const disc = l.actualQuantity === null || l.actualQuantity === undefined ? null : l.actualQuantity - l.accountingQuantity;
    return disc === null ? '—' : fmtSigned(disc);
  }

  function renderLines() {
    if (!detail) return;
    const closed = isClosed();
    const hiddenIds = new Set((getBootstrap()?.hiddenMechanics || []).map(m => m.id));
    const q = normText(lineFilters.query.trim());
    const mechIdsInLines = new Map();
    for (const l of detail.lines) mechIdsInLines.set(l.mechanicId, l.mechanicFullName);
    const prevMechFilter = lineFilters.mechanicId;
    $('#invLineMechanicFilter').innerHTML = `<option value="">Все механики в документе</option>` +
      [...mechIdsInLines.entries()].sort((a, b) => a[1].localeCompare(b[1], 'ru')).map(([idVal, name]) => `<option value="${idVal}" ${String(idVal) === String(prevMechFilter) ? 'selected' : ''}>${esc(name)}</option>`).join('');

    const filtered = detail.lines.filter(l => {
      if (q && !normText(l.toolName).includes(q) && !normText(l.mechanicFullName).includes(q)) return false;
      if (lineFilters.mechanicId && String(l.mechanicId) !== String(lineFilters.mechanicId)) return false;
      if (lineFilters.onlyDiscrepancy && (l.discrepancy === null || l.discrepancy === 0)) return false;
      if (lineFilters.onlyUnfilled && l.actualQuantity !== null) return false;
      return true;
    });

    $('#inventoryLinesBody').innerHTML = filtered.length ? filtered.map(l => {
      const filled = l.actualQuantity !== null;
      const inputCls = !filled ? '' : (l.discrepancy === 0 ? 'filled-ok' : 'filled-diff');
      const discCls = l.discrepancy === null ? 'num' : l.discrepancy < 0 ? 'num negative strong-num' : l.discrepancy > 0 ? 'num plus-num strong-num' : 'num';
      return `<tr class="${highlightedLineIds.has(l.id) ? 'recalc-highlight' : ''}" data-line-row="${l.id}">
        <td><b>${esc(l.mechanicFullName)}</b>${hiddenIds.has(l.mechanicId) ? '<small class="muted-inline"> (скрыт)</small>' : ''}</td>
        <td><strong>${esc(l.toolName)}</strong>${l.isSpecial ? ' <em class="special-mini">Спец.</em>' : ''}${l.isManual ? '<small class="manual-tag">добавлена вручную</small>' : ''}</td>
        <td class="muted-cell">${esc(l.unit)}</td>
        <td class="num qty-cell ${l.accountingQuantity < 0 ? 'negative' : ''}">${fmtNum(l.accountingQuantity)}</td>
        <td>${closed
          ? `<span class="readonly-fact">${l.actualQuantity === null ? '—' : fmtNum(l.actualQuantity)}</span>`
          : `<input type="number" min="0" step="1" class="actual-input ${inputCls}" data-actual-id="${l.id}" value="${l.actualQuantity === null ? '' : l.actualQuantity}" placeholder="—" aria-label="Факт для ${esc(l.toolName)}, ${esc(l.mechanicFullName)}">`}</td>
        <td class="${discCls}" data-disc-cell="${l.id}">${rowFeedbackHtml(l)}</td>
        <td class="num">${!closed && l.isManual ? `<button type="button" class="text-button danger-text" data-remove-line="${l.id}" title="Удалить вручную добавленную строку">Удалить</button>` : ''}</td>
      </tr>`;
    }).join('') : `<tr><td colspan="7" class="empty-cell">${detail.lines.length ? 'По выбранным фильтрам строк нет.' : 'В документе пока нет строк — автостроки создаются по ненулевому учёту, либо добавьте позицию вручную.'}</td></tr>`;

    highlightedLineIds = new Set();
  }

  function renderDetail() {
    if (!detail) return;
    const inv = detail.inventory;
    const closed = inv.status === 'closed';
    $('#inventoriesListView').hidden = true;
    $('#inventoryDetailView').hidden = false;
    $('#invDetailKicker').textContent = closed ? 'Закрытая инвентаризация · только чтение' : 'Черновик общей инвентаризации';
    $('#invDetailTitle').textContent = `Инвентаризация от ${fmtDate(inv.inventoryDate)}`;

    $('#invDetailActions').innerHTML = closed
      ? `<button type="button" class="secondary-button" data-go-doc="inventory_statement">Печать ведомости (ф.02)</button><button type="button" class="primary-button" data-go-doc="discrepancy_act">Сформировать акт (ф.03)</button>`
      : `<button type="button" class="secondary-button" id="invAddLineBtn">+ Добавить позицию</button><button type="button" class="secondary-button" id="invRecalcBtn">Пересчитать учёт</button><button type="button" class="secondary-button" id="invToDocsBtn">Документы</button>`;

    $('#invMetaStrip').innerHTML = `
      <span class="status-pill ${closed ? 'ok' : 'draft'}">${closed ? 'Инвентаризация закрыта' : 'Черновик, не закрыта'}</span>
      <span>Учёт определён на дату <b>${fmtDate(inv.inventoryDate)}</b></span>
      <span title="Дата и время расчёта учётного количества">Срез учёта: <b>${fmtDateTime(inv.accountingAsOf)}</b></span>
      ${closed ? `<span>Закрыта: <b>${fmtDateTime(inv.closedAt)}</b></span>` : `<span class="autosave-indicator" id="autosaveStatusText">${esc(autosaveLabel)}</span>`}
    `;
    if (closed) {
      $('#invMetaStrip').insertAdjacentHTML('beforeend', `<span class="readonly-banner">Снимок зафиксирован и не изменяется операциями или переименованиями</span>`);
    }

    updateSummaryWidgets();
    renderLines();
    renderBottomBar();
    $('#invDetailError').hidden = true;
  }

  function renderBottomBar() {
    if (!detail) return;
    const closed = isClosed();
    $('#invBottomBar').innerHTML = closed
      ? `<span class="muted-text">Документ только для чтения. Печать и экспорт PDF доступны через раздел «Документы» или кнопками выше.</span><div class="heading-actions"><button type="button" class="secondary-button" data-go-doc="inventory_statement">Ведомость инвентаризации</button><button type="button" class="secondary-button" data-go-doc="discrepancy_act">Акт расхождений</button></div>`
      : `<div class="inv-bottom-left"><span id="autosaveBottomStatus" class="autosave-indicator">${esc(autosaveLabel)}</span><span class="muted-inline">Пустое поле — прочерк (не заполнено); «0» — явный ноль.</span></div><div class="heading-actions"><button type="button" class="secondary-button" id="invSaveBtn">Сохранить</button><button type="button" class="primary-button" id="invCloseBtn">Закрыть инвентаризацию</button></div>`;
  }

  async function reloadDetail(id = currentId) {
    if (!id) return;
    detail = await invokeCommand('get_inventory', { id });
    currentId = id;
    renderDetail();
  }

  async function openDetail(id) {
    if (detail && currentId && currentId !== id) await flushAllSaves();
    await reloadDetail(id);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function showList() {
    flushAllSaves().catch(() => {});
    detail = null;
    currentId = null;
    $('#inventoryDetailView').hidden = true;
    $('#inventoriesListView').hidden = false;
    loadList();
  }

  function updateAutosaveLabels() {
    setAutosaveStatus(autosaveLabel, inFlightSaves > 0 ? 'is-saving' : '');
    const bEl = $('#autosaveBottomStatus');
    if (bEl) {
      bEl.textContent = inFlightSaves > 0 ? 'Сохраняю изменения…' : autosaveLabel;
      bEl.className = `autosave-indicator ${inFlightSaves > 0 ? 'is-saving' : ''}`;
    }
  }

  async function saveOneLine(lineId, rawValue) {
    const inv = detail?.inventory;
    if (!inv || inv.status !== 'draft') return;
    const raw = rawValue !== undefined ? rawValue : pendingSaves.get(lineId)?.raw;
    if (raw === undefined) return;
    pendingSaves.delete(lineId);
    inFlightSaves++;
    setAutosaveStatus('Сохраняю…', 'is-saving');
    updateAutosaveLabels();
    try {
      const value = raw === '' ? null : Number(raw);
      const updated = await invokeCommand('update_inventory_actual', { lineId: Number(lineId), actualQuantity: value });
      failedValues.delete(lineId);
      if (detail) {
        const idx = detail.lines.findIndex(l => l.id === lineId);
        if (idx >= 0) {
          // Не затираем более новый ввод пользователя в поле
          const input = $(`input[data-actual-id="${lineId}"]`);
          const inputHasNewer = input && input.value.trim() !== raw;
          if (!inputHasNewer) detail.lines[idx] = updated;
          if (input && !inputHasNewer) {
            input.className = `actual-input ${updated.actualQuantity === null ? '' : updated.discrepancy === 0 ? 'filled-ok' : 'filled-diff'}`;
            const cell = $(`[data-disc-cell="${lineId}"]`);
            if (cell) {
              cell.textContent = rowFeedbackHtml(updated);
              cell.className = updated.discrepancy === null ? 'num' : updated.discrepancy < 0 ? 'num negative strong-num' : updated.discrepancy > 0 ? 'num plus-num strong-num' : 'num';
            }
          }
        }
      }
      autosaveLabel = `Сохранено в ${nowTimeHms()}`;
    } catch (err) {
      failedValues.set(lineId, raw);
      autosaveLabel = `Ошибка сохранения: ${err.message}`;
      setAutosaveStatus(autosaveLabel, 'is-error');
      showToast('Факт не сохранён', err.message || 'Нажмите «Сохранить», чтобы повторить.', { isError: true });
    } finally {
      inFlightSaves--;
      updateAutosaveLabels();
      scheduleSummarySync();
    }
  }

  function scheduleSummarySync() {
    clearTimeout(summarySyncTimer);
    summarySyncTimer = setTimeout(async () => {
      if (!detail || detail.inventory.status !== 'draft' || inFlightSaves > 0 || pendingSaves.size > 0) return;
      try {
        const fresh = await invokeCommand('get_inventory', { id: detail.inventory.id });
        detail.inventory = fresh.inventory;
        detail.summary = fresh.summary;
        updateSummaryWidgets();
      } catch {}
    }, 320);
  }

  async function flushAllSaves() {
    clearTimeout(summarySyncTimer);
    const queue = new Map();
    for (const [lineId, entry] of pendingSaves.entries()) {
      clearTimeout(entry.timer);
      queue.set(Number(lineId), entry.raw);
    }
    pendingSaves.clear();
    for (const [lineId, raw] of failedValues.entries()) queue.set(Number(lineId), raw);

    if (detail) {
      for (const input of document.querySelectorAll('#inventoryLinesBody input[data-actual-id]')) {
        const lid = Number(input.dataset.actualId);
        const line = detail.lines.find(l => l.id === lid);
        if (!line) continue;
        const currentVal = input.value.trim() === '' ? null : Number(input.value.trim());
        const serverVal = line.actualQuantity;
        if (currentVal !== serverVal) queue.set(lid, input.value.trim());
      }
    }

    for (const [lid, raw] of queue.entries()) {
      if (raw !== '' && !/^\d+$/.test(raw)) {
        showDetailError('Фактическое количество должно быть целым числом не меньше 0 (или пустым полем). Проверьте выделенные поля.');
        throw new Error('validation');
      }
      await saveOneLine(lid, raw);
    }
    if (detail) {
      const fresh = await invokeCommand('get_inventory', { id: detail.inventory.id });
      detail = fresh;
    }
  }

  function showDetailError(text) {
    const el = $('#invDetailError');
    if (el) { el.textContent = text; el.hidden = false; }
  }

  function scheduleLineSave(lineId, inputEl, raw) {
    const line = detail?.lines.find(l => l.id === lineId);
    if (!line || isClosed()) return;

    if (raw !== '' && !/^\d+$/.test(raw)) {
      invalidLines.set(lineId, raw);
      inputEl.classList.add('is-invalid');
      showDetailError(`Строка «${line.toolName} · ${line.mechanicFullName}»: укажите целое неотрицательное число (например, 0) или очистите поле.`);
      return;
    }
    invalidLines.delete(lineId);
    inputEl.classList.remove('is-invalid');
    if ($('#invDetailError')) $('#invDetailError').hidden = true;

    const version = (lineVersions.get(lineId) || 0) + 1;
    lineVersions.set(lineId, version);

    // Мгновенный предпросмотр расхождения в строке (расчёт подтверждается ответом Rust)
    const val = raw === '' ? null : Number(raw);
    const disc = val === null ? null : val - line.accountingQuantity;
    inputEl.className = `actual-input ${val === null ? '' : disc === 0 ? 'filled-ok' : 'filled-diff'}`;
    const cell = $(`[data-disc-cell="${lineId}"]`);
    if (cell) cell.textContent = disc === null ? '—' : fmtSigned(disc);

    failedValues.delete(lineId);
    const prevTimer = pendingSaves.get(lineId)?.timer;
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => {
      if (lineVersions.get(lineId) === version) saveOneLine(lineId, raw);
    }, 380);
    pendingSaves.set(lineId, { raw, version, timer });
    setAutosaveStatus('Есть изменения — автосохранение…', 'is-saving');
  }

  function openCreateModal() {
    openModal('Новая инвентаризация', 'Создание общей инвентаризации', `
      <form id="createInvForm" class="quick-modal-form" novalidate>
        <label>Дата инвентаризации — на неё рассчитывается учётное количество<input type="date" id="newInvDate" value="${esc(getBootstrap()?.today || todayLocalIso())}" required></label>
        <p>В ведомость автоматически попадут пары «механик — инструмент» с ненулевым учётным остатком на выбранную дату (включая скрытых механиков с остатком). Дополнительные пары с нулевым учётом можно будет добавить вручную.</p>
        <p class="form-error" id="createInvError" hidden></p>
        <div class="modal-actions end-actions"><button type="button" class="secondary-button" id="createInvCancel">Отмена</button><button type="submit" class="primary-button" id="createInvSubmit">Создать черновик</button></div>
      </form>
    `);
    $('#createInvCancel').onclick = closeModal;
    $('#createInvForm').onsubmit = async e => {
      e.preventDefault();
      await tryCreateInventory($('#newInvDate').value, false);
    };
  }

  async function tryCreateInventory(date, allowMultiple) {
    const errEl = $('#createInvError');
    try {
      const created = await invokeCommand('create_inventory', { inventoryDate: date, allowMultipleDrafts: allowMultiple });
      closeModal();
      listStatus = 'all';
      await app.refresh();
      await loadList();
      await openDetail(created.id);
      showToast('Черновик создан', `Инвентаризация от ${fmtDate(created.inventoryDate)}: автоматически добавлено строк — смотрите таблицу.`);
    } catch (err) {
      if (err.code === 'DRAFT_EXISTS') {
        const drafts = err.details?.drafts || [];
        const first = drafts[0];
        openModal('Уже есть открытый черновик', 'Незакрытая инвентаризация', `
          <div class="quick-modal-form">
            <p class="warning-lead">${esc(err.message)}</p>
            <div class="existing-drafts-list">${drafts.map(d => `<div class="existing-draft-item"><div><b>Черновик от ${fmtDate(d.inventoryDate)}</b><small>Заполнено ${d.filledCount} из ${d.lineCount} строк</small></div><button type="button" class="secondary-button" data-open-existing-draft="${d.id}">Открыть</button></div>`).join('')}</div>
            <div class="modal-actions end-actions"><button type="button" class="secondary-button" id="draftBackToDate">Изменить дату</button><button type="button" class="primary-button" id="createAnywayDraft">Создать ещё один</button></div>
          </div>
        `);
        $('#draftBackToDate').onclick = () => openCreateModalWithDate(date);
        $('#createAnywayDraft').onclick = () => tryCreateInventory(date, true);
        $$('[data-open-existing-draft]').forEach(btn => {
          btn.onclick = () => { closeModal(); app.navigate('inventories', { id: Number(btn.dataset.openExistingDraft) }); };
        });
        void first;
      } else if (errEl) {
        errEl.textContent = err.message || 'Не удалось создать инвентаризацию.';
        errEl.hidden = false;
      } else {
        showToast('Ошибка создания', err.message || 'Повторите попытку.', { isError: true });
      }
    }
  }

  function openCreateModalWithDate(date) {
    openCreateModal();
    $('#newInvDate').value = date;
  }

  function openAddLineModal() {
    if (!detail || isClosed()) return;
    openModal('Ручная позиция в инвентаризации', 'Добавить пару «механик — инструмент»', `
      <form id="addInvLineForm" class="quick-modal-form" novalidate>
        <label>Механик<select id="addLineMech">${allMechanics().map(m => `<option value="${m.id}">${esc(m.fullName)}${m.isHidden ? ' (скрыт — явное добавление)' : ''}</option>`).join('')}</select></label>
        <label>Инструмент<select id="addLineTool">${(getBootstrap()?.tools || []).map(t => `<option value="${t.id}">${esc(t.name)} (${esc(t.unit)})</option>`).join('')}</select></label>
        <p>Можно добавить любую пару, даже если учётное количество равно 0 — это позволит зафиксировать излишек. Фактическое количество по добавленной строке нужно заполнить до закрытия.</p>
        <p class="form-error" id="addLineError" hidden></p>
        <div class="modal-actions end-actions"><button type="button" class="secondary-button" id="addLineCancel">Отмена</button><button type="submit" class="primary-button">Добавить в ведомость</button></div>
      </form>
    `);
    $('#addLineCancel').onclick = closeModal;
    $('#addInvLineForm').onsubmit = async e => {
      e.preventDefault();
      try {
        await invokeCommand('add_inventory_line', {
          inventoryId: currentId,
          mechanicId: Number($('#addLineMech').value),
          toolId: Number($('#addLineTool').value),
        });
        closeModal();
        lineFilters.onlyUnfilled = false;
        lineFilters.onlyDiscrepancy = false;
        $('#invOnlyUnfilled').checked = false;
        $('#invOnlyDiscrepancy').checked = false;
        await reloadDetail();
        showToast('Позиция добавлена', 'Введите фактическое количество в новой строке.');
      } catch (err) {
        const el = $('#addLineError');
        el.textContent = err.message || 'Не удалось добавить позицию.';
        el.hidden = false;
      }
    };
  }

  async function recalcFlow() {
    if (!detail || isClosed()) return;
    try {
      await flushAllSaves();
    } catch {
      showToast('Проверьте ввод фактических значений', 'Перед пересчётом исправьте некорректные поля.', { isError: true });
      return;
    }
    const inv = detail.inventory;
    openModal('Пересчёт учётного количества', 'Обновление учёта в черновике', `
      <div class="quick-modal-form">
        <div class="info-box">Учёт будет пересчитан по неотменённым операциям на дату инвентаризации <b>${fmtDate(inv.inventoryDate)}</b>. Сейчас срез учёта датирован <b>${fmtDateTime(inv.accountingAsOf)}</b>. Введённые фактические количества НЕ стираются.</div>
        <div class="modal-actions end-actions"><button type="button" class="secondary-button" id="recalcCancel1">Отмена</button><button type="button" class="primary-button" id="recalcStartBtn">Пересчитать</button></div>
      </div>
    `);
    $('#recalcCancel1').onclick = closeModal;
    $('#recalcStartBtn').onclick = async () => {
      try {
        const res = await invokeCommand('recalculate_inventory', { inventoryId: currentId, confirmChanges: false });
        if (!res.applied) {
          openModal('Подтверждение пересчёта', 'Учёт изменится в заполненных строках', `
            <div class="quick-modal-form">
              <div class="warning-box">По <b>${res.changedFilledCount}</b> позициям с уже введённым фактом учётное количество изменилось (всего учёт меняется в ${res.changedAccountingCount} строках). Фактические значения сохранятся, расхождения будут пересчитаны автоматически.</div>
              <p>Перепроверьте выделенные строки визуально после пересчёта.</p>
              <div class="modal-actions end-actions"><button type="button" class="secondary-button" id="recalcAbort">Отмена</button><button type="button" class="primary-button" id="recalcConfirmBtn">Применить, факт сохранить</button></div>
            </div>
          `);
          $('#recalcAbort').onclick = closeModal;
          $('#recalcConfirmBtn').onclick = async () => {
            try {
              const applied = await invokeCommand('recalculate_inventory', { inventoryId: currentId, confirmChanges: true });
              closeModal();
              const oldMap = new Map(detail.lines.map(l => [l.id, l.accountingQuantity]));
              detail = applied.detail;
              highlightedLineIds = new Set(detail.lines.filter(l => oldMap.get(l.id) !== l.accountingQuantity || !oldMap.has(l.id)).map(l => l.id));
              renderDetail();
              showToast('Учёт пересчитан', `Обновлено учётных количеств: ${applied.changedAccountingCount}, добавлено новых строк: ${applied.addedLines}. Факт сохранён.`);
            } catch (err) {
              showToast('Ошибка пересчёта', err.message, { isError: true });
            }
          };
          return;
        }
        closeModal();
        const oldMap = new Map(detail.lines.map(l => [l.id, l.accountingQuantity]));
        detail = res.detail;
        highlightedLineIds = new Set(detail.lines.filter(l => oldMap.get(l.id) !== l.accountingQuantity || !oldMap.has(l.id)).map(l => l.id));
        renderDetail();
        showToast('Учёт пересчитан', `Изменений учёта: ${res.changedAccountingCount}, новых строк: ${res.addedLines}.`);
      } catch (err) {
        closeModal();
        showToast('Не удалось пересчитать учёт', err.message, { isError: true });
      }
    };
  }

  async function closeInventoryFlow() {
    if (!detail || isClosed()) return;
    if (invalidLines.size > 0) {
      showDetailError('Перед закрытием исправьте поля фактического количества с некорректным значением.');
      return;
    }
    try {
      await flushAllSaves();
    } catch {
      showDetailError('Перед закрытием исправьте ошибки валидации фактических количеств.');
      return;
    }
    const fresh = await invokeCommand('get_inventory', { id: currentId });
    detail = fresh;
    const s = detail.summary;
    openModal('Закрытие инвентаризации', `Подтверждение закрытия от ${fmtDate(detail.inventory.inventoryDate)}`, `
      <div class="inv-mini-grid modal-summary-grid">
        <div class="inv-mini-card"><span>Проверено позиций</span><strong>${s.total}</strong><small>заполнено ${s.filled} из ${s.total}</small></div>
        <div class="inv-mini-card ${s.shortageCount ? 'coral-accent' : ''}"><span>С недостачей</span><strong>${s.shortageCount}</strong><small>факт меньше учёта</small></div>
        <div class="inv-mini-card ${s.surplusCount ? 'blue-accent' : ''}"><span>С излишком</span><strong>${s.surplusCount}</strong><small>факт больше учёта</small></div>
        <div class="inv-mini-card ${s.discrepancyCount ? 'coral-accent' : 'ok-accent'}"><span>Всего с расхождениями</span><strong>${s.discrepancyCount}</strong><small>позиций в акте расхождений</small></div>
      </div>
      ${s.remaining > 0
        ? `<p class="form-error close-blocker">Нельзя закрыть инвентаризацию: не заполнено позиций — ${s.remaining}. Заполните все строки, включая вручную добавленные и «0» при отсутствии инструмента.</p>
           <div class="modal-actions end-actions"><button type="button" class="secondary-button" id="closeCancelBtn">Продолжить заполнение</button><button type="button" class="primary-button" id="showUnfilledBtn">Показать незаполненные</button><button type="button" class="primary-button" disabled>Закрыть инвентаризацию</button></div>`
        : `<p class="note-block">После закрытия ведомость и акт расхождений будут доступны только для чтения. Названия, единицы и ФИО фиксируются в снимке. Остатки механиков и операции списания/выдачи <b>не изменяются</b>.</p>
           <p class="form-error" id="closeModalError" hidden></p>
           <div class="modal-actions end-actions"><button type="button" class="secondary-button" id="closeCancelBtn">Отмена</button><button type="button" class="primary-button" id="confirmCloseInvBtn">Закрыть инвентаризацию</button></div>`}
    `);
    $('#closeCancelBtn').onclick = closeModal;
    if (s.remaining > 0) {
      $('#showUnfilledBtn').onclick = () => {
        closeModal();
        lineFilters.onlyUnfilled = true;
        $('#invOnlyUnfilled').checked = true;
        renderLines();
      };
    } else {
      $('#confirmCloseInvBtn').onclick = async () => {
        $('#confirmCloseInvBtn').disabled = true;
        try {
          await invokeCommand('close_inventory', { id: currentId });
          closeModal();
          detail = await invokeCommand('get_inventory', { id: currentId });
          renderDetail();
          await app.refresh();
          showToast('Инвентаризация закрыта', `Проверено позиций: ${s.total}, расхождений: ${s.discrepancyCount}. Учётные остатки не изменены.`);
        } catch (err) {
          const el = $('#closeModalError');
          if (el) { el.textContent = err.message || 'Не удалось закрыть инвентаризацию.'; el.hidden = false; }
          $('#confirmCloseInvBtn').disabled = false;
        }
      };
    }
  }

  function init() {
    $('#createInventoryButton').addEventListener('click', openCreateModal);
    $$('[data-inv-status]').forEach(btn => btn.addEventListener('click', () => { listStatus = btn.dataset.invStatus; loadList(); }));
    $('#inventoriesListView').addEventListener('click', e => {
      const docBtn = e.target.closest('[data-inv-doc]');
      if (docBtn) {
        e.stopPropagation();
        app.navigate('documents', { kind: docBtn.dataset.invDoc, inventoryId: Number(docBtn.dataset.invDocId) });
        return;
      }
      const openBtn = e.target.closest('[data-open-inv-btn]');
      if (openBtn) { app.navigate('inventories', { id: Number(openBtn.dataset.openInvBtn) }); return; }
      const row = e.target.closest('[data-open-inv]');
      if (row) app.navigate('inventories', { id: Number(row.dataset.openInv) });
    });

    $('#backToInventories').addEventListener('click', showList);

    $('#inventoryDetailView').addEventListener('click', async e => {
      if (e.target.closest('#invAddLineBtn')) openAddLineModal();
      else if (e.target.closest('#invRecalcBtn')) recalcFlow();
      else if (e.target.closest('#invToDocsBtn')) {
        if (!detail) return;
        app.navigate('documents', { kind: 'inventory_statement', inventoryId: detail.inventory.id });
      } else if (e.target.closest('#invSaveBtn')) {
        try {
          await flushAllSaves();
          renderDetail();
          showToast('Черновик сохранён', 'Фактические значения записаны в базу и будут доступны после закрытия программы.');
        } catch {}
      } else if (e.target.closest('#invCloseBtn')) closeInventoryFlow();
      else if (e.target.closest('[data-go-doc]')) {
        app.navigate('documents', { kind: e.target.closest('[data-go-doc]').dataset.goDoc, inventoryId: currentId });
      }
    });

    $('#inventoryLinesBody').addEventListener('input', e => {
      const input = e.target.closest('[data-actual-id]');
      if (!input) return;
      scheduleLineSave(Number(input.dataset.actualId), input, input.value.trim());
    });

    $('#inventoryLinesBody').addEventListener('click', async e => {
      const delBtn = e.target.closest('[data-remove-line]');
      if (!delBtn || isClosed()) return;
      delBtn.disabled = true;
      try {
        await invokeCommand('remove_inventory_line', { lineId: Number(delBtn.dataset.removeLine) });
        await reloadDetail();
        showToast('Строка удалена', 'Вручную добавленная позиция удалена из черновика.');
      } catch (err) {
        showDetailError(err.message || 'Не удалось удалить строку.');
        delBtn.disabled = false;
      }
    });

    $('#invLineSearch').addEventListener('input', e => { lineFilters.query = e.target.value; renderLines(); });
    $('#invLineMechanicFilter').addEventListener('change', e => { lineFilters.mechanicId = e.target.value; renderLines(); });
    $('#invOnlyDiscrepancy').addEventListener('change', e => { lineFilters.onlyDiscrepancy = e.target.checked; renderLines(); });
    $('#invOnlyUnfilled').addEventListener('change', e => { lineFilters.onlyUnfilled = e.target.checked; renderLines(); });
    $('#invResetLineFilters').addEventListener('click', () => {
      lineFilters.query = ''; lineFilters.mechanicId = ''; lineFilters.onlyDiscrepancy = false; lineFilters.onlyUnfilled = false;
      $('#invLineSearch').value = ''; $('#invLineMechanicFilter').value = '';
      $('#invOnlyDiscrepancy').checked = false; $('#invOnlyUnfilled').checked = false;
      renderLines();
    });

    window.addEventListener('beforeunload', () => {
      for (const [lineId, entry] of pendingSaves.entries()) {
        clearTimeout(entry.timer);
        const actualQuantity = entry.raw === '' ? null : Number(entry.raw);
        if (Number.isInteger(actualQuantity) || entry.raw === '') {
          invokeCommand('update_inventory_actual', { lineId: Number(lineId), actualQuantity }).catch(() => {});
        }
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && pendingSaves.size) {
        for (const [lineId, entry] of pendingSaves.entries()) {
          clearTimeout(entry.timer);
          const actualQuantity = entry.raw === '' ? null : Number(entry.raw);
          pendingSaves.delete(lineId);
          invokeCommand('update_inventory_actual', { lineId: Number(lineId), actualQuantity }).catch(() => {});
        }
      }
    });
  }

  function render() {
    if ($('#inventoriesListView').hidden) {
      updateSummaryWidgets();
    } else {
      loadList();
    }
  }

  async function enter(params = {}) {
    if (params.id) {
      try { await openDetail(Number(params.id)); }
      catch (err) { showToast('Инвентаризация не открыта', err.message, { isError: true }); showList(); }
    } else {
      $('#inventoryDetailView').hidden = true;
      $('#inventoriesListView').hidden = false;
      await loadList();
      if (params.openCreate) openCreateModal();
    }
  }

  return { init, render, enter, flushAllSaves };
}
