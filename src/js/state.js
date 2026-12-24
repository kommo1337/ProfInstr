import { invokeCommand } from './tauri-bridge.js';

let bootstrap = null;
const listeners = new Set();

export function getBootstrap() {
  return bootstrap;
}

export function setBootstrap(data) {
  bootstrap = data;
  for (const fn of listeners) fn(bootstrap);
}

export function onBootstrap(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function refreshBootstrap() {
  const data = await invokeCommand('get_bootstrap');
  setBootstrap(data);
  return data;
}

export function allMechanics() {
  if (!bootstrap) return [];
  return [...(bootstrap.mechanics || []), ...(bootstrap.hiddenMechanics || [])];
}

export function initials(fullName) {
  return String(fullName || '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part[0] || '')
    .join('')
    .toUpperCase();
}
