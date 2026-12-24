use std::collections::{BTreeMap, HashMap};

use rusqlite::{Connection, Row};
use serde_json::json;

use super::{format_date_ru, norm_text, now_iso, validate_date};
use crate::error::{unfilled_error, AppError};
use crate::models::{
    Inventory, InventoryDetail, InventoryLine, InventorySummary, RecalculateResult,
};

fn row_to_inventory(row: &Row<'_>) -> rusqlite::Result<Inventory> {
    Ok(Inventory {
        id: row.get(0)?,
        inventory_date: row.get(1)?,
        status: row.get(2)?,
        accounting_as_of: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        closed_at: row.get(6)?,
        line_count: row.get(7)?,
        filled_count: row.get(8)?,
    })
}

const INV_SELECT: &str = "SELECT i.id, i.inventory_date, i.status, i.accounting_as_of, i.created_at, i.updated_at, i.closed_at, \
    COUNT(l.id) AS line_count, COUNT(l.actual_quantity) AS filled_count \
    FROM inventories i LEFT JOIN inventory_lines l ON l.inventory_id = i.id";

pub fn get_inventory_header(conn: &Connection, id: i64) -> Result<Inventory, AppError> {
    conn.query_row(&format!("{INV_SELECT} WHERE i.id = ?1 GROUP BY i.id"), [id], row_to_inventory)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Инвентаризация"),
            other => AppError::Database(other),
        })
}

pub fn list_inventories(conn: &Connection, status: Option<&str>) -> Result<Vec<Inventory>, AppError> {
    let sql = match status {
        Some("draft") => format!("{INV_SELECT} WHERE i.status = 'draft' GROUP BY i.id"),
        Some("closed") => format!("{INV_SELECT} WHERE i.status = 'closed' GROUP BY i.id"),
        _ => format!("{INV_SELECT} GROUP BY i.id"),
    };
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], row_to_inventory)?;
    let mut items = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    items.sort_by(|a, b| {
        (if a.status == "draft" { 0 } else { 1 }, std::cmp::Reverse(&a.inventory_date), std::cmp::Reverse(a.id))
            .cmp(&(if b.status == "draft" { 0 } else { 1 }, std::cmp::Reverse(&b.inventory_date), std::cmp::Reverse(b.id)))
    });
    Ok(items)
}

fn accounting_map_on_date(conn: &Connection, inventory_date: &str) -> Result<HashMap<(i64, i64), i64>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT tool_id, mechanic_id, SUM(CASE WHEN kind = 'issue' THEN quantity ELSE -quantity END) \
         FROM operations WHERE cancelled_at IS NULL AND operation_date <= ?1 GROUP BY tool_id, mechanic_id",
    )?;
    let rows = stmt.query_map([inventory_date], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
    })?;
    let mut map = HashMap::new();
    for r in rows {
        let (t, m, q) = r?;
        if q != 0 {
            map.insert((t, m), q);
        }
    }
    Ok(map)
}

pub fn create_inventory(
    conn: &mut Connection,
    inventory_date: &str,
    allow_multiple_drafts: bool,
) -> Result<Inventory, AppError> {
    let date = inventory_date.trim();
    validate_date(date)?;

    if !allow_multiple_drafts {
        let drafts = list_inventories(conn, Some("draft"))?;
        if let Some(first) = drafts.first() {
            let details = json!({ "drafts": drafts });
            return Err(AppError::DraftExists(format_date_ru(&first.inventory_date), details));
        }
    }

    let now = now_iso();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO inventories(inventory_date, status, accounting_as_of, created_at, updated_at) \
         VALUES (?1, 'draft', ?2, ?2, ?2)",
        rusqlite::params![date, now],
    )?;
    let id = tx.last_insert_rowid();

    let acc_map = accounting_map_on_date(&tx, date)?;
    let mut stmt_t = tx.prepare("SELECT id, name, unit, is_special FROM tools")?;
    let tool_meta: HashMap<i64, (String, String, bool)> = stmt_t
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, (r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)? != 0))))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .collect();
    drop(stmt_t);

    let mut stmt_m = tx.prepare("SELECT id, full_name FROM mechanics")?;
    let mech_meta: HashMap<i64, String> = stmt_m
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .collect();
    drop(stmt_m);

    for ((tool_id, mechanic_id), qty) in acc_map.iter() {
        if let (Some((tname, unit, special)), Some(mname)) = (tool_meta.get(tool_id), mech_meta.get(mechanic_id)) {
            tx.execute(
                "INSERT INTO inventory_lines(inventory_id, tool_id, mechanic_id, accounting_quantity, actual_quantity, discrepancy, \
                 tool_name, unit, is_special, mechanic_full_name, is_manual) VALUES (?1,?2,?3,?4,NULL,NULL,?5,?6,?7,?8,0)",
                rusqlite::params![id, tool_id, mechanic_id, qty, tname, unit, if *special { 1 } else { 0 }, mname],
            )?;
        }
    }
    tx.commit()?;

    tracing::info!(inventory_id = id, %inventory_date, lines = acc_map.len(), "Inventory draft created");
    get_inventory_header(conn, id)
}

fn query_lines(conn: &Connection, inventory_id: i64, is_draft: bool) -> Result<Vec<InventoryLine>, AppError> {
    let name_col = if is_draft { "t.name" } else { "l.tool_name" };
    let unit_col = if is_draft { "t.unit" } else { "l.unit" };
    let special_col = if is_draft { "t.is_special" } else { "l.is_special" };
    let mech_col = if is_draft { "m.full_name" } else { "l.mechanic_full_name" };
    let sql = format!(
        "SELECT l.id, l.inventory_id, l.tool_id, l.mechanic_id, l.accounting_quantity, l.actual_quantity, l.discrepancy, \
         {name_col} AS eff_name, {unit_col} AS eff_unit, {special_col} AS eff_special, {mech_col} AS eff_mech, l.is_manual \
         FROM inventory_lines l JOIN tools t ON t.id = l.tool_id JOIN mechanics m ON m.id = l.mechanic_id \
         WHERE l.inventory_id = ?1"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([inventory_id], |row| {
        Ok(InventoryLine {
            id: row.get(0)?,
            inventory_id: row.get(1)?,
            tool_id: row.get(2)?,
            mechanic_id: row.get(3)?,
            accounting_quantity: row.get(4)?,
            actual_quantity: row.get(5)?,
            discrepancy: row.get(6)?,
            tool_name: row.get(7)?,
            unit: row.get(8)?,
            is_special: row.get::<_, i64>(9)? != 0,
            mechanic_full_name: row.get(10)?,
            is_manual: row.get::<_, i64>(11)? != 0,
        })
    })?;
    let mut lines = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    lines.sort_by(|a, b| {
        norm_text(&a.mechanic_full_name)
            .cmp(&norm_text(&b.mechanic_full_name))
            .then(norm_text(&a.tool_name).cmp(&norm_text(&b.tool_name)))
            .then(a.id.cmp(&b.id))
    });
    Ok(lines)
}

pub fn get_inventory(conn: &Connection, id: i64) -> Result<InventoryDetail, AppError> {
    let inventory = get_inventory_header(conn, id)?;
    let lines = query_lines(conn, id, inventory.status == "draft")?;
    let total = lines.len() as i64;
    let filled = lines.iter().filter(|l| l.actual_quantity.is_some()).count() as i64;
    let shortage_count = lines.iter().filter(|l| l.discrepancy.map(|d| d < 0).unwrap_or(false)).count() as i64;
    let surplus_count = lines.iter().filter(|l| l.discrepancy.map(|d| d > 0).unwrap_or(false)).count() as i64;
    let summary = InventorySummary {
        total,
        filled,
        remaining: total - filled,
        shortage_count,
        surplus_count,
        discrepancy_count: shortage_count + surplus_count,
    };
    Ok(InventoryDetail { inventory, lines, summary })
}

fn ensure_draft(conn: &Connection, inventory_id: i64) -> Result<Inventory, AppError> {
    let inv = get_inventory_header(conn, inventory_id)?;
    if inv.status != "draft" {
        return Err(AppError::InventoryClosed);
    }
    Ok(inv)
}

pub fn add_inventory_line(
    conn: &mut Connection,
    inventory_id: i64,
    mechanic_id: i64,
    tool_id: i64,
) -> Result<InventoryLine, AppError> {
    let inv = ensure_draft(conn, inventory_id)?;
    let tool: (String, String, i64) = conn
        .query_row("SELECT name, unit, is_special FROM tools WHERE id = ?1", [tool_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::validation("Выбранный инструмент не найден. Обновите справочник."),
            other => AppError::Database(other),
        })?;
    let mechanic_name: String = conn
        .query_row("SELECT full_name FROM mechanics WHERE id = ?1", [mechanic_id], |r| r.get(0))
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::validation("Выбранный механик не найден. Обновите список."),
            other => AppError::Database(other),
        })?;
    let existing: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM inventory_lines WHERE inventory_id = ?1 AND mechanic_id = ?2 AND tool_id = ?3)",
        rusqlite::params![inventory_id, mechanic_id, tool_id],
        |r| r.get(0),
    )?;
    if existing {
        return Err(AppError::DuplicateInventoryLine);
    }

    let accounting = super::operations::pair_balance_on_date(conn, tool_id, mechanic_id, &inv.inventory_date)?;
    let now = now_iso();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO inventory_lines(inventory_id, tool_id, mechanic_id, accounting_quantity, actual_quantity, discrepancy, \
         tool_name, unit, is_special, mechanic_full_name, is_manual) VALUES (?1,?2,?3,?4,NULL,NULL,?5,?6,?7,?8,1)",
        rusqlite::params![inventory_id, tool_id, mechanic_id, accounting, tool.0, tool.1, tool.2, mechanic_name],
    )?;
    let line_id = tx.last_insert_rowid();
    tx.execute("UPDATE inventories SET updated_at = ?1 WHERE id = ?2", rusqlite::params![now, inventory_id])?;
    tx.commit()?;

    get_line(conn, line_id)
}

pub fn get_line(conn: &Connection, line_id: i64) -> Result<InventoryLine, AppError> {
    let inv_id: i64 = conn.query_row("SELECT inventory_id FROM inventory_lines WHERE id = ?1", [line_id], |r| r.get(0)).map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Строка инвентаризации"),
        other => AppError::Database(other),
    })?;
    let inv = get_inventory_header(conn, inv_id)?;
    query_lines(conn, inv_id, inv.status == "draft")?
        .into_iter()
        .find(|l| l.id == line_id)
        .ok_or_else(|| AppError::not_found("Строка инвентаризации"))
}

pub fn remove_inventory_line(conn: &mut Connection, line_id: i64) -> Result<(), AppError> {
    let (inv_id, is_manual): (i64, i64) = conn
        .query_row("SELECT inventory_id, is_manual FROM inventory_lines WHERE id = ?1", [line_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Строка инвентаризации"),
            other => AppError::Database(other),
        })?;
    ensure_draft(conn, inv_id)?;
    if is_manual == 0 {
        return Err(AppError::LineNotManual);
    }
    let now = now_iso();
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM inventory_lines WHERE id = ?1", [line_id])?;
    tx.execute("UPDATE inventories SET updated_at = ?1 WHERE id = ?2", rusqlite::params![now, inv_id])?;
    tx.commit()?;
    Ok(())
}

pub fn update_inventory_actual(
    conn: &mut Connection,
    line_id: i64,
    actual_quantity: Option<i64>,
) -> Result<InventoryLine, AppError> {
    if let Some(v) = actual_quantity {
        if v < 0 {
            return Err(AppError::validation("Фактическое количество не может быть отрицательным. Укажите целое число от 0 и больше."));
        }
    }
    let (inv_id, accounting): (i64, i64) = conn
        .query_row("SELECT inventory_id, accounting_quantity FROM inventory_lines WHERE id = ?1", [line_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Строка инвентаризации"),
            other => AppError::Database(other),
        })?;
    ensure_draft(conn, inv_id)?;
    let discrepancy = actual_quantity.map(|a| a - accounting);
    let now = now_iso();
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE inventory_lines SET actual_quantity = ?1, discrepancy = ?2 WHERE id = ?3",
        rusqlite::params![actual_quantity, discrepancy, line_id],
    )?;
    tx.execute("UPDATE inventories SET updated_at = ?1 WHERE id = ?2", rusqlite::params![now, inv_id])?;
    tx.commit()?;
    get_line(conn, line_id)
}

pub fn recalculate_inventory(
    conn: &mut Connection,
    inventory_id: i64,
    confirm_changes: bool,
) -> Result<RecalculateResult, AppError> {
    let inv = ensure_draft(conn, inventory_id)?;
    let lines = query_lines(conn, inventory_id, true)?;
    let acc_map = accounting_map_on_date(conn, &inv.inventory_date)?;

    let existing_keys: std::collections::HashSet<(i64, i64)> =
        lines.iter().map(|l| (l.tool_id, l.mechanic_id)).collect();
    let mut changed_filled = 0i64;
    let mut changed_accounting = 0i64;
    for l in &lines {
        let new_q = acc_map.get(&(l.tool_id, l.mechanic_id)).copied().unwrap_or(0);
        if new_q != l.accounting_quantity {
            changed_accounting += 1;
            if l.actual_quantity.is_some() {
                changed_filled += 1;
            }
        }
    }
    let new_pairs: Vec<((i64, i64), i64)> = acc_map
        .iter()
        .filter(|(k, _)| !existing_keys.contains(k))
        .map(|(k, v)| (*k, *v))
        .collect();

    if !confirm_changes && changed_filled > 0 {
        return Ok(RecalculateResult {
            applied: false,
            changed_filled_count: changed_filled,
            changed_accounting_count: changed_accounting,
            added_lines: new_pairs.len() as i64,
            detail: get_inventory(conn, inventory_id)?,
        });
    }

    let now = now_iso();
    let tx = conn.transaction()?;
    for l in &lines {
        let new_q = acc_map.get(&(l.tool_id, l.mechanic_id)).copied().unwrap_or(0);
        let new_disc = l.actual_quantity.map(|a| a - new_q);
        tx.execute(
            "UPDATE inventory_lines SET accounting_quantity = ?1, discrepancy = ?2, \
             tool_name = (SELECT name FROM tools WHERE id = tool_id), \
             unit = (SELECT unit FROM tools WHERE id = tool_id), \
             is_special = (SELECT is_special FROM tools WHERE id = tool_id), \
             mechanic_full_name = (SELECT full_name FROM mechanics WHERE id = mechanic_id) WHERE id = ?3",
            rusqlite::params![new_q, new_disc, l.id],
        )?;
    }
    for ((tool_id, mechanic_id), qty) in new_pairs.iter() {
        let (tname, unit, special): (String, String, i64) =
            tx.query_row("SELECT name, unit, is_special FROM tools WHERE id = ?1", [tool_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?;
        let mname: String = tx.query_row("SELECT full_name FROM mechanics WHERE id = ?1", [mechanic_id], |r| r.get(0))?;
        tx.execute(
            "INSERT INTO inventory_lines(inventory_id, tool_id, mechanic_id, accounting_quantity, actual_quantity, discrepancy, \
             tool_name, unit, is_special, mechanic_full_name, is_manual) VALUES (?1,?2,?3,?4,NULL,NULL,?5,?6,?7,?8,0)",
            rusqlite::params![inventory_id, tool_id, mechanic_id, qty, tname, unit, special, mname],
        )?;
    }
    tx.execute(
        "UPDATE inventories SET accounting_as_of = ?1, updated_at = ?1 WHERE id = ?2",
        rusqlite::params![now, inventory_id],
    )?;
    tx.commit()?;

    Ok(RecalculateResult {
        applied: true,
        changed_filled_count: changed_filled,
        changed_accounting_count: changed_accounting,
        added_lines: new_pairs.len() as i64,
        detail: get_inventory(conn, inventory_id)?,
    })
}

pub fn close_inventory(conn: &mut Connection, id: i64) -> Result<Inventory, AppError> {
    let inv = get_inventory_header(conn, id)?;
    if inv.status != "draft" {
        return Err(AppError::InventoryAlreadyClosed);
    }
    let unfilled: i64 = conn.query_row(
        "SELECT COUNT(*) FROM inventory_lines WHERE inventory_id = ?1 AND actual_quantity IS NULL",
        [id],
        |r| r.get(0),
    )?;
    if unfilled > 0 {
        return Err(unfilled_error(unfilled));
    }

    let now = now_iso();
    let tx = conn.transaction()?;
    let changed = tx.execute(
        "UPDATE inventories SET status = 'closed', closed_at = ?1, updated_at = ?1 WHERE id = ?2 AND status = 'draft'",
        rusqlite::params![now, id],
    )?;
    if changed == 0 {
        return Err(AppError::InventoryAlreadyClosed);
    }
    tx.execute(
        "UPDATE inventory_lines SET \
         tool_name = (SELECT name FROM tools WHERE id = tool_id), \
         unit = (SELECT unit FROM tools WHERE id = tool_id), \
         is_special = (SELECT is_special FROM tools WHERE id = tool_id), \
         mechanic_full_name = (SELECT full_name FROM mechanics WHERE id = mechanic_id), \
         discrepancy = actual_quantity - accounting_quantity WHERE inventory_id = ?1",
        [id],
    )?;
    tx.commit()?;

    tracing::info!(inventory_id = id, "Inventory closed");
    get_inventory_header(conn, id)
}

pub fn sorted_unit_map(rows: impl Iterator<Item = (String, i64)>) -> Vec<crate::models::UnitTotal> {
    let mut map: BTreeMap<String, i64> = BTreeMap::new();
    for (u, q) in rows {
        *map.entry(u).or_insert(0) += q;
    }
    super::sort_unit_totals(map)
}
