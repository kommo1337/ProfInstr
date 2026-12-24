import { invokeCommand } from '../tauri-bridge.js';
import { getBootstrap, initials } from '../state.js';
import { $, $$, esc, fmtNum, fmtDate, KIND_META, showToast, todayLocalIso } from '../ui.js';

export function createHomeSection(app) {
  let currentMode = 'issue';
  let selectedMechanicId = null;

  function updatePreview() {
    const b = getBootstrap();
    const toolId = Number($('#toolSelect')?.value);
    const tool = (b?.tools || []).find(t => t.id === toolId);
    const qty = b?.balances?.find(r => r.toolId === toolId && r.mechanicId === selectedMechanicId)?.quantity ?? 0;
    const el = $('#currentBalance');
    if (el) {
      el.textContent = tool ? `${fmtNum(qty)} ${tool.unit}` : '—';
      el.style.color = qty < 0 ? 'var(--coral)' : '';
    }
  }

  function renderMechanics(b) {
    const box = $('#mechanicList');
    const active = b.mechanics || [];
    if (!selectedMechanicId || !active.some(m => m.id === selectedMechanicId)) {
      selectedMechanicId = active[0]?.id ?? null;
    }
    if (!active.length) {
      box.innerHTML = `<div class="inline-empty">Нет активных механиков. <button type="button" class="text-button" data-go-page="mechanics">Добавить →</button></div>`;
      $('#selectedMechanicHint').textContent = 'механик не выбран';
      return;
    }
    $('#selectedMechanicHint').textContent = 'выбран ' + (active.find(m => m.id === selectedMechanicId)?.fullName || '');
    box.innerHTML = active.map((m, i) => {
      const avatarCls = `a${(i % 4) + 1}`;
      return `<button class="mechanic-chip ${m.id === selectedMechanicId ? 'selected' : ''}" type="button" data-mech-id="${m.id}" title="${esc(m.fullName)}"><span class="avatar ${avatarCls}">${esc(initials(m.fullName))}</span><span class="mech-chip-text"></span><i></i></button>`;
    }).join('');
    $$('.mechanic-chip', box).forEach(chip => {
      const m = active.find(x => x.id === Number(chip.dataset.mechId));
      if (!m) return;
      const parts = m.fullName.trim().split(/\s+/);
      const span = chip.querySelector('.mech-chip-text');
      span.append(document.createTextNode(parts[0]));
      if (parts.length > 1) {
        span.append(document.createElement('br'));
        span.append(document.createTextNode(parts.slice(1).join(' ')));
      }
    });
  }

  function render(b) {
    if (!b) return;
    const prevTool = $('#toolSelect').value;
    const prevQty = $('#quantityInput').value;
    const prevDate = $('#dateInput').value;
    $('#dateInput').value = prevDate || b.today || todayLocalIso();
    $('#quantityInput').value = prevQty || '1';

    renderMechanics(b);

    $('#toolSelect').innerHTML = b.tools.length
      ? b.tools.map(t => `<option value="${t.id}" ${String(t.id) === prevTool ? 'selected' : ''}>${esc(t.name)}</option>`).join('')
      : '<option value="">Сначала добавьте инструмент</option>';
    if (!b.tools.length) $('#toolSelect').value = '';

    updatePreview();

    $('#onHandsCount').textContent = b.stats.onHandsTotal;
    $('#monthOpsCount').textContent = b.stats.monthOpsCount;
    $('#monthBadge').textContent = b.stats.monthLabel;
    $('#weekOpsHint').textContent = `за последние 7 дней: ${b.stats.weekOpsCount}`;
    $('#negativeCount').textContent = b.stats.negativeCount;

    const dp = b.stats.draftProgress;
    if (dp) {
      const pct = dp.percent;
      $('#draftRing').style.strokeDashoffset = String(Math.max(0, 106.8 * (1 - pct / 100)));
      $('#draftRingPercent').textContent = `${pct}%`;
      $('#draftCardBadge').textContent = 'ЧЕРНОВИК';
      $('#draftCardTitle').textContent = `Инвентаризация ${fmtDate(dp.inventoryDate).slice(0, 5)}`;
      $('#draftCardSub').textContent = `${fmtDate(dp.inventoryDate)} · можно продолжить`;
      $('#draftCardCount').textContent = `${dp.filled} из ${dp.total} строк заполнено`;
      $('#draftCardAction').dataset.invId = String(dp.id);
    } else {
      $('#draftRing').style.strokeDashoffset = '106.8';
      $('#draftRingPercent').textContent = '0%';
      $('#draftCardBadge').textContent = 'ИНВЕНТАРИЗАЦИЯ';
      $('#draftCardTitle').textContent = 'Нет черновика';
      $('#draftCardSub').textContent = 'Общая проверка по всем механикам';
      $('#draftCardCount').textContent = 'Начните новую инвентаризацию';
      delete $('#draftCardAction').dataset.invId;
    }

    const byMech = new Map();
    for (const r of b.balances) {
      if (!byMech.has(r.mechanicId)) byMech.set(r.mechanicId, { name: r.mechanicFullName, hidden: r.mechanicHidden, items: [], neg: 0 });
      const g = byMech.get(r.mechanicId);
      g.items.push(r);
      if (r.quantity < 0) g.neg++;
    }
    const groups = [...byMech.values()].sort((a, z) => Number(z.neg > 0) - Number(a.neg > 0) || z.items.length - a.items.length);
    $('#homeBalanceSummary').innerHTML = `
      <div class="recent-activity-head"><div><span class="section-label">Текущие остатки</span><strong>Кто держит инструмент</strong></div><button class="text-button" type="button" data-go-page="balances">Все остатки →</button></div>
      <div class="home-mech-chips">${groups.length ? groups.slice(0, 6).map(g => `<div class="home-mech-pill ${g.neg ? 'has-neg' : ''}"><span class="table-avatar">${esc(g.name.split(/\s+/).map(x => x[0]).slice(0, 2).join(''))}</span><div><b>${esc(g.name)}</b><small>${g.hidden ? 'скрыт · ' : ''}${g.items.length} наим. на учёте${g.neg ? ` · <span class="negative">${g.neg} с минусом</span>` : ''}</small></div></div>`).join('') : '<p class="preview-empty">Пока нет операций выдачи — проведите первую выдачу в форме выше.</p>'}</div>
    `;

    $('#activityList').innerHTML = b.recentOperations.length
      ? b.recentOperations.slice(0, 5).map(o => {
          const meta = KIND_META[o.kind] || KIND_META.issue;
          const sign = o.kind === 'issue' ? '+' : '−';
          return `<div class="activity-item"><span class="activity-sign ${sign === '−' ? 'minus' : ''}">${sign}</span><div><strong>${esc(o.toolName)}</strong><p title="${esc(meta.label)} · ${esc(o.mechanicFullName)}">${esc(o.mechanicFullName)} · ${o.quantity} ${esc(o.unit)}</p></div><time>${fmtDate(o.operationDate)}</time></div>`;
        }).join('')
      : '<p class="preview-empty">Операций пока нет — история появится после первой выдачи или возврата.</p>';
  }

  function setMode(mode) {
    if (!(mode in KIND_META)) return;
    currentMode = mode;
    $$('#homeModeButtons [data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    $('#submitLabel').textContent = KIND_META[mode].label;
    $('#submitOperation').disabled = false;
  }

  async function submitHomeOperation() {
    const errEl = $('#homeOpError');
    errEl.hidden = true;
    const toolId = Number($('#toolSelect').value);
    const qtyRaw = $('#quantityInput').value;
    const date = $('#dateInput').value;
    if (!toolId || !selectedMechanicId) {
      errEl.textContent = !selectedMechanicId ? 'Выберите активного механика — при необходимости добавьте его в разделе «Механики».' : 'Выберите инструмент — при необходимости добавьте его в разделе «Инструменты».';
      errEl.hidden = false;
      return;
    }
    $('#submitOperation').disabled = true;
    try {
      const res = await invokeCommand('create_operation', {
        kind: currentMode,
        toolId,
        mechanicId: selectedMechanicId,
        quantity: qtyRaw,
        operationDate: date,
      });
      await app.refresh();
      $('#quantityInput').value = '1';
      updatePreview();
      const meta = KIND_META[currentMode];
      showToast(`${meta.label} проведена`, `${res.operation.mechanicFullName} · ${res.operation.toolName}: остаток теперь ${fmtNum(res.balance)} ${res.operation.unit}${res.balance < 0 ? ' (отрицательный — выделен в списках)' : ''}`, {
        undoable: true,
        onUndo: () => app.dialogs.cancelOperationById(res.operation.id),
      });
    } catch (err) {
      errEl.textContent = err.message || 'Не удалось провести операцию.';
      errEl.hidden = false;
    } finally {
      $('#submitOperation').disabled = false;
    }
  }

  function init() {
    $('#dateInput').value = getBootstrap()?.today || todayLocalIso();
    $('#homeModeButtons').addEventListener('click', e => {
      const btn = e.target.closest('[data-mode]');
      if (btn) setMode(btn.dataset.mode);
    });
    $('#mechanicList').addEventListener('click', e => {
      const btn = e.target.closest('[data-mech-id]');
      if (!btn) return;
      selectedMechanicId = Number(btn.dataset.mechId);
      $$('#mechanicList .mechanic-chip').forEach(x => x.classList.toggle('selected', Number(x.dataset.mechId) === selectedMechanicId));
      $('#selectedMechanicHint').textContent = 'выбран ' + (getBootstrap()?.mechanics || []).find(m => m.id === selectedMechanicId)?.fullName || '';
      updatePreview();
    });
    $('#qtyMinus').addEventListener('click', () => {
      const i = $('#quantityInput');
      i.value = Math.max(1, (parseInt(i.value, 10) || 1) - 1);
    });
    $('#qtyPlus').addEventListener('click', () => {
      const i = $('#quantityInput');
      i.value = (parseInt(i.value, 10) || 0) + 1;
    });
    $('#toolSelect').addEventListener('change', updatePreview);
    $('#dateInput').addEventListener('change', updatePreview);
    $('#operationForm').addEventListener('submit', e => {
      e.preventDefault();
      submitHomeOperation();
    });
    $('#showNegativeHome').addEventListener('click', () => app.navigate('balances', { onlyNegative: true }));
    $('#draftCardAction').addEventListener('click', e => {
      const idVal = e.currentTarget.dataset.invId;
      if (idVal) app.navigate('inventories', { id: Number(idVal) });
      else app.navigate('inventories', { openCreate: true });
    });
  }

  return { init, render, enter: () => {} };
}
