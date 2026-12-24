export function normalizeApiError(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try { obj = JSON.parse(trimmed); } catch { obj = { message: trimmed }; }
    } else {
      obj = { message: trimmed };
    }
  }
  const code = typeof obj?.code === 'string' ? obj.code : 'UNKNOWN';
  let message = typeof obj?.message === 'string' ? obj.message.trim() : '';
  if (!message || /rusqlite|sql error|panicked|backtrace|no such table|constraint failed/i.test(message)) {
    message = 'Не удалось выполнить действие. Проверьте введённые данные и повторите попытку.';
  }
  return { code, message, details: obj?.details ?? null };
}

export function errorMessage(err) {
  return normalizeApiError(err).message;
}

export function validationMessage(text) {
  return { code: 'VALIDATION_ERROR', message: text, details: null };
}
