use std::collections::HashMap;

use rusqlite::{Connection, Row};

use super::{norm_text, now_iso};
use crate::error::AppError;
use crate::models::{Tool, ToolPhoto};

pub fn row_to_tool(row: &Row<'_>) -> rusqlite::Result<Tool> {
    Ok(Tool {
        id: row.get(0)?,
        name: row.get(1)?,
        unit: row.get(2)?,
        is_special: row.get::<_, i64>(3)? != 0,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        photos: Vec::new(),
        total_quantity: 0,
        nonzero_count: 0,
        negative_count: 0,
        in_use: false,
    })
}

pub fn photos_for_tools(conn: &Connection) -> Result<HashMap<i64, Vec<ToolPhoto>>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, tool_id, file_path, sort_order, is_primary FROM tool_photos ORDER BY sort_order ASC, id ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(ToolPhoto {
            id: row.get(0)?,
            tool_id: row.get(1)?,
            file_path: row.get(2)?,
            sort_order: row.get(3)?,
            is_primary: row.get::<_, i64>(4)? != 0,
        })
    })?;
    let mut map: HashMap<i64, Vec<ToolPhoto>> = HashMap::new();
    for r in rows {
        let p = r?;
        map.entry(p.tool_id).or_default().push(p);
    }
    Ok(map)
}

fn validate_fields(name: &str, unit: &str) -> Result<(String, String), AppError> {
    let name = name.trim();
    let unit = unit.trim();
    if name.is_empty() {
        return Err(AppError::validation("Укажите название инструмента — поле не должно быть пустым."));
    }
    if name.chars().count() > 200 {
        return Err(AppError::validation("Название инструмента слишком длинное: не более 200 символов."));
    }
    if unit.is_empty() {
        return Err(AppError::validation("Укажите единицу измерения, например «шт.», «компл.» или «набор»."));
    }
    if unit.chars().count() > 30 {
        return Err(AppError::validation("Единица измерения слишком длинная: не более 30 символов."));
    }
    Ok((name.to_string(), unit.to_string()))
}

fn enrich_tools(conn: &Connection, tools: &mut Vec<Tool>) -> Result<(), AppError> {
    let mut photo_map = photos_for_tools(conn)?;

    let mut sums: HashMap<(i64, i64), i64> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT tool_id, mechanic_id, SUM(CASE WHEN kind = 'issue' THEN quantity ELSE -quantity END) \
             FROM operations WHERE cancelled_at IS NULL GROUP BY tool_id, mechanic_id",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))?;
        for r in rows {
            let (t, m, q) = r?;
            sums.insert((t, m), q);
        }
    }

    let mut in_use: HashMap<i64, bool> = HashMap::new();
    for sql in ["SELECT DISTINCT tool_id FROM operations", "SELECT DISTINCT tool_id FROM inventory_lines"] {
        let mut stmt = conn.prepare(sql)?;
        let ids = stmt.query_map([], |r| r.get::<_, i64>(0))?;
        for id in ids {
            in_use.insert(id?, true);
        }
    }

    for t in tools.iter_mut() {
        t.photos = photo_map.remove(&t.id).unwrap_or_default();
        t.in_use = in_use.get(&t.id).copied().unwrap_or(false);
        let mut total = 0i64;
        let mut nonzero = 0i64;
        let mut negative = 0i64;
        for ((tid, _), q) in sums.iter() {
            if *tid == t.id {
                total += q;
                if *q != 0 {
                    nonzero += 1;
                }
                if *q < 0 {
                    negative += 1;
                }
            }
        }
        t.total_quantity = total;
        t.nonzero_count = nonzero;
        t.negative_count = negative;
    }
    Ok(())
}

pub fn list_tools(conn: &Connection, search: Option<&str>, kind_filter: Option<&str>) -> Result<Vec<Tool>, AppError> {
    let mut stmt = conn.prepare("SELECT id, name, unit, is_special, created_at, updated_at FROM tools")?;
    let rows = stmt.query_map([], row_to_tool)?;
    let mut tools = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    enrich_tools(conn, &mut tools)?;

    let q = search.map(norm_text).filter(|s| !s.is_empty());
    let kind = kind_filter.unwrap_or("all");
    tools.retain(|t| {
        let ok_search = q.as_ref().map(|s| norm_text(&t.name).contains(s)).unwrap_or(true);
        let ok_kind = match kind {
            "special" => t.is_special,
            "regular" => !t.is_special,
            _ => true,
        };
        ok_search && ok_kind
    });
    tools.sort_by_key(|t| norm_text(&t.name));
    Ok(tools)
}

pub fn get_tool(conn: &Connection, id: i64) -> Result<Tool, AppError> {
    let mut tools = vec![conn
        .query_row(
            "SELECT id, name, unit, is_special, created_at, updated_at FROM tools WHERE id = ?1",
            [id],
            row_to_tool,
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Инструмент"),
            other => AppError::Database(other),
        })?];
    enrich_tools(conn, &mut tools)?;
    Ok(tools.remove(0))
}

pub fn create_tool(conn: &mut Connection, name: &str, unit: &str, is_special: bool) -> Result<Tool, AppError> {
    let (name, unit) = validate_fields(name, unit)?;
    let now = now_iso();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO tools(name, unit, is_special, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        rusqlite::params![name, unit, if is_special { 1 } else { 0 }, now],
    )?;
    let id = tx.last_insert_rowid();
    tx.commit()?;
    get_tool(conn, id)
}

pub fn update_tool(conn: &mut Connection, id: i64, name: &str, unit: &str, is_special: bool) -> Result<Tool, AppError> {
    let (name, unit) = validate_fields(name, unit)?;
    let now = now_iso();
    let tx = conn.transaction()?;
    let changed = tx.execute(
        "UPDATE tools SET name = ?1, unit = ?2, is_special = ?3, updated_at = ?4 WHERE id = ?5",
        rusqlite::params![name, unit, if is_special { 1 } else { 0 }, now, id],
    )?;
    if changed == 0 {
        return Err(AppError::not_found("Инструмент"));
    }
    tx.execute(
        "UPDATE inventory_lines SET tool_name = ?1, unit = ?2, is_special = ?3 WHERE tool_id = ?4 AND inventory_id IN (SELECT id FROM inventories WHERE status = 'draft')",
        rusqlite::params![name, unit, if is_special { 1 } else { 0 }, id],
    )?;
    tx.commit()?;
    get_tool(conn, id)
}

pub fn delete_tool(conn: &mut Connection, id: i64, photos_dir: &std::path::Path) -> Result<(), AppError> {
    get_tool(conn, id)?;
    let used_ops: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM operations WHERE tool_id = ?1)", [id], |r| r.get(0))?;
    let used_inv: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM inventory_lines WHERE tool_id = ?1)", [id], |r| r.get(0))?;
    if used_ops || used_inv {
        return Err(AppError::ToolInUse);
    }

    let mut photo_files: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT file_path FROM tool_photos WHERE tool_id = ?1")?;
        let rows = stmt.query_map([id], |r| r.get::<_, String>(0))?;
        for r in rows {
            photo_files.push(r?);
        }
    }

    let tx = conn.transaction()?;
    tx.execute("DELETE FROM tools WHERE id = ?1", [id])?;
    tx.commit()?;

    for rel in photo_files {
        let clean_rel = rel.replace('\\', "/");
        if clean_rel.contains("..") {
            continue;
        }
        let path = photos_dir.join(&clean_rel);
        if path.is_file() {
            if let Err(e) = std::fs::remove_file(&path) {
                tracing::warn!(path = %path.display(), error = %e, "Не удалось удалить файл фотографии удалённого инструмента");
            }
        }
    }
    let _ = std::fs::remove_dir(photos_dir.join(id.to_string()));
    Ok(())
}
