import { demoInvoke } from './demo-adapter.js';
import { normalizeApiError } from './api-errors.js';

const tauriInvoke = typeof window !== 'undefined' ? window.__TAURI__?.core?.invoke : null;

export const isDesktop = Boolean(tauriInvoke);

export async function invokeCommand(command, payload = {}) {
  if (tauriInvoke) {
    try {
      return await tauriInvoke(command, payload);
    } catch (err) {
      throw normalizeApiError(err);
    }
  }
  return demoInvoke(command, payload);
}
