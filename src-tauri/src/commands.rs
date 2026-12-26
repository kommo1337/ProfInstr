use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use rusqlite::Connection;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::db::{run_db, AppState};
use crate::documents::{
    get_document_data as build_doc_model, render_document_html as build_html,
    render_document_preview_html as build_preview_html,
};
use crate::domain::{days_ago_iso, month_label_ru, month_prefix, today_iso};
use crate::domain::{inventory as inv_domain, mechanics as mech_domain, operations as op_domain, tools as tool_domain};
use crate::error::AppError;
use crate::models::*;
use crate::pdf::{prepare_print_document, render_html_to_pdf};
use crate::photos;

fn parse_int_value(v: &Value, field_message: &str) -> Result<i64, AppError> {
    if let Some(n) = v.as_i64() {
        return Ok(n);
    }
    if let Some(n) = v.as_u64() {
        return i64::try_from(n).map_err(|_| AppError::validation(field_message));
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() && f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64 {
            return Ok(f as i64);
        }
    }
    if let Some(s) = v.as_str() {
        let t = s.trim();
        if !t.is_empty() {
            if let Ok(n) = t.parse::<i64>() {
                return Ok(n);
            }
        }
    }
    Err(AppError::validation(field_message))
}

fn parse_optional_nonnegative(v: &Value) -> Result<Option<i64>, AppError> {
    if v.is_null() {
        return Ok(None);
    }
    let n = parse_int_value(v, "Фактическое количество должно быть целым числом от 0 и больше или пустым полем (прочерк).")?;
    if n < 0 {
        return Err(AppError::validation("Фактическое количество не может быть отрицательным. Укажите 0 или большее целое число."));
    }
    Ok(Some(n))
}

async fn run_dialog<T, F>(app: &AppHandle, f: F) -> Result<T, AppError>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let result = f();
        let _ = tx.send(result);
    })
    .map_err(|e| AppError::Internal(format!("Ошибка диалога выбора файла: {e}")))?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(15 * 60))
            .map_err(|_| AppError::validation("Диалог выбора файла закрыт по таймауту или отменён."))
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

fn doc_query(
    kind: String,
    inventory_id: Option<i64>,
    mechanic_id: Option<i64>,
    include_zero: Option<bool>,
    only_special: Option<bool>,
    all_mechanics: Option<bool>,
) -> DocumentQuery {
    DocumentQuery {
        kind,
        inventory_id,
        mechanic_id,
        include_zero: include_zero.unwrap_or(false),
        only_special: only_special.unwrap_or(false),
        all_mechanics: all_mechanics.unwrap_or(true),
    }
}

// ---------- Bootstrap ----------

#[tauri::command]
pub async fn get_bootstrap(state: State<'_, AppState>) -> Result<BootstrapData, AppError> {
    run_db(&state, |conn| {
        let tools = tool_domain::list_tools(conn, None, Some("all"))?;
        let all_mechs = mech_domain::list_mechanics(conn, true)?;
        let mechanics: Vec<Mechanic> = all_mechs.iter().filter(|m| !m.is_hidden).cloned().collect();
        let hidden_mechanics: Vec<Mechanic> = all_mechs.iter().filter(|m| m.is_hidden).cloned().collect();
        let balances = op_domain::get_balances(conn, None, None, None, false, false, None)?;
        let recent_operations = op_domain::list_operations(conn, &OperationFilter {
            include_cancelled: false,
            limit: Some(8),
            ..Default::default()
        })?.items;

        let today = today_iso();
        let month_prefix_str = month_prefix();
        let month_ops_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM operations WHERE cancelled_at IS NULL AND substr(operation_date, 1, 7) = ?1",
            [&month_prefix_str],
            |r| r.get(0),
        )?;
        let week_from = days_ago_iso(7);
        let week_ops_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM operations WHERE cancelled_at IS NULL AND operation_date >= ?1",
            [&week_from],
            |r| r.get(0),
        )?;
        let on_hands_total: i64 = balances.rows.iter().filter(|r| r.quantity > 0).map(|r| r.quantity).sum();

        let open_drafts = inv_domain::list_inventories(conn, Some("draft"))?;
        let draft_progress = if let Some(first) = open_drafts.first() {
            let d = inv_domain::get_inventory(conn, first.id)?;
            let percent = if d.summary.total > 0 { d.summary.filled * 100 / d.summary.total } else { 0 };
            Some(DraftProgress {
                id: first.id,
                inventory_date: first.inventory_date.clone(),
                filled: d.summary.filled,
                total: d.summary.total,
                percent,
            })
        } else {
            None
        };
        let open_draft_count = open_drafts.len() as i64;

        Ok(BootstrapData {
            tools,
            mechanics,
            hidden_mechanics,
            balances: balances.rows,
            recent_operations,
            stats: DashboardStats {
                on_hands_total,
                month_ops_count,
                week_ops_count,
                negative_count: balances.negative_count,
                month_label: month_label_ru(),
                draft_progress,
            },
            open_draft_count,
            open_drafts,
            today,
        })
    })
    .await
}

// ---------- Механики ----------

#[tauri::command]
pub async fn list_mechanics(state: State<'_, AppState>, include_hidden: Option<bool>) -> Result<Vec<Mechanic>, AppError> {
    let inc = include_hidden.unwrap_or(false);
    run_db(&state, move |conn| mech_domain::list_mechanics(conn, inc)).await
}

#[tauri::command]
pub async fn create_mechanic(state: State<'_, AppState>, full_name: String) -> Result<Mechanic, AppError> {
    run_db(&state, move |conn| mech_domain::create_mechanic(conn, &full_name)).await
}

#[tauri::command]
pub async fn update_mechanic(state: State<'_, AppState>, id: i64, full_name: String) -> Result<Mechanic, AppError> {
    run_db(&state, move |conn| mech_domain::update_mechanic(conn, id, &full_name)).await
}

#[tauri::command]
pub async fn set_mechanic_hidden(state: State<'_, AppState>, id: i64, hidden: bool) -> Result<Mechanic, AppError> {
    run_db(&state, move |conn| mech_domain::set_mechanic_hidden(conn, id, hidden)).await
}

// ---------- Инструменты и фото ----------

#[tauri::command]
pub async fn list_tools(state: State<'_, AppState>, search: Option<String>, kind_filter: Option<String>) -> Result<Vec<Tool>, AppError> {
    run_db(&state, move |conn| tool_domain::list_tools(conn, search.as_deref(), kind_filter.as_deref())).await
}

#[tauri::command]
pub async fn create_tool(state: State<'_, AppState>, name: String, unit: String, is_special: bool) -> Result<Tool, AppError> {
    run_db(&state, move |conn| tool_domain::create_tool(conn, &name, &unit, is_special)).await
}

#[tauri::command]
pub async fn update_tool(state: State<'_, AppState>, id: i64, name: String, unit: String, is_special: bool) -> Result<Tool, AppError> {
    run_db(&state, move |conn| tool_domain::update_tool(conn, id, &name, &unit, is_special)).await
}

#[tauri::command]
pub async fn delete_tool(state: State<'_, AppState>, id: i64) -> Result<(), AppError> {
    let photos_dir = state.paths.photos_dir.clone();
    run_db(&state, move |conn| tool_domain::delete_tool(conn, id, &photos_dir)).await
}

#[tauri::command]
pub async fn add_tool_photos(
    app: AppHandle,
    state: State<'_, AppState>,
    tool_id: i64,
    source_paths: Option<Vec<String>>,
) -> Result<Vec<ToolPhoto>, AppError> {
    let mut paths: Vec<PathBuf> = source_paths.unwrap_or_default().into_iter().map(PathBuf::from).collect();
    if paths.is_empty() {
        let picked = run_dialog(&app, || {
            rfd::FileDialog::new()
                .add_filter("Фотографии (JPG, PNG, WebP)", &["jpg", "jpeg", "png", "webp"])
                .pick_files()
        })
        .await?;
        match picked {
            Some(files) => paths = files,
            None => return Ok(Vec::new()),
        }
    }
    let photos_dir = state.paths.photos_dir.clone();
    run_db(&state, move |conn| photos::add_tool_photos(conn, &photos_dir, tool_id, paths)).await
}

#[tauri::command]
pub async fn remove_tool_photo(state: State<'_, AppState>, photo_id: i64) -> Result<(), AppError> {
    let photos_dir = state.paths.photos_dir.clone();
    run_db(&state, move |conn| photos::remove_tool_photo(conn, &photos_dir, photo_id)).await
}

#[tauri::command]
pub async fn reorder_tool_photos(state: State<'_, AppState>, tool_id: i64, photo_ids: Vec<i64>) -> Result<Vec<ToolPhoto>, AppError> {
    run_db(&state, move |conn| photos::reorder_tool_photos(conn, tool_id, photo_ids)).await
}

#[tauri::command]
pub async fn set_primary_photo(state: State<'_, AppState>, photo_id: i64) -> Result<Vec<ToolPhoto>, AppError> {
    run_db(&state, move |conn| photos::set_primary_photo(conn, photo_id)).await
}

#[tauri::command]
pub async fn get_photo_data_url(state: State<'_, AppState>, photo_id: i64) -> Result<Option<String>, AppError> {
    let photos_dir = state.paths.photos_dir.clone();
    run_db(&state, move |conn| photos::get_photo_data_url(conn, &photos_dir, photo_id)).await
}

// ---------- Операции и остатки ----------

#[tauri::command]
pub async fn create_operation(
    state: State<'_, AppState>,
    kind: String,
    tool_id: i64,
    mechanic_id: i64,
    quantity: Value,
    operation_date: String,
    comment: Option<String>,
) -> Result<OperationResult, AppError> {
    let qty = parse_int_value(&quantity, "Количество операции должно быть целым числом больше 0.")?;
    run_db(&state, move |conn| {
        op_domain::create_operation(conn, &kind, tool_id, mechanic_id, qty, &operation_date, comment.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn cancel_operation(
    state: State<'_, AppState>,
    operation_id: i64,
    cancellation_note: Option<String>,
) -> Result<OperationResult, AppError> {
    run_db(&state, move |conn| op_domain::cancel_operation(conn, operation_id, cancellation_note.as_deref())).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn list_operations(
    state: State<'_, AppState>,
    search: Option<String>,
    kinds: Option<Vec<String>>,
    date_from: Option<String>,
    date_to: Option<String>,
    mechanic_id: Option<i64>,
    tool_id: Option<i64>,
    include_cancelled: Option<bool>,
    sort_by: Option<String>,
    sort_dir: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<OperationListResult, AppError> {
    let filter = OperationFilter {
        search,
        kinds,
        date_from,
        date_to,
        mechanic_id,
        tool_id,
        include_cancelled: include_cancelled.unwrap_or(true),
        sort_by,
        sort_dir,
        limit,
        offset,
    };
    run_db(&state, move |conn| op_domain::list_operations(conn, &filter)).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn get_balances(
    state: State<'_, AppState>,
    date: Option<String>,
    mechanic_id: Option<i64>,
    tool_id: Option<i64>,
    include_zero: Option<bool>,
    only_negative: Option<bool>,
    search: Option<String>,
) -> Result<BalancesResponse, AppError> {
    run_db(&state, move |conn| {
        op_domain::get_balances(conn, date.as_deref(), mechanic_id, tool_id, include_zero.unwrap_or(false), only_negative.unwrap_or(false), search.as_deref())
    })
    .await
}

// ---------- Инвентаризации ----------

#[tauri::command]
pub async fn list_inventories(state: State<'_, AppState>, status: Option<String>) -> Result<Vec<Inventory>, AppError> {
    run_db(&state, move |conn| inv_domain::list_inventories(conn, status.as_deref())).await
}

#[tauri::command]
pub async fn create_inventory(
    state: State<'_, AppState>,
    inventory_date: Option<String>,
    allow_multiple_drafts: Option<bool>,
) -> Result<Inventory, AppError> {
    let date = inventory_date.unwrap_or_else(today_iso);
    let allow = allow_multiple_drafts.unwrap_or(false);
    run_db(&state, move |conn| inv_domain::create_inventory(conn, &date, allow)).await
}

#[tauri::command]
pub async fn get_inventory(state: State<'_, AppState>, id: i64) -> Result<InventoryDetail, AppError> {
    run_db(&state, move |conn| inv_domain::get_inventory(conn, id)).await
}

#[tauri::command]
pub async fn add_inventory_line(state: State<'_, AppState>, inventory_id: i64, mechanic_id: i64, tool_id: i64) -> Result<InventoryLine, AppError> {
    run_db(&state, move |conn| inv_domain::add_inventory_line(conn, inventory_id, mechanic_id, tool_id)).await
}

#[tauri::command]
pub async fn remove_inventory_line(state: State<'_, AppState>, line_id: i64) -> Result<(), AppError> {
    run_db(&state, move |conn| inv_domain::remove_inventory_line(conn, line_id)).await
}

#[tauri::command]
pub async fn update_inventory_actual(state: State<'_, AppState>, line_id: i64, actual_quantity: Value) -> Result<InventoryLine, AppError> {
    let val = parse_optional_nonnegative(&actual_quantity)?;
    run_db(&state, move |conn| inv_domain::update_inventory_actual(conn, line_id, val)).await
}

#[tauri::command]
pub async fn recalculate_inventory(
    state: State<'_, AppState>,
    inventory_id: i64,
    confirm_changes: Option<bool>,
) -> Result<RecalculateResult, AppError> {
    let confirm = confirm_changes.unwrap_or(false);
    run_db(&state, move |conn| inv_domain::recalculate_inventory(conn, inventory_id, confirm)).await
}

#[tauri::command]
pub async fn close_inventory(state: State<'_, AppState>, id: i64) -> Result<Inventory, AppError> {
    run_db(&state, move |conn| inv_domain::close_inventory(conn, id)).await
}

// ---------- Документы ----------

#[tauri::command]
pub async fn get_document_data(
    state: State<'_, AppState>,
    kind: String,
    inventory_id: Option<i64>,
    mechanic_id: Option<i64>,
    include_zero: Option<bool>,
    only_special: Option<bool>,
    all_mechanics: Option<bool>,
) -> Result<DocumentModel, AppError> {
    let q = doc_query(kind, inventory_id, mechanic_id, include_zero, only_special, all_mechanics);
    run_db(&state, move |conn| build_doc_model(conn, &q)).await
}

#[tauri::command]
pub async fn render_document_html(
    state: State<'_, AppState>,
    kind: String,
    inventory_id: Option<i64>,
    mechanic_id: Option<i64>,
    include_zero: Option<bool>,
    only_special: Option<bool>,
    all_mechanics: Option<bool>,
) -> Result<RenderedDocument, AppError> {
    let q = doc_query(kind, inventory_id, mechanic_id, include_zero, only_special, all_mechanics);
    run_db(&state, move |conn| {
        let model = build_doc_model(conn, &q)?;
        let html = build_html(&model);
        Ok(RenderedDocument {
            html,
            file_name: model.file_name.clone(),
            title: model.title.clone(),
            draft_warning: model.preliminary_warning.is_some() || model.status.as_deref() == Some("draft"),
        })
    })
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn render_document_preview(
    state: State<'_, AppState>,
    kind: String,
    inventory_id: Option<i64>,
    mechanic_id: Option<i64>,
    include_zero: Option<bool>,
    only_special: Option<bool>,
    all_mechanics: Option<bool>,
) -> Result<RenderedDocument, AppError> {
    let q = doc_query(kind, inventory_id, mechanic_id, include_zero, only_special, all_mechanics);
    run_db(&state, move |conn| {
        let model = build_doc_model(conn, &q)?;
        let html = build_preview_html(&model);
        Ok(RenderedDocument {
            html,
            file_name: model.file_name.clone(),
            title: model.title.clone(),
            draft_warning: model.preliminary_warning.is_some() || model.status.as_deref() == Some("draft"),
        })
    })
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn export_document_pdf(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: String,
    inventory_id: Option<i64>,
    mechanic_id: Option<i64>,
    include_zero: Option<bool>,
    only_special: Option<bool>,
    all_mechanics: Option<bool>,
    target_path: Option<String>,
) -> Result<ExportPdfResult, AppError> {
    let q = doc_query(kind, inventory_id, mechanic_id, include_zero, only_special, all_mechanics);
    let (html, default_name) = run_db(&state, move |conn| {
        let model = build_doc_model(conn, &q)?;
        let html = build_html(&model);
        Ok((html, model.file_name))
    })
    .await?;

    let target = match target_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(p) => {
            let mut pb = PathBuf::from(p);
            if pb.extension().and_then(|s| s.to_str()).map(|e| e.to_lowercase() != "pdf").unwrap_or(true) {
                pb.set_extension("pdf");
            }
            pb
        }
        None => {
            let suggested = default_name.clone();
            let chosen = run_dialog(&app, move || {
                rfd::FileDialog::new()
                    .add_filter("PDF-документ", &["pdf"])
                    .set_file_name(&suggested)
                    .save_file()
            })
            .await?;
            chosen.ok_or_else(|| AppError::validation("Сохранение PDF отменено пользователем."))?
        }
    };

    let tmp_dir = state.paths.tmp_dir.clone();
    let final_path = target.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = render_html_to_pdf(&app, &html, &tmp_dir)?;
        std::fs::write(&final_path, &bytes).map_err(|e| {
            tracing::error!(path = %final_path.display(), error = %e, "Не удалось записать PDF");
            AppError::Pdf(format!("Не удалось сохранить PDF по пути «{}». Проверьте права доступа и что файл не открыт в другой программе.", final_path.display()))
        })?;
        tracing::info!(path = %final_path.display(), "PDF сохранён");
        Ok(ExportPdfResult { path: final_path.to_string_lossy().to_string() })
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn print_document(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: String,
    inventory_id: Option<i64>,
    mechanic_id: Option<i64>,
    include_zero: Option<bool>,
    only_special: Option<bool>,
    all_mechanics: Option<bool>,
) -> Result<(), AppError> {
    let q = doc_query(kind, inventory_id, mechanic_id, include_zero, only_special, all_mechanics);
    let (html, title) = run_db(&state, move |conn| {
        let model = build_doc_model(conn, &q)?;
        Ok((build_html(&model), model.title.clone()))
    })
    .await?;
    let tmp_dir = state.paths.tmp_dir.clone();
    tauri::async_runtime::spawn_blocking(move || prepare_print_document(&app, &html, &tmp_dir, &title))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn open_file_location(path: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            return Err(AppError::validation("Путь к файлу пуст."));
        }
        let status = std::process::Command::new("explorer.exe")
            .arg(format!("/select,\"{}\"", trimmed.trim_matches('"')))
            .spawn();
        match status {
            Ok(_) => Ok(()),
            Err(e) => {
                tracing::error!(error = %e, "Не удалось открыть проводник");
                Err(AppError::validation("Не удалось открыть папку с файлом в Проводнике Windows."))
            }
        }
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}

pub fn _check_conn_unused(_: &Connection) {}
