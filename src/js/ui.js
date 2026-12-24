export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export const KIND_META = {
  issue: { label: 'Выдача', buttonLabel: 'Провести выдачу', short: 'Выдача', sign: 1, phrase: 'Выдано', verb: 'выдача' },
  return: { label: 'Возврат', buttonLabel: 'Провести возврат', short: 'Возврат', sign: -1, phrase: 'Возвращено', verb: 'возврат' },
  write_off: { label: 'Списание', buttonLabel: 'Провести списание', short: 'Списание', sign: -1, phrase: 'Списано', verb: 'списание' },
  loss: { label: 'Потеря', buttonLabel: 'Зафиксировать потерю', short: 'Потеря', sign: -1, phrase: 'Потеряно', verb: 'потеря' },
};

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function normText(s) {
  return String(s || '').toLowerCase().replaceAll('ё', 'е');
}

export function fmtNum(n) {
  if (n === null || n === undefined) return '—';
  return n < 0 ? `−${Math.abs(n)}` : String(n);
}

export function fmtSigned(n) {
  if (n === null || n === undefined) return '—';
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return '0';
}

export function fmtOpQty(op) {
  return op.kind === 'issue' ? `+${op.quantity}` : `−${op.quantity}`;
}

export function fmtDate(iso) {
  if (!iso) return '—';
  if (iso.length >= 10 && iso[4] === '-') return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
  return iso;
}

export function fmtDateTime(iso) {
  if (!iso) return '—';
  if (iso.length >= 16) return `${fmtDate(iso)} ${iso.slice(11, 13)}:${iso.slice(14, 16)}`;
  return fmtDate(iso);
}

export function todayLocalIso() {
  const d = new Date();
  const pad = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function nowTimeHms() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(x => String(x).padStart(2, '0')).join(':');
}

export function downloadSafeText() {}

let lastFocus = null;

export function openModal(kicker, title, html, { wide = false, onClose = null } = {}) {
  lastFocus = document.activeElement;
  $('#modalKicker').textContent = kicker;
  $('#modalTitle').textContent = title;
  $('#modalContent').innerHTML = html;
  $('#modalBox').classList.toggle('modal-wide', Boolean(wide));
  $('#modalBackdrop').hidden = false;
  document.body.style.overflow = 'hidden';
  modalOnClose = typeof onClose === 'function' ? onClose : null;
  $('#modalClose').focus();
}

let modalOnClose = null;

export function closeModal() {
  if ($('#modalBackdrop').hidden) return;
  const cb = modalOnClose;
  modalOnClose = null;
  $('#modalBackdrop').hidden = true;
  $('#modalContent').innerHTML = '';
  if ($('#lightboxBackdrop').hidden && $('#confirmBackdrop').hidden) document.body.style.overflow = '';
  if (cb) {
    try { cb(); } catch {}
  }
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
}

export function confirmDialog({ title = 'Подтвердите действие', message, confirmText = 'Подтвердить', cancelText = 'Отмена', danger = false }) {
  return new Promise(resolve => {
    const box = $('#confirmBox');
    $('#confirmTitle').textContent = title;
    $('#confirmMessage').textContent = message;
    const okBtn = $('#confirmOk');
    const cancelBtn = $('#confirmCancel');
    okBtn.textContent = confirmText;
    okBtn.classList.toggle('danger-button', Boolean(danger));
    okBtn.classList.toggle('primary-button', !danger);
    cancelBtn.textContent = cancelText;
    $('#confirmBackdrop').hidden = false;
    box.dataset.done = '';

    const finish = val => {
      $('#confirmBackdrop').hidden = true;
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      resolve(val);
    };
    okBtn.onclick = () => finish(true);
    cancelBtn.onclick = () => finish(false);
    $('#confirmBackdrop').onclick = e => {
      if (e.target === $('#confirmBackdrop')) finish(false);
    };
    okBtn.focus();
  });
}

export function openLightbox(src, caption = '') {
  const box = $('#lightboxBackdrop');
  $('#lightboxImg').src = src;
  $('#lightboxCaption').textContent = caption;
  box.hidden = false;
  document.body.style.overflow = 'hidden';
  $('#lightboxClose').focus();
}

export function closeLightbox() {
  $('#lightboxBackdrop').hidden = true;
  $('#lightboxImg').src = '';
  if ($('#modalBackdrop').hidden && $('#confirmBackdrop').hidden) document.body.style.overflow = '';
}

let toastTimer = null;
let currentUndo = null;

export function showToast(title, text, { undoable = false, onUndo = null, isError = false } = {}) {
  clearTimeout(toastTimer);
  $('#toastTitle').textContent = title;
  $('#toastText').textContent = text;
  $('#toast').classList.toggle('toast-error', Boolean(isError));
  $('#toastCheck').textContent = isError ? '!' : '✓';
  const undoBtn = $('#toastUndo');
  undoBtn.hidden = !undoable || typeof onUndo !== 'function';
  undoBtn.textContent = 'Отменить';
  currentUndo = undoable && typeof onUndo === 'function' ? onUndo : null;
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => {
    $('#toast').hidden = true;
    currentUndo = null;
  }, isError ? 10000 : 7500);
}

export function initGlobalOverlays() {
  $('#modalClose').addEventListener('click', closeModal);
  $('#modalBackdrop').addEventListener('click', e => {
    if (e.target === $('#modalBackdrop')) closeModal();
  });
  $('#lightboxClose').addEventListener('click', closeLightbox);
  $('#lightboxBackdrop').addEventListener('click', e => {
    if (e.target === $('#lightboxBackdrop') || e.target === $('#lightboxImg')) closeLightbox();
  });
  $('#lightboxImg').addEventListener('click', e => e.stopPropagation());
  $('#toastUndo').addEventListener('click', async () => {
    if (!currentUndo) return;
    const fn = currentUndo;
    currentUndo = null;
    $('#toastUndo').hidden = true;
    await fn();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!$('#lightboxBackdrop').hidden) { e.preventDefault(); closeLightbox(); }
      else if (!$('#confirmBackdrop').hidden) { e.preventDefault(); $('#confirmCancel').click(); }
      else if (!$('#modalBackdrop').hidden) { e.preventDefault(); closeModal(); }
    }
  });
}

export function mechanicOptions(mechanics, selectedId = null, { includeHidden = false, allLabel = null, hiddenSuffix = ' (скрыт)' } = {}) {
  let out = allLabel !== null ? `<option value="" ${selectedId === null || selectedId === '' ? 'selected' : ''}>${esc(allLabel)}</option>` : '';
  for (const m of mechanics) {
    if (m.isHidden && !includeHidden) continue;
    out += `<option value="${m.id}" ${String(m.id) === String(selectedId) ? 'selected' : ''}>${esc(m.fullName)}${m.isHidden ? hiddenSuffix : ''}</option>`;
  }
  return out;
}

export function toolOptions(tools, selectedId = null, allLabel = null) {
  let out = allLabel !== null ? `<option value="" ${selectedId === null ? 'selected' : ''}>${esc(allLabel)}</option>` : '';
  for (const t of tools) {
    out += `<option value="${t.id}" ${String(t.id) === String(selectedId) ? 'selected' : ''}>${esc(t.name)} (${esc(t.unit)})</option>`;
  }
  return out;
}
