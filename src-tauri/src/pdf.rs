use std::path::Path;
use std::sync::mpsc;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(windows)]
use std::path::PathBuf;
#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(windows)]
use std::sync::Arc;
#[cfg(windows)]
use tauri::WebviewUrl;
#[cfg(windows)]
use uuid::Uuid;

use crate::error::AppError;

const PDF_WINDOW_LABEL: &str = "pdf-renderer";
#[cfg(windows)]
const PRINT_WINDOW_LABEL: &str = "print-view";

#[derive(Default)]
pub struct PdfRenderState {
    lock: Mutex<()>,
}

impl PdfRenderState {
    #[cfg(windows)]
    fn lock(&self) -> MutexGuard<'_, ()> {
        self.lock.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(windows)]
#[derive(Default)]
struct PrintSession {
    active: bool,
    printing: bool,
    html_path: Option<PathBuf>,
    generation: u64,
}

#[cfg(windows)]
#[derive(Default)]
pub struct PrintState {
    inner: Mutex<PrintSession>,
}

#[cfg(not(windows))]
#[derive(Default)]
pub struct PrintState;

#[cfg(windows)]
impl PrintState {
    fn lock(&self) -> MutexGuard<'_, PrintSession> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(windows)]
fn destroy_aux_window(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        if let Err(e) = window.destroy() {
            tracing::warn!(label = label, error = %e, "Не удалось уничтожить дополнительное окно");
        }
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    while app.get_webview_window(label).is_some() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    if app.get_webview_window(label).is_some() {
        tracing::warn!(label = label, "Окно осталось зарегистрировано после destroy()");
    }
}

#[cfg(windows)]
fn cleanup_pdf_window(app: &AppHandle) {
    destroy_aux_window(app, PDF_WINDOW_LABEL);
}

pub fn render_html_to_pdf(app: &AppHandle, html: &str, tmp_dir: &Path) -> Result<Vec<u8>, AppError> {
    let started = Instant::now();
    #[cfg(windows)]
    {
        let pdf_state = app
            .try_state::<PdfRenderState>()
            .ok_or_else(|| AppError::Internal("Состояние рендера PDF не зарегистрировано".into()))?;
        let _render_guard = pdf_state.lock();

        std::fs::create_dir_all(tmp_dir)?;
        let html_path = tmp_dir.join(format!("pdf-{}.html", Uuid::new_v4().simple()));
        std::fs::write(&html_path, html.as_bytes())?;

        let result = render_pdf_via_window(app, &html_path);
        if let Err(e) = std::fs::remove_file(&html_path) {
            tracing::warn!(path = %html_path.display(), error = %e, "Не удалось удалить временный HTML PDF");
        }
        cleanup_pdf_window(app);

        match &result {
            Ok(bytes) => {
                let elapsed = started.elapsed().as_millis();
                tracing::info!(bytes = bytes.len(), elapsed_ms = elapsed, "PDF сформирован");
                if elapsed > 5000 {
                    tracing::warn!(elapsed_ms = elapsed, "PDF формировался дольше целевых 5 секунд");
                }
            }
            Err(e) => {
                tracing::error!(error = %e, elapsed_ms = started.elapsed().as_millis(), "Ошибка экспорта PDF");
            }
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (app, html, tmp_dir);
        Err(AppError::Pdf("Экспорт PDF через WebView2 поддерживается на Windows.".into()))
    }
}

#[cfg(windows)]
fn ensure_pdf_window(app: &AppHandle) -> Result<WebviewWindow, AppError> {
    if let Some(w) = app.get_webview_window(PDF_WINDOW_LABEL) {
        return Ok(w);
    }
    let win = tauri::WebviewWindowBuilder::new(
        app,
        PDF_WINDOW_LABEL,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .title("ProfInst — рендер PDF")
    .inner_size(1240.0, 900.0)
    .position(-30000.0, -30000.0)
    .visible(true)
    .decorations(false)
    .skip_taskbar(true)
    .focused(false)
    .resizable(false)
    .build()
    .map_err(|e| AppError::Pdf(format!("Не удалось открыть модуль формирования PDF: {e}")))?;
    Ok(win)
}

#[cfg(windows)]
fn cdp_call_inner(
    window: &WebviewWindow,
    method: &str,
    params: Value,
    timeout: Duration,
    in_flight: Option<Arc<AtomicBool>>,
) -> Result<Value, AppError> {
    if let Some(flag) = &in_flight {
        flag.store(true, Ordering::SeqCst);
    }
    let flag_done = in_flight.clone();
    let (tx, rx) = mpsc::channel();
    let method_owned = method.to_string();
    let res = window.with_webview(move |webview| {
        let result: Result<Value, String> = (|| {
            use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
            use windows::core::HSTRING;

            unsafe {
                let controller = webview.controller();
                let _ = controller.SetIsVisible(true);
                let core = controller.CoreWebView2().map_err(|e| format!("{e}"))?;
                let method_h = HSTRING::from(method_owned.as_str());
                let params_h = HSTRING::from(params.to_string());
                let (tx_c, rx_c) = mpsc::channel::<Result<String, String>>();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |err, json| {
                    let _ = tx_c.send(err.map(|_| json).map_err(|e| format!("{e}")));
                    Ok(())
                }));
                core.CallDevToolsProtocolMethod(&method_h, &params_h, &handler)
                    .map_err(|e| format!("{e}"))?;
                let json_out = webview2_com::wait_with_pump(rx_c)
                    .map_err(|e| format!("{e:?}"))?
                    .map_err(|e| e)?;
                serde_json::from_str(&json_out).map_err(|e| format!("JSON CDP: {e}"))
            }
        })();
        if let Some(flag) = &flag_done {
            flag.store(false, Ordering::SeqCst);
        }
        let _ = tx.send(result);
    });
    if let Err(e) = res {
        if let Some(flag) = &in_flight {
            flag.store(false, Ordering::SeqCst);
        }
        return Err(AppError::Internal(format!("with_webview: {e}")));
    }

    rx.recv_timeout(timeout)
        .map_err(|_| AppError::Pdf(format!("WebView2 не ответил на {method} за {} мс", timeout.as_millis())))?
        .map_err(|msg| AppError::Pdf(format!("Ошибка WebView2 ({method}): {msg}")))
}

#[cfg(windows)]
fn cdp_call(window: &WebviewWindow, method: &str, params: Value) -> Result<Value, AppError> {
    cdp_call_inner(window, method, params, Duration::from_secs(30), None)
}

#[cfg(windows)]
fn render_pdf_via_window(app: &AppHandle, html_path: &Path) -> Result<Vec<u8>, AppError> {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine as _;

    let window = ensure_pdf_window(app)?;
    tracing::info!("pdf window ready");
    let file_url = url::Url::from_file_path(html_path)
        .map_err(|_| AppError::Pdf("Не удалось построить адрес временного HTML-файла.".into()))?;
    let expected_href = file_url.as_str().to_string();
    window
        .navigate(file_url)
        .map_err(|e| AppError::Pdf(format!("Не удалось загрузить макет документа: {e}")))?;
    tracing::info!(%expected_href, "pdf navigate dispatched");

    let bool_expr = format!(
        "location.href === {} && document.readyState === 'complete' && document.fonts.status === 'loaded'",
        serde_json::to_string(&expected_href).unwrap()
    );
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut ready = false;
    while Instant::now() < deadline {
        if let Ok(v) = cdp_call(
            &window,
            "Runtime.evaluate",
            json!({ "expression": bool_expr, "returnByValue": true }),
        ) {
            if v.get("result").and_then(|r| r.get("value")).and_then(|b| b.as_bool()).unwrap_or(false) {
                ready = true;
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    if !ready {
        return Err(AppError::Pdf("Макет документа не загрузился вовремя (шрифты или страница). Повторите формирование PDF.".into()));
    }

    let response = cdp_call(
        &window,
        "Page.printToPDF",
        json!({
            "printBackground": true,
            "preferCSSPageSize": true,
            "displayHeaderFooter": false,
            "transferMode": "ReturnAsBase64"
        }),
    )?;
    let b64 = response
        .get("data")
        .and_then(|d| d.as_str())
        .ok_or_else(|| AppError::Pdf("WebView2 вернул пустой ответ при создании PDF.".into()))?;
    let bytes = STANDARD
        .decode(b64)
        .map_err(|e| AppError::Pdf(format!("Не удалось декодировать данные PDF: {e}")))?;
    if bytes.len() < 5 || &bytes[..5] != b"%PDF-" {
        return Err(AppError::Pdf("Сформированный файл не является корректным PDF.".into()));
    }
    Ok(bytes)
}

#[cfg(windows)]
fn remove_temp_file(path: &Path) {
    if let Err(e) = std::fs::remove_file(path) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(path = %path.display(), error = %e, "Не удалось удалить временный файл печати");
        }
    }
}

#[cfg(windows)]
fn reset_print_state(state: &PrintState, generation: u64) {
    let mut inner = state.lock();
    if inner.generation == generation {
        inner.active = false;
        inner.printing = false;
        inner.html_path = None;
    }
}

#[cfg(windows)]
fn cleanup_print_session(app: &AppHandle, generation: u64, destroy_window: bool) {
    let temp_path = {
        let state = app.state::<PrintState>();
        let mut inner = state.lock();
        if inner.generation != generation {
            return;
        }
        let path = inner.html_path.clone();
        inner.active = false;
        inner.printing = false;
        inner.html_path = None;
        path
    };
    if destroy_window {
        destroy_aux_window(app, PRINT_WINDOW_LABEL);
    }
    if let Some(path) = temp_path {
        remove_temp_file(&path);
    }
}

#[cfg(windows)]
fn show_system_print_dialog(window: &WebviewWindow) -> Result<(), AppError> {
    use windows::core::Interface;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;

    let (tx, rx) = mpsc::channel();
    window.with_webview(move |webview| {
        let res = unsafe {
            let core = webview.controller().CoreWebView2();
            match core.and_then(|c| c.cast::<ICoreWebView2_16>().map_err(|e| windows::core::Error::from(e))) {
                Ok(c16) => c16.ShowPrintUI(COREWEBVIEW2_PRINT_DIALOG_KIND_SYSTEM).map_err(|e| e.to_string()),
                Err(e) => Err(e.to_string()),
            }
        };
        let _ = tx.send(res);
    })
    .map_err(|e| AppError::Pdf(format!("Не удалось открыть системный диалог печати: {e}")))?;
    rx.recv_timeout(Duration::from_secs(15))
        .map_err(|_| AppError::Pdf("Системный диалог печати не ответил вовремя.".into()))?
        .map_err(|e| AppError::Pdf(e))
}

#[cfg(windows)]
fn start_print_afterprint_watcher(app: &AppHandle, window: &WebviewWindow, generation: u64) {
    let app_bg = app.clone();
    let win_bg = window.clone();
    let spawned = std::thread::Builder::new()
        .name("print-afterprint-watch".into())
        .spawn(move || {
            let in_flight = Arc::new(AtomicBool::new(false));
            loop {
                {
                    let state = app_bg.state::<PrintState>();
                    let inner = state.lock();
                    if inner.generation != generation || !inner.active || !inner.printing {
                        break;
                    }
                }
                if app_bg.get_webview_window(PRINT_WINDOW_LABEL).is_none() {
                    cleanup_print_session(&app_bg, generation, false);
                    break;
                }
                if !in_flight.load(Ordering::SeqCst) {
                    let finished = cdp_call_inner(
                        &win_bg,
                        "Runtime.evaluate",
                        json!({
                            "expression": "window.__profinstPrintFinished === true",
                            "returnByValue": true
                        }),
                        Duration::from_millis(2500),
                        Some(in_flight.clone()),
                    )
                    .ok()
                    .and_then(|v| v.get("result").and_then(|r| r.get("value")).and_then(|b| b.as_bool()))
                    .unwrap_or(false);
                    if finished {
                        cleanup_print_session(&app_bg, generation, true);
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(700));
            }
        });
    if let Err(e) = spawned {
        tracing::warn!(error = %e, "Не удалось запустить наблюдатель завершения печати");
    }
}

pub fn prepare_print_document(app: &AppHandle, html: &str, tmp_dir: &Path, title: &str) -> Result<(), AppError> {
    #[cfg(windows)]
    {
        if let Some(existing) = app.get_webview_window(PRINT_WINDOW_LABEL) {
            let _ = existing.show();
            let _ = existing.set_focus();
            return Err(AppError::Pdf("Диалог печати уже открыт. Завершите или отмените текущую печать перед печатью нового документа.".into()));
        }

        let (generation, html_path) = {
            let state = app.state::<PrintState>();
            let mut inner = state.lock();
            if inner.active {
                return Err(AppError::Pdf("Диалог печати уже открыт. Завершите или отмените текущую печать перед печатью нового документа.".into()));
            }
            std::fs::create_dir_all(tmp_dir)?;
            let path = tmp_dir.join(format!("print-{}.html", Uuid::new_v4().simple()));
            if let Err(e) = std::fs::write(&path, html.as_bytes()) {
                remove_temp_file(&path);
                return Err(e.into());
            }
            inner.generation += 1;
            inner.active = true;
            inner.printing = false;
            inner.html_path = Some(path.clone());
            (inner.generation, path)
        };

        let result = run_print_session(app, &html_path, title, generation);
        if result.is_err() {
            cleanup_print_session(app, generation, true);
        }
        result
    }
    #[cfg(not(windows))]
    {
        let _ = (app, html, tmp_dir, title);
        Err(AppError::Pdf("Печать через WebView2 поддерживается на Windows.".into()))
    }
}

#[cfg(windows)]
fn run_print_session(app: &AppHandle, html_path: &Path, title: &str, generation: u64) -> Result<(), AppError> {
    let file_url = url::Url::from_file_path(html_path)
        .map_err(|_| AppError::Pdf("Не удалось построить адрес документа для печати.".into()))?;
    let expected_href = file_url.as_str().to_string();
    let label = PRINT_WINDOW_LABEL;
    let window = tauri::WebviewWindowBuilder::new(
        app,
        label,
        WebviewUrl::External("about:blank".parse().unwrap()),
    )
    .title(format!("{title} — печать"))
    .inner_size(1280.0, 920.0)
    .min_inner_size(900.0, 650.0)
    .resizable(true)
    .center()
    .visible(true)
    .build()
    .map_err(|e| AppError::Pdf(format!("Не удалось открыть окно печати: {e}")))?;

    let app_ev = app.clone();
    let path_ev = html_path.to_path_buf();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            remove_temp_file(&path_ev);
            let state = app_ev.state::<PrintState>();
            reset_print_state(&state, generation);
        }
    });

    window
        .set_title(&format!("{title} — печать"))
        .map_err(|e| AppError::Internal(e.to_string()))?;
    window
        .navigate(file_url)
        .map_err(|e| AppError::Pdf(format!("Не удалось загрузить документ для печати: {e}")))?;
    window.show().map_err(|e| AppError::Internal(e.to_string()))?;
    let _ = window.set_focus();

    let check_expr = format!(
        "location.href === {} && document.readyState === 'complete' && document.fonts.status === 'loaded'",
        serde_json::to_string(&expected_href).unwrap()
    );
    let mut ready = false;
    for _ in 0..100 {
        if app.get_webview_window(PRINT_WINDOW_LABEL).is_none() {
            return Err(AppError::Pdf("Окно печати закрыто до загрузки документа.".into()));
        }
        if cdp_call(&window, "Runtime.evaluate", json!({ "expression": check_expr, "returnByValue": true }))
            .ok()
            .and_then(|v| v.get("result").and_then(|r| r.get("value")).and_then(|b| b.as_bool()))
            .unwrap_or(false)
        {
            ready = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    if !ready {
        return Err(AppError::Pdf("Документ печати не загрузился вовремя. Повторите попытку.".into()));
    }

    let install_expr = "window.__profinstPrintFinished = false; window.addEventListener('afterprint', () => { window.__profinstPrintFinished = true; }, { once: true }); true";
    let installed = cdp_call(
        &window,
        "Runtime.evaluate",
        json!({ "expression": install_expr, "returnByValue": true }),
    )?;
    if !installed.get("result").and_then(|r| r.get("value")).and_then(|b| b.as_bool()).unwrap_or(false) {
        return Err(AppError::Pdf("Не удалось подготовить отслеживание завершения печати.".into()));
    }

    match show_system_print_dialog(&window) {
        Ok(()) => tracing::info!("Открыт стандартный системный диалог печати Windows (ShowPrintUI SYSTEM)"),
        Err(e) => {
            tracing::warn!(error = %e, "ShowPrintUI SYSTEM не поддержан — fallback на window.print()");
            window.print().map_err(|e| AppError::Pdf(format!("Не удалось открыть диалог печати Windows: {e}")))?;
        }
    }

    {
        let state = app.state::<PrintState>();
        let mut inner = state.lock();
        if inner.generation == generation {
            inner.printing = true;
        }
    }
    start_print_afterprint_watcher(app, &window, generation);
    Ok(())
}
