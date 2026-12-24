use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow};
use uuid::Uuid;

use crate::error::AppError;

const PDF_WINDOW_LABEL: &str = "pdf-renderer";

pub fn render_html_to_pdf(app: &AppHandle, html: &str, tmp_dir: &Path) -> Result<Vec<u8>, AppError> {
    let started = Instant::now();
    #[cfg(windows)]
    {
        std::fs::create_dir_all(tmp_dir)?;
        let html_path = tmp_dir.join(format!("pdf-{}.html", Uuid::new_v4().simple()));
        std::fs::write(&html_path, html.as_bytes())?;

        let result = render_pdf_via_window(app, &html_path);
        if let Err(e) = std::fs::remove_file(&html_path) {
            tracing::warn!(path = %html_path.display(), error = %e, "Не удалось удалить временный HTML PDF");
        }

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
fn cdp_call(window: &WebviewWindow, method: &str, params: Value) -> Result<Value, AppError> {
    let (tx, rx) = mpsc::channel();
    let method_owned = method.to_string();
    window
        .with_webview(move |webview| {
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
            let _ = tx.send(result);
        })
        .map_err(|e| AppError::Internal(format!("with_webview: {e}")))?;

    rx.recv_timeout(Duration::from_secs(30))
        .map_err(|_| AppError::Pdf("WebView2 не ответил при формировании PDF в течение 30 секунд. Повторите попытку.".into()))?
        .map_err(|msg| AppError::Pdf(format!("Ошибка формирования PDF ({method}): {msg}")))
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

pub fn prepare_print_document(app: &AppHandle, html: &str, tmp_dir: &Path, title: &str) -> Result<(), AppError> {
    #[cfg(windows)]
    {
        std::fs::create_dir_all(tmp_dir)?;
        let html_path = tmp_dir.join(format!("print-{}.html", Uuid::new_v4().simple()));
        std::fs::write(&html_path, html.as_bytes())?;
        let file_url = url::Url::from_file_path(&html_path)
            .map_err(|_| AppError::Pdf("Не удалось построить адрес документа для печати.".into()))?;
        let expected_href = file_url.as_str().to_string();

        let label = "print-view";
        let window = if let Some(w) = app.get_webview_window(label) {
            w
        } else {
            tauri::WebviewWindowBuilder::new(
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
            .map_err(|e| AppError::Pdf(format!("Не удалось открыть окно печати: {e}")))?
        };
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
        if ready {
            #[cfg(windows)]
            {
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
                let dialog_res = rx.recv_timeout(Duration::from_secs(15)).map_err(|_| AppError::Pdf("Системный диалог печати не ответил вовремя.".into()))?;
                match dialog_res {
                    Ok(()) => tracing::info!("Открыт стандартный системный диалог печати Windows (ShowPrintUI SYSTEM)"),
                    Err(e) => {
                        tracing::warn!(error = %e, "ShowPrintUI SYSTEM не поддержан — fallback на window.print()");
                        window.print().map_err(|e| AppError::Pdf(format!("Не удалось открыть диалог печати Windows: {e}")))?;
                    }
                }
            }
        } else {
            return Err(AppError::Pdf("Документ печати не загрузился вовремя. Повторите попытку.".into()));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, html, tmp_dir, title);
        Err(AppError::Pdf("Печать через WebView2 поддерживается на Windows.".into()))
    }
}
