use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::EnvFilter;

pub struct LogGuard {
    _guard: WorkerGuard,
}

pub fn init_logging(log_dir: &Path) -> LogGuard {
    let _ = fs::create_dir_all(log_dir);
    rotate_old_logs(log_dir);

    let stamp = chrono::Local::now().format("%Y-%m-%d").to_string();
    let file_name = format!("profinst.log.{stamp}");
    let file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_dir.join(&file_name))
        .expect("Не удалось открыть файл технического журнала");
    let (non_blocking, guard) = tracing_appender::non_blocking(file);

    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(non_blocking)
        .with_ansi(false)
        .with_target(true)
        .try_init();

    std::panic::set_hook(Box::new(|info| {
        tracing::error!(panic = %info, "Необработанная паника приложения");
        #[cfg(windows)]
        {
            #[link(name = "user32")]
            extern "system" {
                fn MessageBoxW(hwnd: *mut std::ffi::c_void, text: *const u16, caption: *const u16, utype: u32) -> i32;
            }
            static SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if !SHOWN.swap(true, std::sync::atomic::Ordering::SeqCst) {
                let text: Vec<u16> = "Произошла внутренняя ошибка, подробности записаны в журнал\0".encode_utf16().collect();
                let caption: Vec<u16> = "ProfInst\0".encode_utf16().collect();
                unsafe {
                    MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), 0x10 | 0x40000);
                }
            }
        }
    }));

    tracing::info!(version = env!("CARGO_PKG_VERSION"), "ProfInst запущен");
    LogGuard { _guard: guard }
}

fn rotate_old_logs(log_dir: &Path) {
    let now = SystemTime::now();
    let max_age = Duration::from_secs(14 * 24 * 3600);
    let mut files: Vec<(SystemTime, u64, std::path::PathBuf)> = Vec::new();
    if let Ok(entries) = fs::read_dir(log_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !name.starts_with("profinst.log") {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                let modified = meta.modified().unwrap_or(now);
                let age = now.duration_since(modified).unwrap_or_default();
                if age > max_age {
                    let _ = fs::remove_file(&path);
                    continue;
                }
                files.push((modified, meta.len(), path));
            }
        }
    }
    files.sort_by_key(|(t, _, _)| *t);
    let mut total: u64 = files.iter().map(|(_, s, _)| *s).sum();
    let max_total: u64 = 50 * 1024 * 1024;
    for (_, size, path) in files {
        if total <= max_total {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}
