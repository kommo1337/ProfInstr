import { invokeCommand } from './tauri-bridge.js';
import { getBootstrap, allMechanics } from './state.js';
import { toolArt } from './tool-art.js';
import { cachedPhotoUrl, clearPhotoCache, loadPhotoData } from './photos-ui.js';
import {
  $, $$, esc, fmtNum, fmtDate, fmtDateTime, KIND_META, openModal, closeModal, confirmDialog,
  showToast, mechanicOptions, toolOptions, todayLocalIso, openLightbox,
} from './ui.js';

export function createDialogs(app) {
  function currentBalanceFor(toolId, mechanicId) {
    const b = getBootstrap();
    const row = b?.balances?.find(r => r.toolId === Number(toolId) && r.mechanicId === Number(mechanicId));
    return row ? row.quantity : 0;
  }

  function openQuickOperation(toolId = null, kind = 'issue', options = {}) {
    const b = getBootstrap();
    const activeMechanics = b?.mechanics || [];
    const tools = b?.tools || [];
    if (!activeMechanics.length || !tools.length) {
      openModal('Быстрая операция', 'Нужны механики и инструменты', `<div class="help-list"><div><b>Заполните справочники</b>Для проведения операции нужен хотя бы один активный механик и одно наименование инструмента.</div><div class="modal-actions"><button class="primary-button" type="button" id="goAddMech">Перейти к механикам</button><button class="secondary-button" type="button" id="goAddTool">К инструментам</button></div></div>`);
      $('#goAddMech').onclick = () => { closeModal(); app.navigate('mechanics'); };
      $('#goAddTool').onclick = () => { closeModal(); app.navigate('tools'); };
      return;
    }

    let selectedKind = kind in KIND_META ? kind : 'issue';
    const initialToolId = toolId || tools[0].id;
    const initialMechId = options.mechanicId || activeMechanics[0].id;
    const initialDate = options.operationDate || b.today || todayLocalIso();

    openModal('Операция с инструментом', `${KIND_META[selectedKind].label}: выбор параметров`, `
      <form id="quickModalForm" class="quick-modal-form" novalidate>
        <div class="segmented" role="group" aria-label="Вид операции">
          ${Object.entries(KIND_META).map(([k, m]) => `<button class="mode-button ${k === selectedKind ? 'active' : ''}" type="button" data-qmode="${k}">${m.label}</button>`).join('')}
        </div>
        <label>Механик (только активные)<select name="mechanicId" id="quickModalMech" required>${mechanicOptions(activeMechanics, initialMechId)}</select></label>
        <label>Инструмент<select name="toolId" id="quickModalTool" required>${toolOptions(tools, initialToolId)}</select></label>
        <div class="quick-two">
          <label>Количество<input name="quantity" id="quickModalQty" type="number" min="1" step="1" value="1" required></label>
          <label>Дата операции<input name="operationDate" id="quickModalDate" type="date" value="${esc(initialDate)}" required></label>
        </div>
        <p id="quickModalBalanceInfo"></p>
        <p class="form-error" id="quickModalError" hidden></p>
        <div class="modal-actions end-actions"><button class="secondary-button" type="button" id="quickModalCancel">Отмена</button><button class="primary-button" id="quickModalSubmit" type="submit">${KIND_META[selectedKind].buttonLabel}</button></div>
      </form>
    `);

    const refreshInfo = () => {
      const tid = Number($('#quickModalTool').value);
      const mid = Number($('#quickModalMech').value);
      const tool = tools.find(t => t.id === tid);
      const q = currentBalanceFor(tid, mid);
      $('#quickModalBalanceInfo').innerHTML = `Текущий остаток: <b class="${q < 0 ? 'negative' : ''}">${fmtNum(q)} ${esc(tool?.unit || '')}</b>. Изменение за 1 ${esc(tool?.unit || 'шт.')} — ${KIND_META[selectedKind].sign > 0 ? '+' : '−'}1. Отрицательный результат не блокируется.`;
      $('#quickModalSubmit').textContent = KIND_META[selectedKind].buttonLabel;
    };
    $$('#quickModalForm [data-qmode]').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedKind = btn.dataset.qmode;
        $$('#quickModalForm [data-qmode]').forEach(x => x.classList.toggle('active', x === btn));
        refreshInfo();
      });
    });
    $('#quickModalTool').addEventListener('change', refreshInfo);
    $('#quickModalMech').addEventListener('change', refreshInfo);
    $('#quickModalCancel').addEventListener('click', closeModal);
    refreshInfo();

    $('#quickModalForm').addEventListener('submit', async e => {
      e.preventDefault();
      const errEl = $('#quickModalError');
      errEl.hidden = true;
      const submitBtn = $('#quickModalSubmit');
      submitBtn.disabled = true;
      try {
        const res = await invokeCommand('create_operation', {
          kind: selectedKind,
          toolId: Number($('#quickModalTool').value),
          mechanicId: Number($('#quickModalMech').value),
          quantity: $('#quickModalQty').value,
          operationDate: $('#quickModalDate').value,
        });
        const mName = activeMechanics.find(m => m.id === Number(res.operation.mechanicId))?.fullName || '';
        closeModal();
        await app.refresh();
        if (typeof options.onSuccess === 'function') options.onSuccess();
        showToast(`${KIND_META[selectedKind].label} проведена`, `У механика ${mName} теперь ${fmtNum(res.balance)} ${res.operation.unit}`, {
          undoable: true,
          onUndo: () => cancelOperationById(res.operation.id),
        });
      } catch (err) {
        errEl.textContent = err.message || 'Не удалось провести операцию.';
        errEl.hidden = false;
        submitBtn.disabled = false;
      }
    });
  }

  async function cancelOperationById(operationId) {
    try {
      const res = await invokeCommand('cancel_operation', { operationId });
      await app.refresh();
      showToast('Операция отменена', `Учётное количество пересчитано: теперь ${fmtNum(res.balance)} ${res.operation.unit}. Запись остаётся в истории`, { undoable: false });
      app.notifyDataChanged();
    } catch (err) {
      showToast('Не удалось отменить', err.message || 'Повторите попытку.', { undoable: false, isError: true });
    }
  }

  async function confirmCancelOperation(op) {
    const ok = await confirmDialog({
      title: 'Отменить операцию?',
      message: `${KIND_META[op.kind]?.label || op.kind} · ${op.mechanicFullName} · ${op.toolName}, количество ${op.kind === 'issue' ? '+' : '−'}${op.quantity}. Операция останется в истории с пометкой «Отменена» и перестанет влиять на остатки. Повторная отмена будет невозможна.`,
      confirmText: 'Отменить операцию',
      cancelText: 'Оставить проведённой',
      danger: true,
    });
    if (!ok) return false;
    await cancelOperationById(op.id);
    return true;
  }

  function openMechanicEditor(mechanic = null) {
    const isEdit = Boolean(mechanic);
    openModal(isEdit ? 'Справочник механиков' : 'Новый механик', isEdit ? 'Изменить ФИО механика' : 'Добавление механика', `
      <form id="mechanicForm" class="quick-modal-form" novalidate>
        <label>ФИО механика<input name="fullName" id="mechanicFullNameInput" type="text" maxlength="150" value="${esc(mechanic?.fullName || '')}" placeholder="Например: Иванов Иван Сергеевич" required></label>
        <p>Переименование не меняет принадлежность ранее проведённых операций. Механик не удаляется физически — при необходимости его можно скрыть.</p>
        <p class="form-error" id="mechanicFormError" hidden></p>
        <div class="modal-actions end-actions"><button class="secondary-button" type="button" id="mechanicCancelBtn">Отмена</button><button class="primary-button" type="submit">${isEdit ? 'Сохранить ФИО' : 'Добавить механика'}</button></div>
      </form>
    `);
    $('#mechanicFullNameInput').focus();
    $('#mechanicCancelBtn').onclick = closeModal;
    $('#mechanicForm').addEventListener('submit', async e => {
      e.preventDefault();
      const fullName = $('#mechanicFullNameInput').value;
      const errEl = $('#mechanicFormError');
      errEl.hidden = true;
      try {
        if (isEdit) {
          await invokeCommand('update_mechanic', { id: mechanic.id, fullName });
        } else {
          await invokeCommand('create_mechanic', { fullName });
        }
        closeModal();
        await app.refresh();
        showToast(isEdit ? 'ФИО обновлено' : 'Механик добавлен', fullName.trim());
      } catch (err) {
        errEl.textContent = err.message || 'Проверьте ФИО.';
        errEl.hidden = false;
      }
    });
  }

  function photoManagerHtml(tool) {
    if (!tool.photos?.length) {
      return `<div class="photo-manager-empty"><div class="photo-empty-art">${toolArt(tool)}</div><p>Фотографий пока нет — в списке отображается схематичный значок. Добавьте JPG, PNG или WebP: файлы копируются в папку ProfInst, поэтому удаление исходника из «Загрузок» не повредит карточку.</p></div>`;
    }
    return `<div class="photo-manage-grid">${tool.photos.map((p, idx) => {
      const url = cachedPhotoUrl(p.id);
      return `<div class="photo-manage-card ${p.isPrimary ? 'is-primary' : ''}">
        <div class="photo-manage-preview" data-pm-photo="${p.id}" title="Нажмите для увеличения">${url ? `<img src="${url}" alt="${esc(tool.name)}">` : toolArt(tool)}<button type="button" class="photo-zoom-hint" data-pm-zoom="${p.id}" aria-label="Увеличить">⤢</button></div>
        <div class="photo-manage-meta"><span>${idx + 1} фото ${p.isPrimary ? '<b class="primary-tag">основная</b>' : ''}</span></div>
        <div class="photo-manage-btns">
          <button type="button" class="mini-btn" data-pm-left="${p.id}" ${idx === 0 ? 'disabled' : ''} title="Раньше">←</button>
          <button type="button" class="mini-btn" data-pm-right="${p.id}" ${idx === tool.photos.length - 1 ? 'disabled' : ''} title="Позже">→</button>
          ${p.isPrimary ? '' : `<button type="button" class="mini-btn grow-btn" data-pm-main="${p.id}">Основная</button>`}
          <button type="button" class="mini-btn danger-mini" data-pm-del="${p.id}" title="Удалить из карточки">×</button>
        </div>
      </div>`;
    }).join('')}</div>`;
  }

  function openToolEditor(toolId = null) {
    const b = getBootstrap();
    const existing = toolId ? b?.tools?.find(t => t.id === Number(toolId)) : null;
    const isEdit = Boolean(existing);
    let currentTool = existing ? { ...existing } : null;

    openModal(isEdit ? 'Карточка инструмента' : 'Новый инструмент', isEdit ? currentTool.name : 'Добавление инструмента', `
      <div class="tool-editor-grid">
        <form id="toolEditorForm" class="quick-modal-form" novalidate>
          <label>Название инструмента<input id="teName" type="text" maxlength="200" value="${esc(currentTool?.name || '')}" placeholder="Например: Динамометрический ключ 1/2&quot;" required></label>
          <label>Единица измерения
            <input id="teUnit" list="unitDatalist" type="text" maxlength="30" value="${esc(currentTool?.unit || 'шт.')}" required>
            <datalist id="unitDatalist"><option value="шт."></option><option value="компл."></option><option value="набор"></option><option value="пара"></option></datalist>
          </label>
          <label class="check-label large-check"><input id="teSpecial" type="checkbox" ${currentTool?.isSpecial ? 'checked' : ''}> Специнструмент (отметка «Спец.» в каталоге и документах)</label>
          ${isEdit ? `<div class="tool-stats-info"><span>Общее количество у всех механиков (вкл. скрытых): <b class="${currentTool.totalQuantity < 0 ? 'negative' : ''}">${fmtNum(currentTool.totalQuantity)} ${esc(currentTool.unit)}</b></span><span>Механиков с ненулевым остатком: <b>${currentTool.nonzeroCount}</b></span></div>` : '<p>После сохранения карточки сразу откроется раздел фотографий — можно будет добавить одну или несколько фотографий.</p>'}
          <p class="form-error" id="teError" hidden></p>
          <div class="modal-actions te-submit-actions">
            ${isEdit ? `<button type="button" class="secondary-button danger-outline" id="teDeleteBtn">Удалить инструмент</button>` : ''}
            <span class="flex-spacer"></span>
            <button type="button" class="secondary-button" id="teCancelBtn">Закрыть</button>
            <button type="submit" class="primary-button" id="teSaveBtn">${isEdit ? 'Сохранить изменения' : 'Сохранить инструмент'}</button>
          </div>
        </form>
        <section class="photo-manager-section">
          <div class="photo-manager-head"><div><span class="section-label">Фотографии</span><strong>Файлы хранятся внутри ProfInst</strong></div><button type="button" class="secondary-button" id="teAddPhotosBtn">${isEdit ? '+ Добавить фото' : 'Добавить фото (после сохранения)'}</button></div>
          <div id="photoManagerWrap">${isEdit ? photoManagerHtml(currentTool) : '<p class="preview-empty">Сначала сохраните название, единицу измерения и признак специнструмента — затем добавьте фотографии.</p>'}</div>
        </section>
      </div>
    `, { wide: isEdit });

    const redrawPhotosOnly = async () => {
      if (!currentTool) return;
      const latest = (getBootstrap()?.tools || []).find(t => t.id === currentTool.id) || currentTool;
      currentTool = { ...latest, photos: latest.photos || currentTool.photos };
      await Promise.all(currentTool.photos.map(p => loadPhotoData(p.id)));
      const wrap = $('#photoManagerWrap');
      if (wrap) wrap.innerHTML = photoManagerHtml(currentTool);
      app.sections?.tools?.render?.(getBootstrap());
    };
    redrawPhotosOnly();

    $('#teCancelBtn').onclick = closeModal;

    $('#teAddPhotosBtn').onclick = async () => {
      const errEl = $('#teError');
      errEl.hidden = true;
      if (!currentTool) {
        $('#toolEditorForm').requestSubmit();
        return;
      }
      $('#teAddPhotosBtn').disabled = true;
      try {
        await invokeCommand('add_tool_photos', { toolId: currentTool.id, sourcePaths: null });
        await app.refresh();
        await redrawPhotosOnly();
        showToast('Фотографии добавлены', 'Файлы скопированы во внутреннее хранилище ProfInst.');
      } catch (err) {
        errEl.textContent = err.message || 'Не удалось добавить фотографии.';
        errEl.hidden = false;
      } finally {
        const btn = $('#teAddPhotosBtn');
        if (btn) btn.disabled = false;
      }
    };

    $('#photoManagerWrap')?.addEventListener('click', async e => {
      if (!currentTool) return;
      const errEl = $('#teError');
      errEl.hidden = true;
      const ids = currentTool.photos.map(p => p.id);
      try {
        const left = e.target.closest('[data-pm-left]');
        const right = e.target.closest('[data-pm-right]');
        const main = e.target.closest('[data-pm-main]');
        const del = e.target.closest('[data-pm-del]');
        const zoom = e.target.closest('[data-pm-zoom]');
        if (zoom || e.target.closest('.photo-manage-preview')) {
          const targetEl = zoom || e.target.closest('.photo-manage-preview');
          const idVal = Number(targetEl.dataset.pmZoom || targetEl.dataset.pmPhoto);
          const url = cachedPhotoUrl(idVal);
          if (url) openLightbox(url, currentTool.name);
          return;
        }
        if (left || right) {
          const pid = Number((left || right).dataset.pmLeft || (right || right).dataset.pmRight);
          const idx = ids.indexOf(pid);
          const swap = left ? idx - 1 : idx + 1;
          if (swap >= 0 && swap < ids.length) {
            [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
            currentTool.photos = await invokeCommand('reorder_tool_photos', { toolId: currentTool.id, photoIds: ids });
          }
        } else if (main) {
          currentTool.photos = await invokeCommand('set_primary_photo', { photoId: Number(main.dataset.pmMain) });
        } else if (del) {
          await invokeCommand('remove_tool_photo', { photoId: Number(del.dataset.pmDel) });
          clearPhotoCache();
        } else return;
        await app.refresh();
        await redrawPhotosOnly();
      } catch (err) {
        errEl.textContent = err.message || 'Не удалось изменить фотографии.';
        errEl.hidden = false;
      }
    });

    $('#toolEditorForm').addEventListener('submit', async e => {
      e.preventDefault();
      const errEl = $('#teError');
      errEl.hidden = true;
      $('#teSaveBtn').disabled = true;
      try {
        if (isEdit && currentTool) {
          const updated = await invokeCommand('update_tool', {
            id: currentTool.id, name: $('#teName').value, unit: $('#teUnit').value, isSpecial: $('#teSpecial').checked,
          });
          currentTool = { ...currentTool, ...updated };
          await app.refresh();
          $('#modalTitle').textContent = updated.name;
          showToast('Карточка обновлена', `${updated.name} · ${updated.unit}`);
          $('#teSaveBtn').disabled = false;
        } else {
          const created = await invokeCommand('create_tool', {
            name: $('#teName').value, unit: $('#teUnit').value, isSpecial: $('#teSpecial').checked,
          });
          await app.refresh();
          showToast('Инструмент добавлен', `${created.name} — теперь можно добавить фотографии.`);
          openToolEditor(created.id);
        }
      } catch (err) {
        errEl.textContent = err.message || 'Проверьте поля карточки.';
        errEl.hidden = false;
        $('#teSaveBtn').disabled = false;
      }
    });

    if (isEdit) {
      $('#teDeleteBtn').onclick = async () => {
        const ok = await confirmDialog({
          title: 'Удалить инструмент из справочника?',
          message: 'Инструмент и его скопированные фотографии будут удалены безвозвратно. Это возможно только если у него нет операций и строк в инвентаризациях.',
          confirmText: 'Удалить',
          cancelText: 'Оставить',
          danger: true,
        });
        if (!ok) return;
        try {
          await invokeCommand('delete_tool', { id: currentTool.id });
          clearPhotoCache();
          closeModal();
          await app.refresh();
          showToast('Инструмент удалён', 'Карточка и копии фотографий удалены из хранилища.');
        } catch (err) {
          const errEl = $('#teError');
          if (errEl) {
            errEl.textContent = err.message || 'Удаление запрещено.';
            errEl.hidden = false;
          }
        }
      };
    }
  }

  function openMechanicBalanceList(mechanicId, options = {}) {
    const state = { query: '', includeZero: false, onlyNeg: Boolean(options.onlyNegative), ...options };

    async function draw() {
      const b = getBootstrap();
      const mech = allMechanics().find(m => m.id === Number(mechanicId));
      const name = mech?.fullName || 'Механик';
      const data = await invokeCommand('get_balances', {
        date: null, mechanicId: Number(mechanicId), toolId: null, includeZero: true, onlyNegative: false, search: null,
      });
      if ($('#mechanicModalWrap')) renderRows();
      function renderRows() {
        const rows = data.rows.filter(r =>
          (state.includeZero || r.quantity !== 0) &&
          (!state.onlyNeg || r.quantity < 0) &&
          (!state.query || r.toolName.toLowerCase().includes(state.query.toLowerCase()))
        );
        const wrap = $('#mechanicModalWrap');
        if (!wrap) return;
        wrap.innerHTML = `
          <div class="mechanic-modal-tools">
            <label class="search-box"><input type="search" id="modalBalanceSearch" placeholder="Найти инструмент…" value="${esc(state.query)}"></label>
            <button type="button" class="negative-filter-button ${state.onlyNeg ? 'active' : ''}" id="modalOnlyNegative">Только минусы</button>
            <button type="button" class="zero-filter-button ${state.includeZero ? 'active' : ''}" id="modalIncludeZero">С нулевыми</button>
          </div>
          <p class="mechanic-modal-count">${esc(name)}${mech?.isHidden ? ' · скрыт из выбора новых операций' : ''} · показано ${rows.length} позиций. Отрицательный остаток выделен красным и знаком «−».</p>
          <div class="mechanic-full-list">
            ${rows.map(r => `<div class="mechanic-full-row"><span>${esc(r.toolName)}${r.isSpecial ? '<em>спец.</em>' : ''}</span><b class="${r.quantity < 0 ? 'negative' : ''}">${fmtNum(r.quantity)}<small>${esc(r.unit)}</small></b><div>${mech?.isHidden ? '' : `<button type="button" data-modal-quick="${r.toolId}" data-kind="issue" title="Выдать">+</button><button type="button" data-modal-quick="${r.toolId}" data-kind="return" title="Возврат">−</button>`}</div></div>`).join('') || '<p class="preview-empty">По выбранным условиям позиций нет</p>'}
          </div>`;
        const searchEl = $('#modalBalanceSearch');
        searchEl.addEventListener('input', e => {
          state.query = e.target.value;
          const pos = e.target.selectionStart;
          renderRows();
          const next = $('#modalBalanceSearch');
          next.focus();
          next.setSelectionRange(pos, pos);
        });
        $('#modalOnlyNegative').onclick = () => { state.onlyNeg = !state.onlyNeg; renderRows(); };
        $('#modalIncludeZero').onclick = () => { state.includeZero = !state.includeZero; renderRows(); };
        $$('#mechanicModalWrap [data-modal-quick]').forEach(btn => {
          btn.onclick = () => {
            const captured = { ...state };
            openQuickOperation(Number(btn.dataset.modalQuick), btn.dataset.kind, {
              mechanicId: Number(mechanicId),
              onSuccess: () => openMechanicBalanceList(mechanicId, captured),
            });
          };
        });
      }
    }

    openModal('Полный учётный список', allMechanics().find(m => m.id === Number(mechanicId))?.fullName || 'Механик', '<div id="mechanicModalWrap"><p class="preview-empty">Загрузка…</p></div>', { wide: true });
    draw().catch(err => {
      const w = $('#mechanicModalWrap');
      if (w) w.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
    });
  }

  return {
    openQuickOperation,
    openMechanicEditor,
    openToolEditor,
    openMechanicBalanceList,
    confirmCancelOperation,
    cancelOperationById,
  };
}
