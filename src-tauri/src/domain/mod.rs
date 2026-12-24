use chrono::{Datelike, Local, NaiveDate};

use crate::error::AppError;

pub mod inventory;
pub mod mechanics;
pub mod operations;
pub mod tools;

pub fn now_iso() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

pub fn today_iso() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

pub fn validate_date(value: &str) -> Result<(), AppError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation("Укажите дату: поле даты не может быть пустым."));
    }
    match NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        Ok(d) if d.format("%Y-%m-%d").to_string() == trimmed => Ok(()),
        _ => Err(AppError::validation(format!(
            "Некорректная дата «{trimmed}». Используйте формат ГГГГ-ММ-ДД (например, {}) и существующую календарную дату.",
            today_iso()
        ))),
    }
}

pub fn format_date_ru(value: &str) -> String {
    if value.len() >= 10 {
        format!("{}.{}.{}", &value[8..10], &value[5..7], &value[0..4])
    } else {
        value.to_string()
    }
}

pub fn format_datetime_ru(value: &str) -> String {
    if value.len() >= 16 {
        format!(
            "{} {}:{}",
            format_date_ru(value),
            &value[11..13],
            &value[14..16]
        )
    } else {
        format_date_ru(value)
    }
}

pub fn norm_text(value: &str) -> String {
    value.to_lowercase().replace('ё', "е")
}

pub fn format_num(n: i64) -> String {
    if n < 0 {
        format!("−{}", n.unsigned_abs())
    } else {
        n.to_string()
    }
}

pub fn format_signed(n: i64) -> String {
    if n > 0 {
        format!("+{n}")
    } else if n < 0 {
        format!("−{}", n.unsigned_abs())
    } else {
        "0".to_string()
    }
}

pub fn month_label_ru() -> String {
    let now = Local::now();
    let names = [
        "", "ЯНВАРЬ", "ФЕВРАЛЬ", "МАРТ", "АПРЕЛЬ", "МАЙ", "ИЮНЬ",
        "ИЮЛЬ", "АВГУСТ", "СЕНТЯБРЬ", "ОКТЯБРЬ", "НОЯБРЬ", "ДЕКАБРЬ",
    ];
    names[now.month() as usize].to_string()
}

pub fn month_prefix() -> String {
    Local::now().format("%Y-%m").to_string()
}

pub fn days_ago_iso(days: i64) -> String {
    (Local::now().date_naive() - chrono::Duration::days(days))
        .format("%Y-%m-%d")
        .to_string()
}

pub fn sort_unit_totals(map: std::collections::BTreeMap<String, i64>) -> Vec<crate::models::UnitTotal> {
    map.into_iter()
        .map(|(unit, quantity)| crate::models::UnitTotal { unit, quantity })
        .collect()
}
