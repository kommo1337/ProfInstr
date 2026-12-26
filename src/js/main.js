import { isDesktop } from './tauri-bridge.js';
import { getBootstrap, refreshBootstrap, onBootstrap } from './state.js';
import { $, $$, initGlobalOverlays, openModal, closeModal, showToast, KIND_META, todayLocalIso } from './ui.js';
import { createDialogs } from './dialogs.js';
import { createHomeSection } from './sections/home.js';
import { createToolsSection } from './sections/tools.js';
import { createMechanicsSection } from './sections/mechanics.js';
import { createOperationsSection } from './sections/operations.js';
import { createBalancesSection } from './sections/balances.js';
import { createInventoriesSection } from './sections/inventories.js';
import { createDocumentsSection } from './sections/documents.js';

const PAGE_IDS = ['home', 'tools', 'mechanics', 'operations', 'balances', 'inventories', 'documents'];

const app = {
  currentPage: 'home',
  sections: {},
  dialogs: null,
  navigate,
  refresh,
  notifyDataChanged,
};

app.dialogs = createDialogs(app);

app.sections = {
  home: createHomeSection(app),
  tools: createToolsSection(app),
  mechanics: createMechanicsSection(app),
  operations: createOperationsSection(app),
  balances: createBalancesSection(app),
  inventories: createInventoriesSection(app),
  documents: createDocumentsSection(app),
};

async function refresh() {
  await refreshBootstrap();
}

function notifyDataChanged() {
  const current = app.sections[app.currentPage];
  if (current?.reload) current.reload();
}

let navigationSeq = 0;

async function navigate(pageId, params = {}) {
  if (!PAGE_IDS.includes(pageId)) pageId = 'home';
  const navSeq = ++navigationSeq;
  const prev = app.currentPage;
  if (prev !== pageId) {
    if (prev === 'inventories') {
      try { await app.sections.inventories.flushAllSaves(); } catch {}
    }
    const prevSection = app.sections[prev];
    if (prevSection?.leave) {
      try { await prevSection.leave(); } catch (err) { console.error('Ошибка очистки раздела', prev, err); }
    }
  }
  if (navSeq !== navigationSeq) return;
  app.currentPage = pageId;

  $$('.page-view').forEach(sec => { sec.hidden = sec.dataset.page !== pageId; });
  $$('.main-nav a[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === pageId));
  history.replaceState(null, '', `#${pageId}`);
  window.scrollTo({ top: 0, behavior: 'instant' });

  const section = app.sections[pageId];
  try {
    await refreshBootstrap();
    if (section.enter) await section.enter(params);
    if (section.render && pageId !== 'documents') section.render(getBootstrap());
  } catch (err) {
    console.error('Ошибка открытия раздела', pageId, err);
    showToast('Не удалось открыть раздел', err.message || 'Повторите попытку.', { isError: true });
  }
}

function openHelpModal() {
  openModal('Справка ProfInst', 'Как работать с программой', `
    <div class="help-list">
      <div><b>1. Справочники: «Механики» и «Инструменты»</b>Добавьте механиков по ФИО и инструмент с названием и единицей измерения. Признак «Специнструмент» выводит метку «Спец.». Фотографии (JPG, PNG, WebP) копируются в папку программы — удаление исходного файла из «Загрузок» карточку не повредит. Скрытый механик не участвует в новых операциях, но его история и остатки сохраняются.</div>
      <div><b>2. Операции и остатки</b>Выдача увеличивает учётное количество на N (+N), возврат, списание и потеря уменьшают на N (−N). Склад и свободный остаток не считаются. Отрицательный остаток разрешён и выделяется красным со знаком «−». Дата операции влияет на остаток на выбранную дату, а дата внесения фиксируется автоматически. Ошибочная операция не удаляется и не редактируется — используйте «Отменить операцию» с подтверждением (статус «Отменена» остаётся в истории).</div>
      <div><b>3. Инвентаризация</b>Это одна общая ведомость по всем механикам. Черновик автоматически сохраняется каждые доли секунды после ввода и переживает закрытие программы. Пустое поле означает «не заполнено» (на печати прочерк «—»), а отсутствие инструмента вводится явным «0». Закрыть документ можно только после заполнения всех строк. После закрытия снимок неизменяем. Расхождения не создают операций и не меняют учётные остатки.</div>
      <div><b>4. Документы, печать и PDF</b>Раздел «Документы» показывает живой предпросмотр в формате A4. «Печать» открывает окно печати Windows (рекомендуется масштаб 100% / по размеру CSS, поля по умолчанию, включить печать фона). «Сохранить в PDF» предлагает имя вида «Акт_расхождений_ГГГГ-ММ-ДД.pdf» и сохраняет файл с кириллицей и встроенным шрифтом Manrope.</div>
      <div><b>Где хранятся данные</b>База SQLite (<code>profinst.db</code>), копии фотографий (<code>photos\\</code>) и технический журнал (<code>logs\\</code>) лежат в профиле приложения: <code>%APPDATA%\\ru.profinst.app\\</code>. Интернет программе не нужен.</div>
    </div>
  `, { wide: true });
}

function openDataLocationModal() {
  openModal('Расположение данных', 'Локальные файлы ProfInst', `
    <div class="help-list">
      <div><b>База данных SQLite</b><code>%APPDATA%\\ru.profinst.app\\profinst.db</code></div>
      <div><b>Копии фотографий инструмента</b><code>%APPDATA%\\ru.profinst.app\\photos\\</code> (внутри папки на каждый инструмент)</div>
      <div><b>Технический журнал</b><code>%APPDATA%\\ru.profinst.app\\logs\\</code> — ежедневные файлы <code>profinst.log.ГГГГ-ММ-ДД</code>, хранятся не дольше 14 суток и не более 50 МБ суммарно.</div>
      <div><b>Безопасное ручное копирование</b>Перед тем как вручную копировать файл <code>profinst.db</code> для архива, полностью закройте программу, чтобы SQLite завершила запись WAL-журнала. При обновлении программы через установщик эти файлы сохраняются автоматически.</div>
    </div>
  `);
}

function initParallaxToolScene() {
  const root = $('#parallaxScene');
  if (!root) return;
  const rear = $('.rear-nut'), wrench = $('.wrench-layer'), front = $('.front-nut'), flare = $('.parallax-lens-flare');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let tx = 0, ty = 0, x = 0, y = 0, scrollTarget = window.scrollY, scrollSmooth = scrollTarget, lastFrame = performance.now();

  window.addEventListener('pointermove', e => {
    if ($('#page-home').hidden) return;
    const r = root.getBoundingClientRect();
    tx = Math.max(-1, Math.min(1, (e.clientX - r.left - r.width / 2) / (r.width * 0.48)));
    ty = Math.max(-1, Math.min(1, (e.clientY - r.top - r.height / 2) / (r.height * 0.55)));
  }, { passive: true });
  $('.hero')?.addEventListener('pointerleave', () => { tx = 0; ty = 0; });
  window.addEventListener('scroll', () => { scrollTarget = window.scrollY; }, { passive: true });

  function place(el, px, py, rot, scale = 1) {
    if (el) el.style.transform = `translate3d(${px.toFixed(2)}px,${py.toFixed(2)}px,0) rotate(${rot.toFixed(3)}deg) scale(${scale.toFixed(4)})`;
  }
  function frame(now) {
    if (!$('#page-home').hidden) {
      const dt = Math.min(50, now - lastFrame);
      lastFrame = now;
      const ease = 1 - Math.exp(-dt / 210);
      x += (tx - x) * ease;
      y += (ty - y) * ease;
      scrollSmooth += (Math.min(scrollTarget, 700) - scrollSmooth) * 0.06;
      const s = Math.min(scrollSmooth, 700) / 700;
      place(rear, x * 14, y * 11 - s * 9, x * 0.7);
      place(wrench, x * 25, y * 19 - s * 16, x * 0.9, 1);
      place(front, x * 40, y * 30 - s * 25, x * 1.7, 1);
      root.style.setProperty('--light-x', `${(48 + x * 24).toFixed(2)}%`);
      root.style.setProperty('--light-y', `${(30 + y * 20).toFixed(2)}%`);
      place(flare, x * -3, y * -3, 0);
      flare.style.opacity = String(0.25 + Math.max(0, -y) * 0.12);
    } else {
      lastFrame = now;
    }
    if (!reduced) requestAnimationFrame(frame);
  }
  if (!reduced) requestAnimationFrame(frame);
}

function bindGlobalEvents() {
  document.addEventListener('click', e => {
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      e.preventDefault();
      navigate(nav.dataset.nav);
      return;
    }
    const go = e.target.closest('[data-go-page]');
    if (go) {
      e.preventDefault();
      navigate(go.dataset.goPage);
    }
  });

  window.addEventListener('hashchange', () => {
    const h = location.hash.replace(/^#/, '');
    if (PAGE_IDS.includes(h) && h !== app.currentPage) navigate(h);
  });

  document.addEventListener('keydown', e => {
    if (e.key === '/' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) && $('#modalBackdrop').hidden) {
      e.preventDefault();
      if (app.currentPage !== 'tools') navigate('tools').then(() => $('#toolSearch').focus());
      else $('#toolSearch').focus();
    }
    if (e.key === 'Enter' && e.ctrlKey && $('#modalBackdrop').hidden) {
      e.preventDefault();
      if (app.currentPage === 'home') $('#operationForm').requestSubmit();
      else if (app.currentPage === 'operations') $('#sectionOperationForm').requestSubmit();
    }
  });

  $('#helpButton').addEventListener('click', openHelpModal);
  $('#dataLocationButton').addEventListener('click', openDataLocationModal);

  onBootstrap(b => {
    app.sections.home.render(b);
    app.sections.tools.render(b);
    app.sections.mechanics.render(b);
    app.sections.operations.render(b);
    app.sections.balances.render(b);
    app.sections.inventories.render(b);
  });
}

async function boot() {
  initGlobalOverlays();
  for (const sec of Object.values(app.sections)) sec.init();
  bindGlobalEvents();
  initParallaxToolScene();

  try {
    await refreshBootstrap();
    const initialHash = location.hash.replace(/^#/, '');
    const initialPage = PAGE_IDS.includes(initialHash) ? initialHash : 'home';
    await navigate(initialPage);
    document.documentElement.dataset.ready = '1';
    if (!isDesktop) {
      console.info('ProfInst: открыто в браузере — работает демо-адаптер в памяти (desktop-сборка использует Rust + SQLite).');
    }
  } catch (err) {
    console.error(err);
    openModal('Ошибка запуска', 'ProfInst не смог открыть базу данных', `<div class="help-list"><div><b>Не удалось инициализировать хранилище данных</b>${String(err?.message || err)}</div><p class="muted-text">Закройте программу и запустите повторно. Подробности записаны в технический журнал в папке данных приложения.</p></div>`);
  }
}

window.__profinstApp = { app, navigate };

boot();
