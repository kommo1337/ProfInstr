use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;

use crate::error::AppError;

const MIGRATIONS: &[(i32, &str)] = &[
    (1, include_str!("../migrations/0001_init.sql")),
    (2, include_str!("../migrations/0002_operation_notes.sql")),
];

#[derive(Clone, Debug)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub photos_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub tmp_dir: PathBuf,
}

impl AppPaths {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            photos_dir: data_dir.join("photos"),
            logs_dir: data_dir.join("logs"),
            tmp_dir: data_dir.join("tmp"),
            data_dir,
        }
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("profinst.db")
    }

    pub fn create_dirs(&self) -> Result<(), AppError> {
        for dir in [&self.data_dir, &self.photos_dir, &self.logs_dir, &self.tmp_dir] {
            fs::create_dir_all(dir)?;
        }
        Ok(())
    }

    pub fn clean_tmp(&self) -> Result<(), AppError> {
        fs::create_dir_all(&self.tmp_dir)?;
        for entry in fs::read_dir(&self.tmp_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.is_file() {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub paths: AppPaths,
}

impl AppState {
    pub fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>, AppError> {
        self.db
            .lock()
            .map_err(|_| AppError::Internal("Блокировка соединения с базой данных недоступна".into()))
    }
}

pub fn open_connection(path: &Path) -> Result<Connection, AppError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(path)?;
    configure_connection(&conn)?;
    run_migrations(&conn)?;
    Ok(conn)
}

pub fn open_in_memory() -> Result<Connection, AppError> {
    let conn = Connection::open_in_memory()?;
    configure_connection(&conn)?;
    run_migrations(&conn)?;
    Ok(conn)
}

fn configure_connection(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA synchronous = NORMAL;",
    )?;
    Ok(())
}

pub fn run_migrations(conn: &Connection) -> Result<(), AppError> {
    let current: i32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    let target = MIGRATIONS.last().map(|m| m.0).unwrap_or(0);
    if current > target {
        return Err(AppError::validation(
            "База данных создана более новой версией программы. Обновите приложение.",
        ));
    }
    for (version, sql) in MIGRATIONS {
        if *version > current {
            tracing::info!(from_version = current, to_version = *version, "Applying DB migration");
            conn.execute_batch("BEGIN IMMEDIATE")?;
            let apply_result = (|| -> Result<(), rusqlite::Error> {
                conn.execute_batch(sql)?;
                conn.pragma_update(None, "user_version", *version)?;
                Ok(())
            })();
            match apply_result {
                Ok(()) => {
                    conn.execute_batch("COMMIT")?;
                    tracing::info!(schema_version = *version, "DB migration applied");
                }
                Err(e) => {
                    let _ = conn.execute_batch("ROLLBACK");
                    return Err(AppError::Database(e));
                }
            }
        }
    }
    Ok(())
}

pub fn init_app_state(data_dir: PathBuf) -> Result<AppState, AppError> {
    let paths = AppPaths::new(data_dir);
    paths.create_dirs()?;
    paths.clean_tmp()?;
    let conn = open_connection(&paths.db_path())?;
    let version: i32 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    tracing::info!(schema_version = version, path = %paths.db_path().display(), "Database opened");
    Ok(AppState {
        db: Arc::new(Mutex::new(conn)),
        paths,
    })
}

pub async fn run_db<F, T>(state: &tauri::State<'_, AppState>, f: F) -> Result<T, AppError>
where
    F: FnOnce(&mut Connection) -> Result<T, AppError> + Send + 'static,
    T: Send + 'static,
{
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = db
            .lock()
            .map_err(|_| AppError::Internal("Не удалось заблокировать базу данных".into()))?;
        f(&mut guard)
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
}
