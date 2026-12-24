import { invokeCommand } from '../tauri-bridge.js';
import { getBootstrap, initials } from '../state.js';
import { $, esc, fmtNum, normText, showToast } from '../ui.js';

export function createMechanicsSection(app) {
  function render(b) {
    if (!b) return;
    const showHidden = $('#showHiddenMechanics').checked;
    const q = normText($('#mechanicSearch').value.trim());
    const list = [...(b.mechanics || []), ...(b.hiddenMechanics || [])]
      .filter(m => (showHidden || !m.isHidden) && (!q || normText(m.fullName).includes(q)))
      .sort((a, z) => Number(a.isHidden) - Number(z.isHidden) || a.fullName.localeCompare(z.fullName, 'ru'));

    const hiddenTotal = (b.hiddenMechanics || []).length;
    $('#mechanicCountLine').textContent = `Активных: ${b.mechanics.length}${showHidden ? ` · скрытых: ${hiddenTotal}` : hiddenTotal ? ` · скрытых не показано: ${hiddenTotal}` : ''} · механики не удаляются физически`;

    const grid = $('#mechanicsGrid');
    if (!list.length) {
      grid.innerHTML = `<div class="catalog-empty"><strong>${(b.mechanics.length + hiddenTotal) ? 'Механики не найдены' : 'Список механиков пуст'}</strong><p>${(b.mechanics.length + hiddenTotal) ? 'Измените запрос или включите показ скрытых.' : 'Добавьте механиков автосервиса, чтобы проводить выдачу инструмента.'}</p><button type="button" class="primary-button" id="emptyAddMechanic">+ Добавить механика</button></div>`;
      $('#emptyAddMechanic')?.addEventListener('click', () => app.dialogs.openMechanicEditor(null));
      return;
    }

    grid.innerHTML = list.map(m => {
      const rows = (b.balances || []).filter(r => r.mechanicId === m.id);
      const neg = rows.filter(r => r.quantity < 0).length;
      const specialRows = rows.filter(r => r.isSpecial && r.quantity !== 0).length;
      return `<article class="mechanic-admin-card ${m.isHidden ? 'is-hidden' : ''}">
        <header class="mechanic-card-head">
          <div class="mechanic-card-person"><span class="mechanic-avatar">${esc(initials(m.fullName))}</span><div><h3>${esc(m.fullName)}</h3><span>${m.isHidden ? 'Скрыт из выбора новых операций' : 'Активный механик'}</span></div></div>
          <span class="status-pill ${m.isHidden ? 'muted' : 'ok'}">${m.isHidden ? 'Скрыт' : 'Активен'}</span>
        </header>
        <div class="mechanic-summary-chips">
          <span><b>${rows.length}</b> наимен. с ненулевым остатком</span>
          <span><b>${specialRows}</b> спец.</span>
          <span class="${neg ? 'has-neg' : ''}"><b>${neg}</b> с минусом</span>
        </div>
        <div class="mechanic-mini-balance">
          ${rows.slice(0, 4).map(r => `<div><span title="${esc(r.toolName)}">${esc(r.toolName)}</span><b class="${r.quantity < 0 ? 'negative' : ''}">${fmtNum(r.quantity)} <small>${esc(r.unit)}</small></b></div>`).join('') || '<p class="preview-empty">Ненулевых учётных остатков сейчас нет</p>'}
          ${rows.length > 4 ? `<p class="mechanic-more-hint">И ещё ${rows.length - 4} поз. в разделе «Остатки»</p>` : ''}
        </div>
        <div class="mechanic-card-buttons">
          <button type="button" class="secondary-button" data-edit-mech="${m.id}">Изменить ФИО</button>
          <button type="button" class="secondary-button" data-toggle-hide-mech="${m.id}">${m.isHidden ? 'Вернуть в активные' : 'Скрыть'}</button>
        </div>
      </article>`;
    }).join('');
  }

  function init() {
    $('#addMechanicButton').addEventListener('click', () => app.dialogs.openMechanicEditor(null));
    $('#mechanicSearch').addEventListener('input', () => render(getBootstrap()));
    $('#showHiddenMechanics').addEventListener('change', () => render(getBootstrap()));
    $('#resetMechanicFilters').addEventListener('click', () => {
      $('#mechanicSearch').value = '';
      $('#showHiddenMechanics').checked = false;
      render(getBootstrap());
    });
    $('#mechanicsGrid').addEventListener('click', async e => {
      const b = getBootstrap();
      const editBtn = e.target.closest('[data-edit-mech]');
      if (editBtn) {
        const m = [...b.mechanics, ...b.hiddenMechanics].find(x => x.id === Number(editBtn.dataset.editMech));
        app.dialogs.openMechanicEditor(m);
        return;
      }
      const hideBtn = e.target.closest('[data-toggle-hide-mech]');
      if (hideBtn) {
        const m = [...b.mechanics, ...b.hiddenMechanics].find(x => x.id === Number(hideBtn.dataset.toggleHideMech));
        if (!m) return;
        hideBtn.disabled = true;
        try {
          await invokeCommand('set_mechanic_hidden', { id: m.id, hidden: !m.isHidden });
          await app.refresh();
          showToast(!m.isHidden ? 'Механик скрыт' : 'Механик возвращён в активные', !m.isHidden
            ? `${m.fullName} больше не выбирается в новых операциях, но история и остатки сохранены.`
            : `${m.fullName} снова доступен для выбора в операциях.`);
        } catch (err) {
          showToast('Не удалось изменить статус', err.message || 'Повторите попытку.', { isError: true, undoable: false });
          hideBtn.disabled = false;
        }
      }
    });
  }

  function enter(params = {}) {
    if (params.showHidden) $('#showHiddenMechanics').checked = true;
    render(getBootstrap());
  }

  return { init, render, enter };
}
