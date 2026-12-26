import { invokeCommand, isDesktop } from '../tauri-bridge.js';
import { getBootstrap, allMechanics } from '../state.js';
import { $, $$, esc, fmtDate, showToast, mechanicOptions, openModal, closeModal } from '../ui.js';

export function createDocumentsSection(app) {
  let activeKind = 'tool_statement';
  let inventoriesCache = [];
  let selectedInventoryId = null;
  const paramState = {
    tool_statement: { mechanicChoice: 'all', includeZero: false, onlySpecial: false },
    inventory_statement: { inventoryId: null },
    discrepancy_act: { inventoryId: null, mechanicChoice: 'all' },
  };
  let previewTimer = null;
  let previewSeq = 0;
  let sectionActive = false;
  let lastFileName = '';
  let lastRequestArgs = null;
  let paramsRenderedFor = null;

  const kindTitles = {
    tool_statement: 'Ведомость инструмента у механиков',
    inventory_statement: 'Ведомость инвентаризации',
    discrepancy_act: 'Акт расхождений',
  };

  function defaultInventoryId(list) {
    const closed = list.find(i => i.status === 'closed');
    return (closed || list[0])?.id ?? null;
  }

  async function loadInventories() {
    inventoriesCache = await invokeCommand('list_inventories', { status: null });
    const defId = defaultInventoryId(inventoriesCache);
    for (const k of ['inventory_statement', 'discrepancy_act']) {
      const cur = paramState[k].inventoryId;
      if (!cur || !inventoriesCache.some(i => i.id === Number(cur))) paramState[k].inventoryId = defId;
    }
    selectedInventoryId = defId;
  }

  function inventorySelectOptions(selectedId) {
    if (!inventoriesCache.length) return '<option value="">Нет ни одной инвентаризации</option>';
    return inventoriesCache.map(inv => `<option value="${inv.id}" ${String(inv.id) === String(selectedId) ? 'selected' : ''}>${fmtDate(inv.inventoryDate)} — ${inv.status === 'draft' ? `Черновик (${inv.filledCount}/${inv.lineCount})` : 'Закрыта'} (№${inv.id})</option>`).join('');
  }

  function renderParamForm() {
    const b = getBootstrap();
    const paramsBody = $('#docParamsBody');
    paramsRenderedFor = activeKind;

    if (activeKind === 'tool_statement') {
      const st = paramState.tool_statement;
      $('#docParamsTitle').textContent = 'Форма 01 · параметры';
      paramsBody.innerHTML = `
        <div class="doc-form-stack">
          <label class="field"><span>Механики в документе</span><select id="p01Mech">${mechanicOptions(allMechanics(), st.mechanicChoice === 'all' ? null : Number(st.mechanicChoice), { includeHidden: true, allLabel: 'Все механики (активные и скрытые с остатком)' })}</select></label>
          <label class="check-label"><input type="checkbox" id="p01Zero" ${st.includeZero ? 'checked' : ''}> Включать нулевые остатки</label>
          <label class="check-label"><input type="checkbox" id="p01Special" ${st.onlySpecial ? 'checked' : ''}> Только специнструмент</label>
          <div class="info-box small-info">Формируется по текущим учётным остаткам (все неотменённые операции). Итоги количества приводятся раздельно по каждой единице измерения.</div>
        </div>`;
      $('#p01Mech').addEventListener('change', e => { paramState.tool_statement.mechanicChoice = e.target.value || 'all'; schedulePreview(); });
      $('#p01Zero').addEventListener('change', e => { paramState.tool_statement.includeZero = e.target.checked; schedulePreview(); });
      $('#p01Special').addEventListener('change', e => { paramState.tool_statement.onlySpecial = e.target.checked; schedulePreview(); });
    } else if (activeKind === 'inventory_statement') {
      const st = paramState.inventory_statement;
      $('#docParamsTitle').textContent = 'Форма 02 · параметры';
      paramsBody.innerHTML = `
        <div class="doc-form-stack">
          <label class="field"><span>Инвентаризация</span><select id="p02Inv">${inventorySelectOptions(st.inventoryId)}</select></label>
          <div class="info-box small-info">Формируется по выбранному черновику или закрытой инвентаризации. Для черновика на форме стоит плашка «Черновик, не закрыта». Незаполненный факт выводится прочерком «—», а не нулём.</div>
          <button type="button" class="text-button left-text-btn" id="openSelectedInvLink">Открыть карточку инвентаризации →</button>
        </div>`;
      $('#p02Inv').addEventListener('change', e => { paramState.inventory_statement.inventoryId = Number(e.target.value) || null; schedulePreview(); });
      $('#openSelectedInvLink').addEventListener('click', () => {
        if (st.inventoryId) app.navigate('inventories', { id: st.inventoryId });
      });
    } else {
      const st = paramState.discrepancy_act;
      $('#docParamsTitle').textContent = 'Форма 03 · параметры';
      paramsBody.innerHTML = `
        <div class="doc-form-stack">
          <label class="field"><span>Инвентаризация</span><select id="p03Inv">${inventorySelectOptions(st.inventoryId)}</select></label>
          <label class="field"><span>Область акта</span><select id="p03Mech"><option value="all" ${st.mechanicChoice === 'all' ? 'selected' : ''}>Все механики (общий акт)</option>${allMechanics().map(m => `<option value="${m.id}" ${String(st.mechanicChoice) === String(m.id) ? 'selected' : ''}>${esc(m.fullName)}${m.isHidden ? ' (скрыт)' : ''}</option>`).join('')}</select></label>
          <div class="info-box small-info">В акт попадают только строки с расхождением ≠ 0. По черновику добавляется пометка «Предварительные данные, инвентаризация не закрыта». При выборе одного механика добавляется строка подписи «Механик».</div>
          <p class="note-inline-danger">Расхождения фиксируются в акте и не создают операций, не меняют учётные остатки и не формируют задолженность.</p>
        </div>`;
      $('#p03Inv').addEventListener('change', e => { paramState.discrepancy_act.inventoryId = Number(e.target.value) || null; schedulePreview(); });
      $('#p03Mech').addEventListener('change', e => { paramState.discrepancy_act.mechanicChoice = e.target.value || 'all'; schedulePreview(); });
    }
    void b;
  }

  function buildRequestArgs() {
    if (activeKind === 'tool_statement') {
      const st = paramState.tool_statement;
      const one = st.mechanicChoice !== 'all' && st.mechanicChoice !== '';
      return {
        kind: activeKind,
        inventoryId: null,
        mechanicId: one ? Number(st.mechanicChoice) : null,
        includeZero: st.includeZero,
        onlySpecial: st.onlySpecial,
        allMechanics: !one,
      };
    }
    if (activeKind === 'inventory_statement') {
      return { kind: activeKind, inventoryId: paramState.inventory_statement.inventoryId, mechanicId: null, includeZero: false, onlySpecial: false, allMechanics: true };
    }
    const st = paramState.discrepancy_act;
    const one = st.mechanicChoice !== 'all' && st.mechanicChoice !== '';
    return {
      kind: activeKind,
      inventoryId: st.inventoryId,
      mechanicId: one ? Number(st.mechanicChoice) : null,
      includeZero: false,
      onlySpecial: false,
      allMechanics: !one,
    };
  }

  function clearPreviewContent() {
    const frame = $('#docPreviewFrame');
    if (!frame) return;
    frame.removeAttribute('srcdoc');
    frame.src = 'about:blank';
  }

  function schedulePreview() {
    previewSeq += 1;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      previewTimer = null;
      loadPreview();
    }, 180);
  }

  async function loadPreview() {
    previewSeq += 1;
    const seq = previewSeq;
    clearTimeout(previewTimer);
    previewTimer = null;
    const args = buildRequestArgs();
    lastRequestArgs = args;
    $('#docPreviewTitle').textContent = kindTitles[activeKind];
    $('#docExportResult').hidden = true;
    const frame = $('#docPreviewFrame');
    if (activeKind !== 'tool_statement' && !args.inventoryId) {
      frame.srcdoc = `<body style="font-family:Manrope,Arial,sans-serif;padding:40px;color:#172033"><h3 style="margin:0 0 10px">Выберите инвентаризацию</h3><p style="color:#647189">Создайте инвентаризацию в разделе «Инвентаризации» или выберите существующую в панели параметров слева.</p></body>`;
      $('#docDraftBanner').hidden = true;
      $('#docPreviewBadge').hidden = true;
      return;
    }

    try {
      const res = await invokeCommand('render_document_preview', args);
      if (seq !== previewSeq || !sectionActive) return;
      lastFileName = res.fileName;
      frame.srcdoc = res.html;
      const inv = args.inventoryId ? inventoriesCache.find(i => i.id === Number(args.inventoryId)) : null;
      const draft = Boolean(inv && inv.status === 'draft');
      const badge = $('#docPreviewBadge');
      badge.hidden = !draft;
      badge.textContent = draft ? 'Черновик' : 'Готово к печати';
      badge.classList.toggle('draft-badge', draft);
      const banner = $('#docDraftBanner');
      if (activeKind === 'discrepancy_act' && draft) {
        banner.textContent = 'Предварительные данные, инвентаризация не закрыта. Незаполненные строки в акт не включены.';
        banner.hidden = false;
      } else if (draft) {
        banner.textContent = 'Документ сформирован по незакрытому черновику инвентаризации — на форме есть отметка статуса.';
        banner.hidden = false;
      } else {
        banner.hidden = true;
      }
    } catch (err) {
      if (seq !== previewSeq || !sectionActive) return;
      frame.srcdoc = `<body style="font-family:Manrope,Arial,sans-serif;padding:36px;color:#b6382b"><h3 style="margin-top:0">Не удалось сформировать предпросмотр</h3><p>${esc(err.message || 'Повторите попытку.')}</p></body>`;
    }
  }

  function selectKind(kind) {
    if (!(kind in kindTitles)) return;
    activeKind = kind;
    $$('#docPickerGrid .doc-card').forEach(c => c.classList.toggle('active', c.dataset.docKind === kind));
    renderParamForm();
    schedulePreview();
  }

  async function exportPdf() {
    const btn = $('#exportPdfButton');
    btn.disabled = true;
    const resultBox = $('#docExportResult');
    resultBox.hidden = true;
    try {
      const args = buildRequestArgs();
      const res = await invokeCommand('export_document_pdf', { ...args, targetPath: null });
      resultBox.innerHTML = `
        <div class="export-success-card">
          <b>PDF сохранён</b>
          <input type="text" readonly value="${esc(res.path)}" title="${esc(res.path)}" class="path-readonly-input">
          <button type="button" class="secondary-button full" id="openSavedPdfFolder">Показать в папке</button>
        </div>`;
      resultBox.hidden = false;
      $('#openSavedPdfFolder').onclick = () => invokeCommand('open_file_location', { path: res.path }).catch(err => showToast('Не удалось открыть папку', err.message, { isError: true }));
      showToast('PDF сохранён', res.path);
    } catch (err) {
      const msg = err.message || 'Не удалось сформировать PDF.';
      if (!/отменено пользователем|Диалог выбора файла закрыт/i.test(msg)) {
        resultBox.innerHTML = `<div class="export-error-card">${esc(msg)}</div>`;
        resultBox.hidden = false;
        showToast('Экспорт PDF не выполнен', msg, { isError: true });
      } else {
        showToast('Сохранение отменено', 'Файл PDF не создавался — вы отменили выбор места сохранения.', { isError: false });
      }
    } finally {
      btn.disabled = false;
    }
  }

  async function printCurrent() {
    const btn = $('#printDocButton');
    btn.disabled = true;
    try {
      const args = buildRequestArgs();
      await invokeCommand('print_document', args);
      showToast('Диалог печати открыт', 'Проверьте настройки принтера в открывшемся окне печати Windows (формат A4, фоновая печать включена).');
    } catch (err) {
      const msg = err.message || 'Повторите попытку.';
      if (/Диалог печати уже открыт/i.test(msg)) {
        showToast('Диалог печати уже открыт', 'Завершите или отмените текущий диалог печати либо закройте окно печати.', { isError: false });
      } else {
        showToast('Печать не запущена', msg, { isError: true });
      }
    } finally {
      btn.disabled = false;
    }
  }

  function init() {
    $$('#docPickerGrid .doc-card').forEach(card => {
      card.addEventListener('click', () => selectKind(card.dataset.docKind));
    });
    $('#refreshDocPreview').addEventListener('click', loadPreview);
    $('#exportPdfButton').addEventListener('click', exportPdf);
    $('#printDocButton').addEventListener('click', printCurrent);
    void isDesktop;
  }

  async function leave() {
    sectionActive = false;
    previewSeq += 1;
    clearTimeout(previewTimer);
    previewTimer = null;
    clearPreviewContent();
  }

  async function enter(params = {}) {
    sectionActive = true;
    try {
      await loadInventories();
    } catch (err) {
      showToast('Ошибка списка инвентаризаций', err.message, { isError: true });
    }
    if (!sectionActive || app.currentPage !== 'documents') return;
    if (params.kind && kindTitles[params.kind]) {
      activeKind = params.kind;
      if (params.inventoryId) {
        if (activeKind === 'inventory_statement') paramState.inventory_statement.inventoryId = Number(params.inventoryId);
        if (activeKind === 'discrepancy_act') paramState.discrepancy_act.inventoryId = Number(params.inventoryId);
      }
      paramsRenderedFor = null;
    }
    if (paramsRenderedFor !== activeKind) renderParamForm();
    else {
      // Обновляем списки инвентаризаций в селектах с сохранением выбора
      if (activeKind === 'inventory_statement') $('#p02Inv').innerHTML = inventorySelectOptions(paramState.inventory_statement.inventoryId);
      if (activeKind === 'discrepancy_act') $('#p03Inv').innerHTML = inventorySelectOptions(paramState.discrepancy_act.inventoryId);
    }
    $$('#docPickerGrid .doc-card').forEach(c => c.classList.toggle('active', c.dataset.docKind === activeKind));
    await loadPreview();
  }

  return { init, render: () => {}, enter, leave };
}
