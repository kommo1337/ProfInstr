pub mod commands;
pub mod db;
pub mod documents;
pub mod domain;
pub mod error;
pub mod logging;
pub mod models;
pub mod pdf;
pub mod photos;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(pdf::PdfRenderState::default())
        .manage(pdf::PrintState::default())
        .setup(|app| {
            let app_data_dir = std::env::var_os("PROFINST_DATA_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(app.path().app_data_dir()?);
            std::fs::create_dir_all(&app_data_dir)?;

            let logs_dir = app_data_dir.join("logs");
            let log_guard = logging::init_logging(&logs_dir);
            app.manage(log_guard);

            tracing::info!(data_dir = %app_data_dir.display(), "Инициализация рабочего каталога приложения");
            let state = db::init_app_state(app_data_dir)?;
            if let Ok(conn) = state.lock_conn() {
                photos::cleanup_orphan_photos(&conn, &state.paths.photos_dir);
            }
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap,
            commands::list_mechanics,
            commands::create_mechanic,
            commands::update_mechanic,
            commands::set_mechanic_hidden,
            commands::list_tools,
            commands::create_tool,
            commands::update_tool,
            commands::delete_tool,
            commands::add_tool_photos,
            commands::remove_tool_photo,
            commands::reorder_tool_photos,
            commands::set_primary_photo,
            commands::get_photo_data_url,
            commands::create_operation,
            commands::cancel_operation,
            commands::list_operations,
            commands::get_balances,
            commands::list_inventories,
            commands::create_inventory,
            commands::get_inventory,
            commands::add_inventory_line,
            commands::remove_inventory_line,
            commands::update_inventory_actual,
            commands::recalculate_inventory,
            commands::close_inventory,
            commands::get_document_data,
            commands::render_document_html,
            commands::render_document_preview,
            commands::export_document_pdf,
            commands::print_document,
            commands::open_file_location
        ])
        .run(tauri::generate_context!())
        .expect("Ошибка запуска ProfInst");
}
