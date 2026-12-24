use std::collections::BTreeMap;

use rusqlite::{Connection, Row, Transaction};

use super::{format_signed, norm_text, now_iso, today_iso, validate_date};
use crate::error::AppError;
use crate::models::{BalanceRow, BalancesResponse, Operation, OperationFilter, OperationListResult, OperationResult};

pub const KINDS: [&str; 4] = ["issue", "return", "write_off", "loss"];

pub fn kind_sign(kind: &str) -> Result<i64, AppError> {
    match kind {
        "issue" => Ok(1),
        "return" | "write_off" | "loss" => Ok(-1),
        _ => Err(AppError::validation("Неизвестный вид операции. Выберите выдачу, возврат, списание или потерю.")),
    }
}

pub fn kind_label(kind: &str) -> &'static str {
    match kind {
        "issue" => "Выдача",
        "return" => "Возврат",
        "write_off" => "Списание",
        "loss" => "Потеря",
        _ => "Операция",
    }
}

pub fn format_quantity_with_sign(op: &Operation) -> String {
    if op.kind == "issue" {
        format!("+{}", op.quantity)
    } else {
        format_quantity_with_sign_inner(op.quantity)
    }
}

fn format_quantity_with_sign_inner(q: i64) -> String {
    format!("−{q}")
}

fn row_to_operation(row: &Row<'_>) -> rusqlite::Result<Operation> {
    let kind: String = row.get(3)?;
    let quantity: i64 = row.get(4)?;
    let signed_quantity = if kind == "issue" { quantity } else { -quantity };
    Ok(Operation {
        id: row.get(0)?,
        tool_id: row.get(1)?,
        mechanic_id: row.get(2)?,
        kind,
        quantity,
        signed_quantity,
        operation_date: row.get(5)?,
        created_at: row.get(6)?,
        cancelled_at: row.get(7)?,
        cancellation_note: row.get(8)?,
        comment: row.get(9)?,
        tool_name: row.get(10)?,
        unit: row.get(11)?,
        is_special: row.get::<_, i64>(12)? != 0,
        mechanic_full_name: row.get(13)?,
        mechanic_hidden: row.get::<_, i64>(14)? != 0,
    })
}

const OP_SELECT: &str = "SELECT o.id, o.tool_id, o.mechanic_id, o.kind, o.quantity, o.operation_date, o.created_at, \
    o.cancelled_at, o.cancellation_note, o.comment, t.name AS tool_name, t.unit, t.is_special, \
    m.full_name AS mechanic_full_name, m.is_hidden FROM operations o \
    JOIN tools t ON t.id = o.tool_id JOIN mechanics m ON m.id = o.mechanic_id";

pub fn get_operation(conn: &Connection, id: i64) -> Result<Operation, AppError> {
    conn.query_row(&format!("{OP_SELECT} WHERE o.id = ?1"), [id], row_to_operation)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Операция"),
            other => AppError::Database(other),
        })
}

pub fn balance_pair_tx(
    tx: &Transaction<'_>,
    tool_id: i64,
    mechanic_id: i64,
    as_of: Option<&str>,
) -> Result<i64, AppError> {
    let value = match as_of {
        Some(date) => tx.query_row(
            "SELECT COALESCE(SUM(CASE WHEN kind = 'issue' THEN quantity ELSE -quantity END), 0) \
             FROM operations WHERE cancelled_at IS NULL AND tool_id = ?1 AND mechanic_id = ?2 AND operation_date <= ?3",
            rusqlite::params![tool_id, mechanic_id, date],
            |r| r.get(0),
        )?,
        None => tx.query_row(
            "SELECT COALESCE(SUM(CASE WHEN kind = 'issue' THEN quantity ELSE -quantity END), 0) \
             FROM operations WHERE cancelled_at IS NULL AND tool_id = ?1 AND mechanic_id = ?2",
            rusqlite::params![tool_id, mechanic_id],
            |r| r.get(0),
        )?,
    };
    Ok(value)
}

pub fn pair_balance_on_date(
    conn: &Connection,
    tool_id: i64,
    mechanic_id: i64,
    as_of: &str,
) -> Result<i64, AppError> {
    Ok(conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN kind = 'issue' THEN quantity ELSE -quantity END), 0) \
         FROM operations WHERE cancelled_at IS NULL AND tool_id = ?1 AND mechanic_id = ?2 AND operation_date <= ?3",
        rusqlite::params![tool_id, mechanic_id, as_of],
        |r| r.get(0),
    )?)
}

pub fn create_operation(
    conn: &mut Connection,
    kind: &str,
    tool_id: i64,
    mechanic_id: i64,
    quantity: i64,
    operation_date: &str,
    comment: Option<&str>,
) -> Result<OperationResult, AppError> {
    kind_sign(kind)?;
    if quantity <= 0 {
        return Err(AppError::validation("Количество операции должно быть целым числом больше 0."));
    }
    let date = operation_date.trim();
    validate_date(date)?;

    let tool_exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM tools WHERE id = ?1)", [tool_id], |r| r.get(0))?;
    if !tool_exists {
        return Err(AppError::validation("Выбранный инструмент не найден. Обновите справочник и выберите инструмент заново."));
    }
    let mechanic_hidden: Option<i64> = conn
        .query_row("SELECT is_hidden FROM mechanics WHERE id = ?1", [mechanic_id], |r| r.get(0))
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })?;
    match mechanic_hidden {
        None => return Err(AppError::validation("Выбранный механик не найден. Обновите список и выберите механика заново.")),
        Some(1) => return Err(AppError::HiddenMechanic),
        _ => {}
    }

    let now = now_iso();
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO operations(tool_id, mechanic_id, kind, quantity, operation_date, created_at, comment) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![tool_id, mechanic_id, kind, quantity, date, now, comment.map(str::trim).filter(|s| !s.is_empty())],
    )?;
    let id = tx.last_insert_rowid();
    let balance = balance_pair_tx(&tx, tool_id, mechanic_id, None)?;
    tx.commit()?;

    let operation = get_operation(conn, id)?;
    tracing::info!(operation_id = id, kind, quantity, tool_id, mechanic_id, %operation_date, "Operation created");
    Ok(OperationResult { operation, balance })
}

pub fn cancel_operation(conn: &mut Connection, operation_id: i64, note: Option<&str>) -> Result<OperationResult, AppError> {
    let exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM operations WHERE id = ?1)", [operation_id], |r| r.get(0))?;
    if !exists {
        return Err(AppError::not_found("Операция"));
    }
    let now = now_iso();
    let tx = conn.transaction()?;
    let changed = tx.execute(
        "UPDATE operations SET cancelled_at = ?1, cancellation_note = ?2 WHERE id = ?3 AND cancelled_at IS NULL",
        rusqlite::params![now, note.map(str::trim).filter(|s| !s.is_empty()), operation_id],
    )?;
    if changed == 0 {
        return Err(AppError::AlreadyCancelled);
    }
    let (tool_id, mechanic_id): (i64, i64) = tx.query_row(
        "SELECT tool_id, mechanic_id FROM operations WHERE id = ?1",
        [operation_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let balance = balance_pair_tx(&tx, tool_id, mechanic_id, None)?;
    tx.commit()?;

    let operation = get_operation(conn, operation_id)?;
    tracing::info!(operation_id, "Operation cancelled");
    Ok(OperationResult { operation, balance })
}

pub fn list_operations(conn: &Connection, filter: &OperationFilter) -> Result<OperationListResult, AppError> {
    let mut sql = String::from(OP_SELECT);
    let mut sql_where: Vec<String> = Vec::new();
    if !filter.include_cancelled {
        sql_where.push("o.cancelled_at IS NULL".to_string());
    }
    if let Some(from) = &filter.date_from {
        if !from.trim().is_empty() {
            validate_date(from.trim())?;
            sql_where.push(format!("o.operation_date >= '{}'", from.trim().replace('\'', "''")));
        }
    }
    if let Some(to) = &filter.date_to {
        if !to.trim().is_empty() {
            validate_date(to.trim())?;
            sql_where.push(format!("o.operation_date <= '{}'", to.trim().replace('\'', "''")));
        }
    }
    if let Some(mid) = filter.mechanic_id {
        sql_where.push(format!("o.mechanic_id = {mid}"));
    }
    if let Some(tid) = filter.tool_id {
        sql_where.push(format!("o.tool_id = {tid}"));
    }
    if !sql_where.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&sql_where.join(" AND "));
    }
    // Текущие значения параметров фильтра безопасны (integers), а строки дат прошли validate_date.
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], row_to_operation)?;
    let mut items: Vec<Operation> = rows.collect::<rusqlite::Result<Vec<_>>>()?;

    if let Some(kinds) = &filter.kinds {
        let valid: Vec<&str> = kinds.iter().map(|s| s.as_str()).filter(|k| KINDS.contains(k)).collect();
        if !valid.is_empty() {
            items.retain(|op| valid.contains(&op.kind.as_str()));
        }
    }
    if let Some(search) = &filter.search {
        let q = norm_text(search.trim());
        if !q.is_empty() {
            items.retain(|op| norm_text(&op.tool_name).contains(&q) || norm_text(&op.mechanic_full_name).contains(&q));
        }
    }

    let sort_by = filter.sort_by.as_deref().unwrap_or("createdAt");
    let desc = filter.sort_dir.as_deref() != Some("asc");
    items.sort_by(|a, b| {
        let ord = match sort_by {
            "operationDate" => (&a.operation_date, a.id).cmp(&(&b.operation_date, b.id)),
            "kind" => kind_label(&a.kind).cmp(kind_label(&b.kind)).then(a.id.cmp(&b.id)),
            "mechanic" => norm_text(&a.mechanic_full_name).cmp(&norm_text(&b.mechanic_full_name)).then(a.id.cmp(&b.id)),
            "tool" => norm_text(&a.tool_name).cmp(&norm_text(&b.tool_name)).then(a.id.cmp(&b.id)),
            "quantity" => a.quantity.cmp(&b.quantity).then(a.id.cmp(&b.id)),
            "status" => (a.cancelled_at.is_some(), a.id).cmp(&(b.cancelled_at.is_some(), b.id)),
            _ => a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)),
        };
        if desc { ord.reverse() } else { ord }
    });

    let total = items.len() as i64;
    let offset = filter.offset.unwrap_or(0).max(0) as usize;
    let limit = filter.limit.unwrap_or(500).max(0) as usize;
    let paged: Vec<Operation> = items.into_iter().skip(offset).take(if limit == 0 { usize::MAX } else { limit }).collect();
    Ok(OperationListResult { items: paged, total })
}

pub fn get_balances(
    conn: &Connection,
    date: Option<&str>,
    mechanic_id: Option<i64>,
    tool_id: Option<i64>,
    include_zero: bool,
    only_negative: bool,
    search: Option<&str>,
) -> Result<BalancesResponse, AppError> {
    let as_of = match date.map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => {
            validate_date(d)?;
            Some(d.to_string())
        }
        None => None,
    };

    let mut tools_stmt = conn.prepare("SELECT id, name, unit, is_special FROM tools ORDER BY name")?;
    let tools_vec: Vec<(i64, String, String, bool)> = tools_stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, i64>(3)? != 0)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut mech_stmt = conn.prepare("SELECT id, full_name, is_hidden FROM mechanics")?;
    let mut mechs: Vec<(i64, String, bool)> = mech_stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    mechs.sort_by_key(|m| (m.2, norm_text(&m.1)));

    let mut sum_map: std::collections::HashMap<(i64, i64), i64> = std::collections::HashMap::new();
    {
        let (sql, has_date) = match &as_of {
            Some(_) => ("SELECT tool_id, mechanic_id, SUM(CASE WHEN kind='issue' THEN quantity ELSE -quantity END) FROM operations WHERE cancelled_at IS NULL AND operation_date <= ?1 GROUP BY tool_id, mechanic_id", true),
            None => ("SELECT tool_id, mechanic_id, SUM(CASE WHEN kind='issue' THEN quantity ELSE -quantity END) FROM operations WHERE cancelled_at IS NULL GROUP BY tool_id, mechanic_id", false),
        };
        let _ = has_date;
        let mut stmt = conn.prepare(sql)?;
        let rows: Vec<(i64, i64, i64)> = match &as_of {
            Some(d) => stmt.query_map([d], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?,
            None => stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?,
        };
        for (tid, mid, q) in rows {
            sum_map.insert((tid, mid), q);
        }
    }

    let q_search = search.map(norm_text).filter(|s| !s.is_empty());
    let mut rows: Vec<BalanceRow> = Vec::new();
    for (mid, mname, mhidden) in mechs.iter() {
        if let Some(want_mid) = mechanic_id {
            if want_mid != *mid {
                continue;
            }
        }
        for (tid, tname, unit, is_special) in tools_vec.iter() {
            if let Some(want_tid) = tool_id {
                if want_tid != *tid {
                    continue;
                }
            }
            let quantity = sum_map.get(&(*tid, *mid)).copied().unwrap_or(0);
            if *mhidden && quantity == 0 && mechanic_id.is_none() {
                continue;
            }
            if !include_zero && quantity == 0 {
                continue;
            }
            if only_negative && quantity >= 0 {
                continue;
            }
            if let Some(s) = &q_search {
                if !norm_text(tname).contains(s) && !norm_text(mname).contains(s) {
                    continue;
                }
            }
            rows.push(BalanceRow {
                tool_id: *tid,
                tool_name: tname.clone(),
                unit: unit.clone(),
                is_special: *is_special,
                mechanic_id: *mid,
                mechanic_full_name: mname.clone(),
                mechanic_hidden: *mhidden,
                quantity,
            });
        }
    }
    rows.sort_by(|a, b| {
        norm_text(&a.mechanic_full_name)
            .cmp(&norm_text(&b.mechanic_full_name))
            .then(norm_text(&a.tool_name).cmp(&norm_text(&b.tool_name)))
    });

    let mut totals_map: BTreeMap<String, i64> = BTreeMap::new();
    let mut negative_count = 0;
    let mut nonzero_count = 0;
    for r in &rows {
        *totals_map.entry(r.unit.clone()).or_insert(0) += r.quantity;
        if r.quantity < 0 {
            negative_count += 1;
        }
        if r.quantity != 0 {
            nonzero_count += 1;
        }
    }
    let _ = format_signed(0);
    Ok(BalancesResponse {
        rows,
        unit_totals: super::sort_unit_totals(totals_map),
        negative_count,
        nonzero_count,
    })
}

pub fn signed_quantity_text(op: &Operation) -> String {
    if op.cancelled_at.is_some() {
        format!("0 ({} {})", format_signed(op.signed_quantity), op.unit)
    } else {
        format!("{}{}", if op.signed_quantity >= 0 { "+" } else { "" }, format_signed(op.signed_quantity))
    }
}

pub fn today() -> String {
    today_iso()
}
