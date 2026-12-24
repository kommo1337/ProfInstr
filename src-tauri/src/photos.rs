use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use rusqlite::Connection;
use uuid::Uuid;

use crate::error::AppError;
use crate::models::ToolPhoto;

pub fn list_tool_photos(conn: &Connection, tool_id: i64) -> Result<Vec<ToolPhoto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, tool_id, file_path, sort_order, is_primary FROM tool_photos WHERE tool_id = ?1 ORDER BY sort_order ASC, id ASC",
    )?;
    let rows = stmt.query_map([tool_id], |row| {
        Ok(ToolPhoto {
            id: row.get(0)?,
            tool_id: row.get(1)?,
            file_path: row.get(2)?,
            sort_order: row.get(3)?,
            is_primary: row.get::<_, i64>(4)? != 0,
        })
    })?;
    let list = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(list)
}

fn photo_extension(path: &Path) -> Result<String, AppError> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "webp" => Ok(if ext == "jpeg" { "jpg".into() } else { ext }),
        _ => Err(AppError::PhotoFormat),
    }
}

pub fn validate_image_file(path: &Path) -> Result<String, AppError> {
    let ext = photo_extension(path)?;
    let mut file = fs::File::open(path).map_err(|_| {
        AppError::validation(format!("Файл фотографии «{}» не найден или недоступен для чтения.", path.display()))
    })?;
    let mut header = [0u8; 16];
    let n = file.read(&mut header).map_err(|_| AppError::PhotoFormat)?;
    let bytes = &header[..n];
    let ok = match ext.as_str() {
        "jpg" => bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF,
        "png" => bytes.len() >= 8 && bytes[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    };
    if !ok {
        return Err(AppError::validation(format!(
            "Файл «{}» повреждён или его содержимое не соответствует формату {}.",
            path.file_name().and_then(|s| s.to_str()).unwrap_or("фото"),
            ext.to_uppercase()
        )));
    }
    Ok(ext)
}

fn copy_atomic(src: &Path, dst: &Path) -> Result<(), AppError> {
    let tmp = dst.with_extension(format!("tmp-{}", Uuid::new_v4().simple()));
    fs::copy(src, &tmp)?;
    if let Err(e) = fs::rename(&tmp, dst) {
        let _ = fs::remove_file(&tmp);
        return Err(AppError::Io(e));
    }
    Ok(())
}

pub fn add_tool_photos(
    conn: &mut Connection,
    photos_dir: &Path,
    tool_id: i64,
    source_paths: Vec<PathBuf>,
) -> Result<Vec<ToolPhoto>, AppError> {
    if source_paths.is_empty() {
        return Err(AppError::validation("Не выбрано ни одного файла фотографии."));
    }
    let tool_exists: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM tools WHERE id = ?1)", [tool_id], |r| r.get(0))?;
    if !tool_exists {
        return Err(AppError::not_found("Инструмент"));
    }

    let mut validated: Vec<(PathBuf, String)> = Vec::new();
    for p in source_paths {
        let ext = validate_image_file(&p)?;
        validated.push((p, ext));
    }

    let tool_dir = photos_dir.join(tool_id.to_string());
    fs::create_dir_all(&tool_dir)?;

    let (mut next_order, mut has_primary): (i64, bool) = conn.query_row(
        "SELECT COALESCE(MAX(sort_order) + 1, 0), EXISTS(SELECT 1 FROM tool_photos WHERE tool_id = ?1 AND is_primary = 1) FROM tool_photos WHERE tool_id = ?1",
        [tool_id],
        |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
    )?;

    let mut copied_files: Vec<PathBuf> = Vec::new();
    let tx_result: Result<(), AppError> = (|| {
        let tx = conn.transaction()?;
        for (src, ext) in validated.iter() {
            let file_name = format!("{}.{}", Uuid::new_v4().simple(), ext);
            let dst = tool_dir.join(&file_name);
            copy_atomic(src, &dst)?;
            copied_files.push(dst);

            let rel = format!("{tool_id}/{file_name}");
            let is_primary = if !has_primary { 1 } else { 0 };
            has_primary = true;
            tx.execute(
                "INSERT INTO tool_photos(tool_id, file_path, sort_order, is_primary) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![tool_id, rel, next_order, is_primary],
            )?;
            next_order += 1;
        }
        tx.commit()?;
        Ok(())
    })();

    if let Err(e) = tx_result {
        for f in copied_files {
            let _ = fs::remove_file(f);
        }
        return Err(e);
    }

    list_tool_photos(conn, tool_id)
}

fn remove_file_safe(photos_dir: &Path, rel: &str) {
    let clean = rel.replace('\\', "/");
    if clean.contains("..") || clean.starts_with('/') {
        return;
    }
    let path = photos_dir.join(&clean);
    if path.is_file() {
        if let Err(e) = fs::remove_file(&path) {
            tracing::warn!(path = %path.display(), error = %e, "Не удалось удалить файл фотографии");
        }
    }
}

pub fn remove_tool_photo(conn: &mut Connection, photos_dir: &Path, photo_id: i64) -> Result<(), AppError> {
    let (tool_id, rel, was_primary): (i64, String, bool) = conn
        .query_row(
            "SELECT tool_id, file_path, is_primary FROM tool_photos WHERE id = ?1",
            [photo_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0)),
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Фотография"),
            other => AppError::Database(other),
        })?;

    let tx = conn.transaction()?;
    tx.execute("DELETE FROM tool_photos WHERE id = ?1", [photo_id])?;
    if was_primary {
        tx.execute(
            "UPDATE tool_photos SET is_primary = 1 WHERE id = (SELECT id FROM tool_photos WHERE tool_id = ?1 ORDER BY sort_order ASC, id ASC LIMIT 1)",
            [tool_id],
        )?;
    }
    tx.commit()?;
    remove_file_safe(photos_dir, &rel);
    Ok(())
}

pub fn set_primary_photo(conn: &mut Connection, photo_id: i64) -> Result<Vec<ToolPhoto>, AppError> {
    let tool_id: i64 = conn
        .query_row("SELECT tool_id FROM tool_photos WHERE id = ?1", [photo_id], |r| r.get(0))
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Фотография"),
            other => AppError::Database(other),
        })?;
    let tx = conn.transaction()?;
    tx.execute("UPDATE tool_photos SET is_primary = 0 WHERE tool_id = ?1", [tool_id])?;
    tx.execute("UPDATE tool_photos SET is_primary = 1 WHERE id = ?1", [photo_id])?;
    tx.commit()?;
    list_tool_photos(conn, tool_id)
}

pub fn reorder_tool_photos(
    conn: &mut Connection,
    tool_id: i64,
    photo_ids: Vec<i64>,
) -> Result<Vec<ToolPhoto>, AppError> {
    let existing = list_tool_photos(conn, tool_id)?;
    if existing.is_empty() && photo_ids.is_empty() {
        return Ok(existing);
    }
    let known: std::collections::HashSet<i64> = existing.iter().map(|p| p.id).collect();
    let mut new_order: Vec<i64> = Vec::new();
    for id in photo_ids {
        if known.contains(&id) && !new_order.contains(&id) {
            new_order.push(id);
        }
    }
    for p in &existing {
        if !new_order.contains(&p.id) {
            new_order.push(p.id);
        }
    }

    let tx = conn.transaction()?;
    for (idx, id) in new_order.iter().enumerate() {
        tx.execute(
            "UPDATE tool_photos SET sort_order = ?1 WHERE id = ?2 AND tool_id = ?3",
            rusqlite::params![idx as i64, id, tool_id],
        )?;
    }
    tx.commit()?;
    list_tool_photos(conn, tool_id)
}

pub fn get_photo_data_url(conn: &Connection, photos_dir: &Path, photo_id: i64) -> Result<Option<String>, AppError> {
    let rel: String = conn
        .query_row("SELECT file_path FROM tool_photos WHERE id = ?1", [photo_id], |r| r.get(0))
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::not_found("Фотография"),
            other => AppError::Database(other),
        })?;
    let clean = rel.replace('\\', "/");
    if clean.contains("..") || clean.starts_with('/') {
        return Err(AppError::Internal("Некорректный относительный путь фотографии".into()));
    }
    let path = photos_dir.join(&clean);
    if !path.is_file() {
        tracing::warn!(photo_id, path = %path.display(), "Файл фотографии отсутствует на диске");
        return Ok(None);
    }
    let bytes = fs::read(&path)?;
    let mime = match path.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase().as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "image/jpeg",
    };
    Ok(Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes))))
}

pub fn cleanup_orphan_photos(conn: &Connection, photos_dir: &Path) {
    let mut known: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    if let Ok(mut stmt) = conn.prepare("SELECT file_path FROM tool_photos") {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for r in rows.flatten() {
                known.insert(photos_dir.join(r.replace('\\', "/")));
            }
        }
    }
    let now = std::time::SystemTime::now();
    if let Ok(tool_dirs) = fs::read_dir(photos_dir) {
        for td in tool_dirs.flatten() {
            if !td.path().is_dir() {
                continue;
            }
            if let Ok(files) = fs::read_dir(td.path()) {
                for f in files.flatten() {
                    let p = f.path();
                    if known.contains(&p) {
                        continue;
                    }
                    let age_ok = f
                        .metadata()
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| now.duration_since(t).ok())
                        .map(|d| d.as_secs() > 24 * 3600)
                        .unwrap_or(false);
                    if age_ok {
                        let _ = fs::remove_file(p);
                    }
                }
            }
        }
    }
}
