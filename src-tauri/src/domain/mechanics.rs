use rusqlite::{Connection, Row};

use super::{norm_text, now_iso};
use crate::error::AppError;
use crate::models::Mechanic;

pub fn row_to_mechanic(row: &Row<'_>) -> rusqlite::Result<Mechanic> {
    Ok(Mechanic {
        id: row.get(0)?,
        full_name: row.get(1)?,
        is_hidden: row.get::<_, i64>(2)? != 0,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

fn validate_name(full_name: &str) -> Result<String, AppError> {
    let trimmed = full_name.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("Укажите ФИО механика — поле не должно быть пустым."));
    }
    if trimmed.chars().count() > 150 {
        return Err(AppError::validation("ФИО слишком длинное: укажите не более 150 символов."));
    }
    Ok(trimmed.to_string())
}

pub fn list_mechanics(conn: &Connection, include_hidden: bool) -> Result<Vec<Mechanic>, AppError> {
    let sql = if include_hidden {
        "SELECT id, full_name, is_hidden, created_at, updated_at FROM mechanics"
    } else {
        "SELECT id, full_name, is_hidden, created_at, updated_at FROM mechanics WHERE is_hidden = 0"
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], row_to_mechanic)?;
    let mut items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    items.sort_by_key(|m| (m.is_hidden, norm_text(&m.full_name)));
    Ok(items)
}

pub fn get_mechanic(conn: &Connection, id: i64) -> Result<Mechanic, AppError> {
    conn.query_row(
        "SELECT id, full_name, is_hidden, created_at, updated_at FROM mechanics WHERE id = ?1",
        [id],
        row_to_mechanic,
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Механик"),
        other => AppError::Database(other),
    })
}

pub fn create_mechanic(conn: &mut Connection, full_name: &str) -> Result<Mechanic, AppError> {
    let name = validate_name(full_name)?;
    let now = now_iso();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO mechanics(full_name, is_hidden, created_at, updated_at) VALUES (?1, 0, ?2, ?2)",
        rusqlite::params![name, now],
    )?;
    let id = tx.last_insert_rowid();
    tx.commit()?;
    get_mechanic(conn, id)
}

pub fn update_mechanic(conn: &mut Connection, id: i64, full_name: &str) -> Result<Mechanic, AppError> {
    let name = validate_name(full_name)?;
    let now = now_iso();
    let tx = conn.transaction()?;
    let exists: bool = tx.query_row("SELECT 1 FROM mechanics WHERE id = ?1", [id], |_| Ok(true)).or_else(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => Ok(false),
        other => Err(other),
    })?;
    if !exists {
        return Err(AppError::not_found("Механик"));
    }
    tx.execute(
        "UPDATE mechanics SET full_name = ?1, updated_at = ?2 WHERE id = ?3",
        rusqlite::params![name, now, id],
    )?;
    tx.execute(
        "UPDATE inventory_lines SET mechanic_full_name = ?1 WHERE mechanic_id = ?2 AND inventory_id IN (SELECT id FROM inventories WHERE status = 'draft')",
        rusqlite::params![name, id],
    )?;
    tx.commit()?;
    get_mechanic(conn, id)
}

pub fn set_mechanic_hidden(conn: &mut Connection, id: i64, hidden: bool) -> Result<Mechanic, AppError> {
    let now = now_iso();
    let changed = conn.execute(
        "UPDATE mechanics SET is_hidden = ?1, updated_at = ?2 WHERE id = ?3",
        rusqlite::params![if hidden { 1 } else { 0 }, now, id],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("Механик"));
    }
    get_mechanic(conn, id)
}
