use std::collections::BTreeMap;
use std::sync::OnceLock;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use rusqlite::Connection;

use crate::domain::{format_date_ru, format_num, format_signed, now_iso, today_iso};
use crate::domain::inventory::get_inventory;
use crate::domain::operations::get_balances;
use crate::error::AppError;
use crate::models::{DocumentGroup, DocumentModel, DocumentQuery, DocumentRow, SummaryCard};

const PRINT_CSS_RAW: &str = include_str!("../templates/print.css");
const FONT_400: &[u8] = include_bytes!("../templates/fonts/manrope-400.ttf");
const FONT_600: &[u8] = include_bytes!("../templates/fonts/manrope-600.ttf");
const FONT_700: &[u8] = include_bytes!("../templates/fonts/manrope-700.ttf");
const FONT_800: &[u8] = include_bytes!("../templates/fonts/manrope-800.ttf");

fn embedded_css() -> &'static str {
    static CSS: OnceLock<String> = OnceLock::new();
    CSS.get_or_init(|| {
        let mut css = PRINT_CSS_RAW.to_string();
        for (weight_file, bytes) in [
            ("manrope-400.ttf", FONT_400),
            ("manrope-600.ttf", FONT_600),
            ("manrope-700.ttf", FONT_700),
            ("manrope-800.ttf", FONT_800),
        ] {
            let uri = format!("data:font/ttf;base64,{}", STANDARD.encode(bytes));
            css = css.replace(&format!("url('./fonts/{weight_file}')"), &format!("url('{uri}')"));
        }
        css.push_str(
            "\n.draft-warning{border:1.5px solid var(--coral);background:var(--coral-bg);color:var(--coral);font-weight:800;font-size:8.5pt;padding:2.6mm 3.5mm;border-radius:2mm;margin:0 0 4mm;break-inside:avoid;page-break-inside:avoid}\n\
             .note.warn-text{color:var(--coral);font-weight:600}\n\
             .mechanic-sign-row{grid-template-columns:1fr}\n\
             @media screen{body{background:#eef3fb;padding:12mm 0}.doc{max-width:210mm;margin:0 auto;background:#fff;padding:17mm 14mm 19mm;box-shadow:0 6px 30px rgba(20,50,110,.12);min-height:297mm}}\n",
        );
        css
    })
}

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn plural(n: i64, one: &str, few: &str, many: &str) -> String {
    let n10 = n % 10;
    let n100 = n % 100;
    let word = if n10 == 1 && n100 != 11 {
        one
    } else if (2..=4).contains(&n10) && !(12..=14).contains(&n100) {
        few
    } else {
        many
    };
    format!("{n} {word}")
}

fn file_date_part() -> String {
    today_iso()
}

pub fn document_file_name(kind: &str, inventory_id: Option<i64>) -> String {
    let date = file_date_part();
    let base = match kind {
        "inventory_statement" => "Ведомость_инвентаризации",
        "discrepancy_act" => "Акт_расхождений",
        _ => "Ведомость_инструмента_у_механиков",
    };
    let _ = inventory_id;
    format!("{base}_{date}.pdf")
}

pub fn get_document_data(conn: &Connection, q: &DocumentQuery) -> Result<DocumentModel, AppError> {
    match q.kind.as_str() {
        "tool_statement" => build_tool_statement(conn, q),
        "inventory_statement" => build_inventory_statement(conn, q),
        "discrepancy_act" => build_discrepancy_act(conn, q),
        _ => Err(AppError::validation("Неизвестный вид документа. Выберите ведомость инструмента, ведомость инвентаризации или акт расхождений.")),
    }
}

fn build_tool_statement(conn: &Connection, q: &DocumentQuery) -> Result<DocumentModel, AppError> {
    let mech_filter = if q.all_mechanics { None } else { q.mechanic_id };
    if !q.all_mechanics && mech_filter.is_none() {
        return Err(AppError::validation("Выберите механика или переключите параметр на «Все механики»."));
    }
    let balances = get_balances(conn, None, mech_filter, None, q.include_zero, false, None)?;
    let rows: Vec<_> = balances
        .rows
        .into_iter()
        .filter(|r| !q.only_special || r.is_special)
        .collect();

    let mechanic_filter_name = mech_filter.and_then(|id| rows.iter().find(|r| r.mechanic_id == id).map(|r| r.mechanic_full_name.clone()));
    let mut groups: Vec<DocumentGroup> = Vec::new();
    let mut current_mid: Option<i64> = None;
    for r in &rows {
        if current_mid != Some(r.mechanic_id) {
            groups.push(DocumentGroup {
                title: r.mechanic_full_name.clone(),
                meta: String::new(),
                rows: Vec::new(),
            });
            current_mid = Some(r.mechanic_id);
        }
        let g = groups.last_mut().unwrap();
        g.rows.push(DocumentRow {
            mechanic_name: r.mechanic_full_name.clone(),
            tool_name: r.tool_name.clone(),
            unit: r.unit.clone(),
            is_special: r.is_special,
            quantity: Some(r.quantity),
            accounting: Some(r.quantity),
            actual: None,
            discrepancy: None,
        });
    }
    for g in groups.iter_mut() {
        g.meta = plural(g.rows.len() as i64, "позиция", "позиции", "позиций");
    }

    let mut unit_map: BTreeMap<String, i64> = BTreeMap::new();
    for g in &groups {
        for r in &g.rows {
            *unit_map.entry(r.unit.clone()).or_insert(0) += r.quantity.unwrap_or(0);
        }
    }
    let unit_totals_text = if unit_map.is_empty() {
        "0".to_string()
    } else {
        unit_map
            .iter()
            .map(|(u, q)| format!("{} {}", format_num(*q), u))
            .collect::<Vec<_>>()
            .join(" · ")
    };
    let positions_count = rows.len() as i64;
    let today = today_iso();
    let notes = vec![
        "Отрицательное учётное количество допускается и выделяется. Ведомость отражает учётные данные и не подтверждает фактический пересчёт на дату документа.".to_string(),
    ];

    Ok(DocumentModel {
        kind: q.kind.clone(),
        title: "Ведомость инструмента у механиков".to_string(),
        form_code: "Печатная форма · 01".to_string(),
        subtitle: "Текущее учётное количество инструмента, числящегося за механиками.".to_string(),
        generated_date: format_date_ru(&today),
        data_date: format_date_ru(&today),
        status: None,
        status_label: None,
        preliminary_warning: None,
        mechanic_filter_name,
        groups,
        flat_rows: Vec::new(),
        summary_cards: Vec::new(),
        unit_totals_text,
        shortage_text: String::new(),
        surplus_text: String::new(),
        positions_count,
        unfilled_count: 0,
        include_zero: q.include_zero,
        has_discrepancies: false,
        notes,
        mechanic_signature: false,
        file_name: document_file_name(&q.kind, q.inventory_id),
    })
}

fn build_inventory_statement(conn: &Connection, q: &DocumentQuery) -> Result<DocumentModel, AppError> {
    let inv_id = q.inventory_id.ok_or_else(|| AppError::validation("Выберите инвентаризацию для формирования ведомости."))?;
    let detail = get_inventory(conn, inv_id)?;
    let inv = &detail.inventory;
    let is_draft = inv.status == "draft";
    let s = &detail.summary;
    let mut mechanic_filter_name = None;
    if !q.all_mechanics {
        if let Some(mid) = q.mechanic_id {
            mechanic_filter_name = detail.lines.iter().find(|l| l.mechanic_id == mid).map(|l| l.mechanic_full_name.clone());
        }
    }

    let mut groups: Vec<DocumentGroup> = Vec::new();
    let mut current_name: Option<String> = None;
    for l in &detail.lines {
        if !q.all_mechanics {
            if let Some(want) = q.mechanic_id {
                if l.mechanic_id != want {
                    continue;
                }
            }
        }
        if current_name.as_deref() != Some(l.mechanic_full_name.as_str()) {
            groups.push(DocumentGroup {
                title: l.mechanic_full_name.clone(),
                meta: String::new(),
                rows: Vec::new(),
            });
            current_name = Some(l.mechanic_full_name.clone());
        }
        groups.last_mut().unwrap().rows.push(DocumentRow {
            mechanic_name: l.mechanic_full_name.clone(),
            tool_name: l.tool_name.clone(),
            unit: l.unit.clone(),
            is_special: l.is_special,
            quantity: None,
            accounting: Some(l.accounting_quantity),
            actual: l.actual_quantity,
            discrepancy: l.discrepancy,
        });
    }
    for g in groups.iter_mut() {
        g.meta = format!("Сверено позиций: {}", g.rows.len());
    }

    let today = today_iso();
    let closed_label = inv.closed_at.as_ref().map(|c| crate::domain::format_datetime_ru(c)).unwrap_or_else(|| "Не закрыта".to_string());
    let mut notes = vec![if is_draft {
        format!("Инвентаризация ещё не закрыта. Прочерк «—» означает, что фактическое количество не введено (это не ноль). Заполнено {} из {} строк.", s.filled, s.total)
    } else {
        "Расхождение рассчитывается как «фактическое − учётное» количество. Закрытая ведомость сохраняет зафиксированный снимок и не изменяется последующими операциями. Списание по результатам не выполняется автоматически.".to_string()
    }];
    if s.remaining > 0 && !is_draft {
        notes.push(format!("Внимание: незаполненных строк {}", s.remaining));
    }

    Ok(DocumentModel {
        kind: q.kind.clone(),
        title: "Ведомость инвентаризации".to_string(),
        form_code: "Печатная форма · 02".to_string(),
        subtitle: "Сопоставление учётного и фактического количества инструмента.".to_string(),
        generated_date: format_date_ru(&today),
        data_date: format_date_ru(&inv.inventory_date),
        status: Some(inv.status.clone()),
        status_label: Some(if is_draft { "Черновик, не закрыта" } else { "Инвентаризация закрыта" }.to_string()),
        preliminary_warning: None,
        mechanic_filter_name,
        groups,
        flat_rows: Vec::new(),
        summary_cards: vec![
            SummaryCard { label: if is_draft { "Заполнено позиций" } else { "Проверено позиций" }.into(), value: if is_draft { format!("{} / {}", s.filled, s.total) } else { s.total.to_string() }, tone: "normal".into() },
            SummaryCard { label: "Совпадает с учётом".into(), value: (s.filled - s.discrepancy_count).to_string(), tone: "normal".into() },
            SummaryCard { label: "Строк с расхождением".into(), value: s.discrepancy_count.to_string(), tone: if s.discrepancy_count > 0 { "coral".into() } else { "normal".into() } },
            SummaryCard { label: "Дата закрытия".into(), value: if is_draft { closed_label } else { format_date_ru(inv.closed_at.as_deref().unwrap_or(&inv.inventory_date)) }, tone: "normal".into() },
        ],
        unit_totals_text: String::new(),
        shortage_text: String::new(),
        surplus_text: String::new(),
        positions_count: detail.lines.len() as i64,
        unfilled_count: s.remaining,
        include_zero: q.include_zero,
        has_discrepancies: s.discrepancy_count > 0,
        notes,
        mechanic_signature: false,
        file_name: document_file_name(&q.kind, q.inventory_id),
    })
}

fn build_discrepancy_act(conn: &Connection, q: &DocumentQuery) -> Result<DocumentModel, AppError> {
    let inv_id = q.inventory_id.ok_or_else(|| AppError::validation("Выберите инвентаризацию для формирования акта расхождений."))?;
    let detail = get_inventory(conn, inv_id)?;
    let inv = &detail.inventory;
    let is_draft = inv.status == "draft";
    let mechanic_filter = if q.all_mechanics { None } else { q.mechanic_id };
    if !q.all_mechanics && mechanic_filter.is_none() {
        return Err(AppError::validation("Выберите механика для акта или переключите на общий акт."));
    }

    let mut flat_rows: Vec<DocumentRow> = Vec::new();
    let mut shortage_map: BTreeMap<String, i64> = BTreeMap::new();
    let mut surplus_map: BTreeMap<String, i64> = BTreeMap::new();
    let mut shortage_lines = 0i64;
    let mut surplus_lines = 0i64;

    for l in &detail.lines {
        if let Some(mid) = mechanic_filter {
            if l.mechanic_id != mid {
                continue;
            }
        }
        if let Some(d) = l.discrepancy {
            if d != 0 {
                flat_rows.push(DocumentRow {
                    mechanic_name: l.mechanic_full_name.clone(),
                    tool_name: l.tool_name.clone(),
                    unit: l.unit.clone(),
                    is_special: l.is_special,
                    quantity: None,
                    accounting: Some(l.accounting_quantity),
                    actual: l.actual_quantity,
                    discrepancy: Some(d),
                });
            }
        }
    }
    for r in &flat_rows {
        let d = r.discrepancy.unwrap_or(0);
        if d < 0 {
            shortage_lines += 1;
            *shortage_map.entry(r.unit.clone()).or_insert(0) += d;
        } else {
            surplus_lines += 1;
            *surplus_map.entry(r.unit.clone()).or_insert(0) += d;
        }
    }

    let unfilled_count = if is_draft {
        detail.lines.iter().filter(|l| l.actual_quantity.is_none() && mechanic_filter.map(|mid| l.mechanic_id == mid).unwrap_or(true)).count() as i64
    } else { 0 };

    let shortage_text = if shortage_map.is_empty() {
        "0".to_string()
    } else {
        shortage_map.iter().map(|(u, q)| format!("{} {}", format_num(*q), u)).collect::<Vec<_>>().join(" · ")
    };
    let surplus_text = if surplus_map.is_empty() {
        "0".to_string()
    } else {
        surplus_map.iter().map(|(u, q)| format!("{} {}", format_signed(*q), u)).collect::<Vec<_>>().join(" · ")
    };

    let today = today_iso();
    let date_short = format!("{}.{}", &inv.inventory_date[8..10], &inv.inventory_date[5..7]);
    let mut notes = vec![
        "Акт фиксирует результат инвентаризации и сам по себе не создаёт операций списания, потери или выдачи, не изменяет учётные остатки и не формирует задолженность механика.".to_string(),
    ];
    if is_draft && unfilled_count > 0 {
        notes.push(format!("Внимание: {} ещё не заполнены и не попали в акт. Расхождения указаны только по заполненным строкам.", plural(unfilled_count, "строка", "строки", "строк")));
    }

    let has_discrepancies = !flat_rows.is_empty();
    Ok(DocumentModel {
        kind: q.kind.clone(),
        title: "Акт расхождений".to_string(),
        form_code: "Печатная форма · 03".to_string(),
        subtitle: "Результаты инвентаризации: только позиции с отклонением от учётного количества.".to_string(),
        generated_date: format_date_ru(&today),
        data_date: format_date_ru(&inv.inventory_date),
        status: Some(inv.status.clone()),
        status_label: Some(if is_draft { "Черновик, не закрыта" } else { "Инвентаризация закрыта" }.to_string()),
        preliminary_warning: if is_draft { Some("Предварительные данные, инвентаризация не закрыта".to_string()) } else { None },
        mechanic_filter_name: if mechanic_filter.is_some() {
            detail.lines.iter().find(|l| Some(l.mechanic_id) == mechanic_filter).map(|l| l.mechanic_full_name.clone())
        } else { None },
        groups: Vec::new(),
        flat_rows,
        summary_cards: vec![
            SummaryCard { label: "Позиций в акте".into(), value: (shortage_lines + surplus_lines).to_string(), tone: "normal".into() },
            SummaryCard { label: "Строк недостачи".into(), value: shortage_lines.to_string(), tone: if shortage_lines > 0 { "coral".into() } else { "normal".into() } },
            SummaryCard { label: "Строк излишка".into(), value: surplus_lines.to_string(), tone: if surplus_lines > 0 { "blue".into() } else { "normal".into() } },
            SummaryCard { label: "Основание".into(), value: format!("Ведомость от {date_short}"), tone: "normal".into() },
        ],
        unit_totals_text: String::new(),
        shortage_text,
        surplus_text,
        positions_count: shortage_lines + surplus_lines,
        unfilled_count,
        include_zero: q.include_zero,
        has_discrepancies,
        notes,
        mechanic_signature: mechanic_filter.is_some(),
        file_name: document_file_name(&q.kind, q.inventory_id),
    })
}

fn special_tag(is_special: bool) -> &'static str {
    if is_special { " <span class=\"tag-special\">Спец.</span>" } else { "" }
}

fn num_cell_class(v: Option<i64>) -> &'static str {
    match v {
        Some(v) if v < 0 => "num neg",
        _ => "num",
    }
}

fn render_card(card: &SummaryCard, index: usize) -> String {
    let color = match card.tone.as_str() {
        "coral" => "color:var(--coral)",
        "blue" => "color:var(--blue)",
        _ => "",
    };
    let font = if card.value.chars().count() > 12 || (index == 3 && card.value.len() > 6) {
        "font-size:11pt"
    } else {
        ""
    };
    format!(
        "<div><span>{}</span><strong style=\"{}\">{}</strong></div>",
        esc(&card.label),
        if !color.is_empty() && !font.is_empty() { format!("{color};{font}") } else if !color.is_empty() { color.into() } else { font.into() },
        esc(&card.value)
    )
}

const PREVIEW_CSP: &str = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'";

pub fn render_document_html(model: &DocumentModel) -> String {
    render_document_html_with_mode(model, false)
}

pub fn render_document_preview_html(model: &DocumentModel) -> String {
    render_document_html_with_mode(model, true)
}

fn render_document_html_with_mode(model: &DocumentModel, preview: bool) -> String {
    let mut body = String::new();
    body.push_str(&format!(
        "<main class=\"doc\"><div class=\"topline\"><div class=\"brand\"><span class=\"brand-mark\"></span>ProfInst</div><div class=\"form-code\">{}</div></div>",
        esc(&model.form_code)
    ));
    body.push_str(&format!(
        "<div class=\"title-block\"><h1>{}</h1><p class=\"subtitle\">{}</p></div>",
        esc(&model.title),
        esc(&model.subtitle)
    ));

    let meta_left = if model.kind == "tool_statement" {
        format!("Дата формирования: <b>{}</b> · Данные на <b>{}</b>", esc(&model.generated_date), esc(&model.data_date))
    } else {
        format!("Дата формирования: <b>{}</b> · Дата инвентаризации <b>{}</b>", esc(&model.generated_date), esc(&model.data_date))
    };
    body.push_str(&format!("<div class=\"meta-row\"><div>{meta_left}</div>"));
    if let Some(label) = &model.status_label {
        let cls = if model.status.as_deref() == Some("draft") { "status draft" } else { "status closed" };
        body.push_str(&format!("<div class=\"{cls}\">{}</div>", esc(label)));
    } else {
        body.push_str("<div></div>");
    }
    body.push_str("</div>");

    if let Some(w) = &model.preliminary_warning {
        body.push_str(&format!("<div class=\"draft-warning\">{}</div>", esc(w)));
    }
    if let Some(m) = &model.mechanic_filter_name {
        if model.kind != "discrepancy_act" {
            body.push_str(&format!("<div class=\"note\" style=\"margin:0 0 4mm;font-weight:700;color:var(--ink)\">Механик: {}</div>", esc(m)));
        }
    }

    if !model.summary_cards.is_empty() {
        body.push_str("<div class=\"summary\">");
        for (i, c) in model.summary_cards.iter().enumerate() {
            body.push_str(&render_card(c, i));
        }
        body.push_str("</div>");
    }

    match model.kind.as_str() {
        "tool_statement" => {
            if model.groups.iter().all(|g| g.rows.is_empty()) {
                body.push_str("<div class=\"empty-act\">Нет позиций, соответствующих выбранным параметрам</div>");
            } else {
                body.push_str("<table><thead><tr><th style=\"width:65%\">Наименование инструмента</th><th class=\"center\" style=\"width:13%\">Ед. изм.</th><th class=\"num\" style=\"width:22%\">Учётное количество</th></tr></thead>");
                for g in &model.groups {
                    if g.rows.is_empty() {
                        continue;
                    }
                    body.push_str(&format!("<tbody><tr class=\"group-row\"><td colspan=\"3\">{}<span class=\"group-meta\">{}</span></td></tr>", esc(&g.title), esc(&g.meta)));
                    for r in &g.rows {
                        let q = r.quantity.unwrap_or(0);
                        body.push_str(&format!(
                            "<tr><td>{}{}</td><td class=\"center\">{}</td><td class=\"{}\">{}</td></tr>",
                            esc(&r.tool_name),
                            special_tag(r.is_special),
                            esc(&r.unit),
                            num_cell_class(Some(q)),
                            format_num(q)
                        ));
                    }
                    body.push_str("</tbody>");
                }
                body.push_str("</table>");
            }
            body.push_str(&format!(
                "<div class=\"end-block\"><div class=\"totals\"><span>Итог по единицам измерения: <b>{}</b></span><span>{} · {}</span></div>",
                esc(&model.unit_totals_text),
                if model.include_zero { "Включая нулевые остатки" } else { "Показаны ненулевые позиции" },
                plural(model.positions_count, "позиция", "позиции", "позиций")
            ));
        }
        "inventory_statement" => {
            if model.groups.is_empty() {
                body.push_str("<div class=\"empty-act\">В инвентаризации пока нет строк</div>");
            } else {
                body.push_str("<table><thead><tr><th style=\"width:51%\">Наименование инструмента</th><th class=\"center\" style=\"width:10%\">Ед.</th><th class=\"num\" style=\"width:12%\">Учёт</th><th class=\"num\" style=\"width:13%\">Факт</th><th class=\"num\" style=\"width:14%\">±</th></tr></thead>");
                for g in &model.groups {
                    body.push_str(&format!("<tbody><tr class=\"group-row\"><td colspan=\"5\">{}<span class=\"group-meta\">{}</span></td></tr>", esc(&g.title), esc(&g.meta)));
                    for r in &g.rows {
                        let fact_html = r.actual.map(|v| format_num(v)).unwrap_or_else(|| "—".to_string());
                        let disc_html = r.discrepancy.map(format_signed).unwrap_or_else(|| "—".to_string());
                        let disc_cls = match r.discrepancy {
                            Some(d) if d < 0 => "num neg",
                            Some(d) if d > 0 => "num diff-plus",
                            _ => "num",
                        };
                        body.push_str(&format!(
                            "<tr><td>{}{}</td><td class=\"center\">{}</td><td class=\"{}\">{}</td><td class=\"{}\">{}</td><td class=\"{}\">{}</td></tr>",
                            esc(&r.tool_name),
                            special_tag(r.is_special),
                            esc(&r.unit),
                            num_cell_class(r.accounting),
                            format_num(r.accounting.unwrap_or(0)),
                            num_cell_class(r.actual),
                            fact_html,
                            disc_cls,
                            disc_html
                        ));
                    }
                    body.push_str("</tbody>");
                }
                body.push_str("</table>");
            }
            body.push_str("<div class=\"end-block\">");
            for (i, note) in model.notes.iter().enumerate() {
                let cls = if note.starts_with("Внимание") { "note warn-text" } else if i == 0 { "note" } else { "note" };
                body.push_str(&format!("<p class=\"{cls}\">{}</p>", esc(note)));
            }
        }
        _ => {
            if !model.has_discrepancies {
                body.push_str("<div class=\"empty-act\">Расхождений между учётным и фактическим количеством не выявлено</div>");
            } else {
                body.push_str("<table><thead><tr><th style=\"width:38%\">Механик / наименование</th><th style=\"width:25%\">Инструмент</th><th class=\"center\" style=\"width:7%\">Ед.</th><th class=\"num\" style=\"width:9%\">Учёт</th><th class=\"num\" style=\"width:10%\">Факт</th><th class=\"num\" style=\"width:11%\">Расх.</th></tr></thead><tbody>");
                for r in &model.flat_rows {
                    body.push_str(&format!(
                        "<tr><td><b>{}</b></td><td>{}{}</td><td class=\"center\">{}</td><td class=\"{}\">{}</td><td class=\"{}\">{}</td><td class=\"{}\">{}</td></tr>",
                        esc(&r.mechanic_name),
                        esc(&r.tool_name),
                        special_tag(r.is_special),
                        esc(&r.unit),
                        num_cell_class(r.accounting),
                        format_num(r.accounting.unwrap_or(0)),
                        num_cell_class(r.actual),
                        r.actual.map(format_num).unwrap_or_else(|| "—".into()),
                        match r.discrepancy.unwrap_or(0) { d if d < 0 => "num neg", _ => "num diff-plus" },
                        format_signed(r.discrepancy.unwrap_or(0))
                    ));
                }
                body.push_str("</tbody></table>");
            }
            body.push_str("<div class=\"end-block\">");
            if model.has_discrepancies {
                body.push_str(&format!(
                    "<div class=\"totals\"><div>Недостачи:<br><b>{}</b></div><div style=\"text-align:right\">Излишки:<br><b>{}</b></div></div>",
                    esc(&model.shortage_text),
                    esc(&model.surplus_text)
                ));
            }
        }
    }

    for note in &model.notes {
        if model.kind != "inventory_statement" {
            let cls = if note.starts_with("Внимание") { "note warn-text" } else { "note" };
            body.push_str(&format!("<p class=\"{cls}\">{}</p>", esc(note)));
        }
    }
    body.push_str("</div><div class=\"signatures\"><div class=\"sign-title\">Подписи ответственных лиц</div><div class=\"sign-row\"><div class=\"sign-item\"><span>Составил</span><span class=\"line\"></span><span class=\"line short\"></span></div><div class=\"sign-item\"><span>Проверил</span><span class=\"line\"></span><span class=\"line short\"></span></div></div>");
    if model.mechanic_signature {
        body.push_str("<div class=\"sign-row mechanic-sign-row\"><div class=\"sign-item\"><span>Механик</span><span class=\"line\"></span><span class=\"line short\"></span></div></div>");
    }
    body.push_str("<div class=\"sign-foot\"><span>Фамилия, инициалы и личная подпись</span><span>Дата подписания: «___» __________ 202__ г.</span></div></div></main>");

    let css_title = model.title.replace('\\', "\\\\").replace('"', "\\\"");
    let running_header = if preview {
        String::new()
    } else {
        format!("@page{{@top-right{{content:\"{}\";font:600 7.2pt Manrope;color:#778398}}}}@page:first{{@top-right{{content:none}}}}", css_title)
    };
    let csp_meta = if preview {
        format!("<meta http-equiv=\"Content-Security-Policy\" content=\"{PREVIEW_CSP}\">")
    } else {
        String::new()
    };
    format!(
        "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\">{}<title>{}</title><style>{}{}</style></head><body class=\"{}\">{}</body></html>",
        csp_meta,
        esc(&model.title),
        embedded_css(),
        running_header,
        if model.kind == "discrepancy_act" { "act" } else { "" },
        body
    )
}

pub fn _generated_at_marker() -> String {
    now_iso()
}
