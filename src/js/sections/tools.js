import { invokeCommand } from '../tauri-bridge.js';
import { getBootstrap } from '../state.js';
import { toolArt } from '../tool-art.js';
import { primaryPhoto, toolPhotoHtml, loadPhotoData, cachedPhotoUrl } from '../photos-ui.js';
import { $, $$, esc, fmtNum, normText, openLightbox, showToast } from '../ui.js';

export function createToolsSection(app) {
  let query = '';
  let catalogFilter = 'all';
  let catalogSort = 'name';
  let catalogView = 'list';
  let expandedToolId = null;
  const groupOpen = { special: true, regular: true };
  const galleryChoice = new Map();
  let distCache = new Map();

  function hasNegativeTool(t) {
    return t.negativeCount > 0;
  }

  function filteredTools(b) {
    const q = normText(query.trim());
    const all = b.tools || [];
    const counts = {
      all: all.length,
      special: all.filter(t => t.isSpecial).length,
      regular: all.filter(t => !t.isSpecial).length,
      negative: all.filter(hasNegativeTool).length,
    };
    $$('#page-tools [data-catalog-filter]').forEach(btn => {
      const f = btn.dataset.catalogFilter;
      const label = f === 'all' ? 'Все' : f === 'special' ? 'Специнструмент' : f === 'regular' ? 'Обычный' : 'С минусом';
      btn.textContent = `${label} · ${counts[f]}`;
      btn.classList.toggle('active', catalogFilter === f);
    });
    $$('#page-tools [data-catalog-view]').forEach(btn => btn.classList.toggle('active', btn.dataset.catalogView === catalogView));

    const list = all.filter(t => {
      if (q && !normText(t.name).includes(q)) return false;
      if (catalogFilter === 'special') return t.isSpecial;
      if (catalogFilter === 'regular') return !t.isSpecial;
      if (catalogFilter === 'negative') return hasNegativeTool(t);
      return true;
    });

    const cmpName = (a, b) => a.name.localeCompare(b.name, 'ru');
    list.sort((a, z) => {
      if (catalogSort === 'total') return (z.totalQuantity - a.totalQuantity) || cmpName(a, z);
      if (catalogSort === 'nonzero') return (z.nonzeroCount - a.nonzeroCount) || cmpName(a, z);
      if (catalogSort === 'negative') return Number(hasNegativeTool(z)) - Number(hasNegativeTool(a)) || (z.negativeCount - a.negativeCount) || cmpName(a, z);
      if (catalogSort === 'special') return Number(z.isSpecial) - Number(a.isSpecial) || cmpName(a, z);
      return cmpName(a, z);
    });
    return list;
  }

  async function loadDistribution(toolId) {
    if (distCache.has(toolId)) return distCache.get(toolId);
    try {
      const data = await invokeCommand('get_balances', { date: null, mechanicId: null, toolId, includeZero: false, onlyNegative: false, search: null });
      distCache.set(toolId, data.rows);
      return data.rows;
    } catch {
      return [];
    }
  }

  function renderDistributionBox(toolId) {
    const box = $(`#toolDist-${toolId}`);
    if (!box) return;
    const rows = distCache.get(toolId);
    if (!rows) {
      loadDistribution(toolId).then(() => renderDistributionBox(toolId));
      box.innerHTML = '<span class="muted-text">Загрузка распределения…</span>';
      return;
    }
    box.innerHTML = rows.length
      ? rows.map(r => `<span class="${r.quantity < 0 ? 'neg-chip' : ''}"><b class="${r.quantity < 0 ? 'negative' : ''}">${fmtNum(r.quantity)}</b>${esc(r.mechanicFullName)}${r.mechanicHidden ? ' <small>(скрыт)</small>' : ''}</span>`).join('')
      : '<span class="muted-text">У всех механиков учётное количество равно нулю</span>';
  }

  function galleryHtml(t) {
    const photos = t.photos || [];
    const selectedId = galleryChoice.get(t.id) || (primaryPhoto(t)?.id ?? null);
    const current = photos.find(p => p.id === selectedId) || primaryPhoto(t);
    if (!photos.length) {
      return `<div class="expanded-gallery" data-zoom-art="${t.id}">${toolArt(t)}</div><div class="gallery-caption">Фотографии не загружены — схематичный значок</div>`;
    }
    const mainUrl = current ? cachedPhotoUrl(current.id) : null;
    if (current && !mainUrl) loadPhotoData(current.id).then(() => { if (expandedToolId === t.id) rerenderExpanded(t.id); });
    return `
      <div class="expanded-gallery photo-gallery-main" data-gallery-zoom="${current?.id || ''}">
        ${mainUrl ? `<img src="${mainUrl}" alt="${esc(t.name)}">` : toolArt(t)}
        <span class="gallery-zoom-badge">Нажмите, чтобы увеличить</span>
      </div>
      <div class="gallery-thumbs gallery-thumbs-row">
        ${photos.map((p, i) => {
          const u = cachedPhotoUrl(p.id);
          if (!u) loadPhotoData(p.id).then(() => { if (expandedToolId === t.id) rerenderExpanded(t.id); });
          return `<button type="button" data-gthumb="${p.id}" class="${current && p.id === current.id ? 'active' : ''}" title="Фотография ${i + 1}${p.isPrimary ? ' (основная)' : ''}">${u ? `<img src="${u}" alt="">` : toolArt(t, i)}${p.isPrimary ? '<i class="primary-dot" title="Основная фотография"></i>' : ''}</button>`;
        }).join('')}
      </div>`;
  }

  function rerenderExpanded(toolId) {
    const wrap = $(`#toolGalleryWrap-${toolId}`);
    const t = (getBootstrap()?.tools || []).find(x => x.id === toolId);
    if (wrap && t) wrap.innerHTML = galleryHtml(t);
  }

  function rowMarkup(t) {
    const expanded = expandedToolId === t.id;
    const thumb = toolPhotoHtml(t, { slotClass: 'row-photo-slot' });
    return `<div class="catalog-item">
      <div class="catalog-row catalog-v2-row ${expanded ? 'expanded' : ''} ${hasNegativeTool(t) ? 'has-negative' : ''}" data-row-tool="${t.id}" tabindex="0" role="button" aria-expanded="${expanded}">
        <div class="row-name"><div class="row-thumb">${thumb}</div><div><strong title="${esc(t.name)}">${esc(t.name)}</strong><small>${t.photos?.length ? `Фотографий: ${t.photos.length}` : 'Без фотографии'}${t.isSpecial ? ' · специнструмент' : ''}</small></div></div>
        <span class="row-unit">${esc(t.unit)}</span>
        <span>${t.isSpecial ? '<em class="special-mini">Спец.</em>' : '<em class="plain-mini">обычн.</em>'}</span>
        <span class="row-total ${t.totalQuantity < 0 ? 'negative' : ''}" title="Общее учётное количество у всех активных и скрытых механиков">${fmtNum(t.totalQuantity)} <small>${esc(t.unit)}</small></span>
        <span class="nonzero-cell" title="Число механиков (включая скрытых) с ненулевым учётным остатком">${t.nonzeroCount}${t.negativeCount ? `<small class="negative inline-neg-tag"> · минус: ${t.negativeCount}</small>` : ''}</span>
        <div class="row-actions">
          <button type="button" class="quick-btn" data-quick="${t.id}" data-kind="issue" title="Выдать" aria-label="Выдать ${esc(t.name)}">+</button>
          <button type="button" class="quick-btn" data-quick="${t.id}" data-kind="return" title="Возврат" aria-label="Вернуть ${esc(t.name)}">−</button>
          <button type="button" class="quick-btn edit-quick" data-edit-tool="${t.id}" title="Редактировать и фотографии" aria-label="Редактировать ${esc(t.name)}">✎</button>
        </div>
      </div>
      ${expanded ? `<div class="row-details tool-v2-details">
        <div class="tool-gallery-col" id="toolGalleryWrap-${t.id}">${galleryHtml(t)}</div>
        <div class="expanded-main tool-expanded-wide">
          <div class="detail-badges"><span class="unit-pill">Ед. изм.: <b>${esc(t.unit)}</b></span><span class="unit-pill">${t.isSpecial ? 'Специнструмент' : 'Обычный инструмент'}</span><span class="unit-pill ${t.inUse ? '' : 'pale-pill'}">${t.inUse ? 'Уже есть в учёте' : 'Ещё не использовался'}</span></div>
          <h4>${esc(t.name)}</h4>
          <p class="muted-text detail-sub">Общее количество у всех механиков (включая скрытых): <b class="${t.totalQuantity < 0 ? 'negative' : ''}">${fmtNum(t.totalQuantity)} ${esc(t.unit)}</b>. Позиций с ненулевым остатком: <b>${t.nonzeroCount}</b>.</p>
          <div class="mechanic-distribution" id="toolDist-${t.id}"></div>
          <div class="expanded-buttons">
            <button class="primary-button" type="button" data-quick="${t.id}" data-kind="issue">Выдать</button>
            <button class="secondary-button" type="button" data-quick="${t.id}" data-kind="return">Возврат</button>
            <button class="secondary-button" type="button" data-edit-tool="${t.id}">Изменить / фотографии</button>
          </div>
        </div>
      </div>` : ''}
    </div>`;
  }

  function render(b) {
    if (!b) return;
    const list = filteredTools(b);
    $('#catalogResultCount').textContent = `Найдено ${list.length} из ${(b.tools || []).length} позиций · клик по строке раскрывает карточку`;
    const grid = $('#toolsGrid');

    if (!list.length) {
      const emptyText = (b.tools || []).length
        ? 'По выбранным фильтрам позиций не найдено. Измените запрос или сбросьте фильтры.'
        : 'Справочник пуст. Добавьте первое наименование инструмента с единицей измерения и фотографиями.';
      grid.innerHTML = `<div class="catalog-empty"><strong>Позиций не найдено</strong><p>${emptyText}</p><div class="empty-btn-row"><button type="button" class="primary-button" id="emptyAddTool">+ Добавить инструмент</button><button type="button" class="secondary-button" id="emptyReset">Сбросить фильтры</button></div></div>`;
      $('#emptyAddTool')?.addEventListener('click', () => app.dialogs.openToolEditor(null));
      $('#emptyReset')?.addEventListener('click', resetFilters);
      return;
    }

    if (catalogView === 'cards') {
      grid.innerHTML = `<div class="compact-card-grid">${list.map(t => `<article class="compact-card" data-edit-card="${t.id}" tabindex="0">
        <div class="compact-art compact-photo-art">${toolPhotoHtml(t)}${t.isSpecial ? '<span class="compact-special">Спец.</span>' : ''}<span class="compact-total ${t.totalQuantity < 0 ? 'negative' : ''}">${fmtNum(t.totalQuantity)} ${esc(t.unit)}</span></div>
        <div class="compact-info"><h3 title="${esc(t.name)}">${esc(t.name)}</h3><span>${esc(t.unit)} · механиков с остатком: ${t.nonzeroCount}</span><div class="compact-card-actions"><button type="button" data-quick="${t.id}" data-kind="issue" class="mini-btn grow-btn">Выдать</button><button type="button" data-quick="${t.id}" data-kind="return" class="mini-btn grow-btn">Возврат</button></div></div>
      </article>`).join('')}</div>`;
      return;
    }

    const specialIds = list.filter(t => t.isSpecial);
    const regularIds = list.filter(t => !t.isSpecial);
    const header = `<div class="catalog-list-head catalog-v2-head"><span>Наименование</span><span>Ед.</span><span>Тип</span><span class="num">Всего у всех</span><span class="num">Механиков с ост.</span><span class="num">Действия</span></div>`;
    const group = (key, title, items) => {
      if (!items.length) return '';
      const open = groupOpen[key];
      return `<section class="catalog-group"><button class="catalog-group-head" type="button" data-group-toggle="${key}" aria-expanded="${open}"><span><i class="group-symbol ${key}"></i>${title}<b>${items.length}</b></span><span>${open ? 'Свернуть' : 'Развернуть'} <i class="chevron ${open ? 'up' : ''}">⌃</i></span></button>${open ? items.map(rowMarkup).join('') : ''}</section>`;
    };
    grid.innerHTML = `<div class="catalog-list catalog-v2"><div class="catalog-table-inner">${header}${group('special', 'Специнструмент', specialIds)}${group('regular', 'Обычный инструмент', regularIds)}</div></div>`;
    if (expandedToolId) renderDistributionBox(expandedToolId);
  }

  function resetFilters() {
    query = '';
    $('#toolSearch').value = '';
    catalogFilter = 'all';
    catalogSort = 'name';
    $('#catalogSort').value = 'name';
    render(getBootstrap());
  }

  function enter(params = {}) {
    if (params.toolId) expandedToolId = Number(params.toolId);
    if (params.onlyNegative) {
      catalogFilter = 'negative';
    }
    render(getBootstrap());
  }

  function init() {
    $('#addToolButton').addEventListener('click', () => app.dialogs.openToolEditor(null));
    $('#toolSearch').addEventListener('input', e => { query = e.target.value; render(getBootstrap()); });
    $('#toolSearch').addEventListener('keydown', e => {
      if (e.key === 'Escape' && e.target.value) { e.target.value = ''; query = ''; render(getBootstrap()); }
    });
    $('#catalogSort').addEventListener('change', e => { catalogSort = e.target.value; render(getBootstrap()); });
    $$('#page-tools [data-catalog-filter]').forEach(btn => btn.addEventListener('click', () => { catalogFilter = btn.dataset.catalogFilter; render(getBootstrap()); }));
    $$('#page-tools [data-catalog-view]').forEach(btn => btn.addEventListener('click', () => { catalogView = btn.dataset.catalogView; render(getBootstrap()); }));
    $('#resetCatalogFilters').addEventListener('click', resetFilters);

    $('#toolsGrid').addEventListener('click', e => {
      const groupBtn = e.target.closest('[data-group-toggle]');
      if (groupBtn) { const k = groupBtn.dataset.groupToggle; groupOpen[k] = !groupOpen[k]; render(getBootstrap()); return; }
      const quick = e.target.closest('[data-quick]');
      if (quick) { e.stopPropagation(); app.dialogs.openQuickOperation(Number(quick.dataset.quick), quick.dataset.kind); return; }
      const edit = e.target.closest('[data-edit-tool]');
      if (edit) { e.stopPropagation(); app.dialogs.openToolEditor(Number(edit.dataset.editTool)); return; }
      const editCard = e.target.closest('[data-edit-card]');
      if (editCard) {
        if (e.target.closest('button')) return;
        app.dialogs.openToolEditor(Number(editCard.dataset.editCard));
        return;
      }
      const thumbBtn = e.target.closest('[data-gthumb]');
      if (thumbBtn) {
        e.stopPropagation();
        galleryChoice.set(expandedToolId, Number(thumbBtn.dataset.gthumb));
        rerenderExpanded(expandedToolId);
        return;
      }
      const zoomEl = e.target.closest('[data-gallery-zoom]');
      if (zoomEl) {
        e.stopPropagation();
        const pid = Number(zoomEl.dataset.galleryZoom);
        const u = cachedPhotoUrl(pid);
        if (u && pid) openLightbox(u);
        return;
      }
      const row = e.target.closest('[data-row-tool]');
      if (row) {
        const tid = Number(row.dataset.rowTool);
        expandedToolId = expandedToolId === tid ? null : tid;
        render(getBootstrap());
      }
    });

    $('#toolsGrid').addEventListener('keydown', e => {
      const row = e.target.closest('[data-row-tool]');
      if (row && (e.key === 'Enter' || e.key === ' ') && e.target === row) {
        e.preventDefault(); row.click();
      }
      const card = e.target.closest('[data-edit-card]');
      if (card && e.key === 'Enter' && e.target === card) app.dialogs.openToolEditor(Number(card.dataset.editCard));
    });
  }

  function clearDistCache() { distCache = new Map(); }

  return { init, render, enter, clearDistCache };
}
