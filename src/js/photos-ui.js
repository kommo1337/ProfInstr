import { invokeCommand } from './tauri-bridge.js';
import { toolArt } from './tool-art.js';
import { esc } from './ui.js';

const urlCache = new Map();
const pending = new Set();

export function primaryPhoto(tool) {
  if (!tool?.photos?.length) return null;
  return tool.photos.find(p => p.isPrimary) || tool.photos[0];
}

export function cachedPhotoUrl(photoId) {
  return urlCache.get(photoId);
}

export function clearPhotoCache() {
  urlCache.clear();
}

export function invalidatePhotoCache(photoId) {
  if (photoId === undefined) {
    urlCache.clear();
  } else {
    urlCache.delete(photoId);
  }
}

export function setPhotoData(photoId, url) {
  urlCache.set(photoId, url || null);
}

export async function loadPhotoData(photoId) {
  if (urlCache.has(photoId)) return urlCache.get(photoId);
  try {
    const url = await invokeCommand('get_photo_data_url', { photoId });
    urlCache.set(photoId, url || null);
    return url || null;
  } catch {
    urlCache.set(photoId, null);
    return null;
  }
}

async function ensurePhotoLoaded(photoId) {
  if (urlCache.has(photoId) || pending.has(photoId)) return;
  pending.add(photoId);
  try {
    const url = await invokeCommand('get_photo_data_url', { photoId });
    urlCache.set(photoId, url || null);
  } catch {
    urlCache.set(photoId, null);
  } finally {
    pending.delete(photoId);
  }
  for (const slot of document.querySelectorAll(`[data-photo-slot="${photoId}"]`)) {
    const toolName = slot.dataset.toolName || '';
    const url = urlCache.get(photoId);
    slot.innerHTML = url
      ? `<img src="${url}" alt="${esc(toolName)}" loading="lazy">`
      : `${toolArt({ id: Number(slot.dataset.toolFallback || 1), name: toolName })}<span class="photo-missing-badge" title="Файл фотографии отсутствует на диске">нет файла</span>`;
  }
}

export function toolPhotoHtml(tool, { slotClass = '' } = {}) {
  const p = primaryPhoto(tool);
  if (!p) return `<div class="photo-frame ${slotClass}">${toolArt(tool)}</div>`;
  const cached = urlCache.get(p.id);
  const inner = cached
    ? `<img src="${cached}" alt="${esc(tool.name)}">`
    : cached === null
      ? `${toolArt(tool)}<span class="photo-missing-badge" title="Файл фотографии отсутствует на диске">нет файла</span>`
      : `${toolArt(tool)}<span class="photo-loading-hint">загрузка…</span>`;
  queueMicrotask(() => { if (!urlCache.has(p.id)) ensurePhotoLoaded(p.id); });
  return `<div class="photo-frame ${slotClass}" data-photo-slot="${p.id}" data-tool-name="${esc(tool.name)}" data-tool-fallback="${tool.id}">${inner}</div>`;
}
