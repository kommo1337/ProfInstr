use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use profinst_lib::db::open_in_memory;
use profinst_lib::documents::{get_document_data, render_document_html};
use profinst_lib::domain::inventory::{
    add_inventory_line, close_inventory, create_inventory, get_inventory, update_inventory_actual,
};
use profinst_lib::domain::mechanics::create_mechanic;
use profinst_lib::domain::operations::create_operation;
use profinst_lib::domain::tools::create_tool;
use profinst_lib::models::DocumentQuery;
use profinst_lib::pdf::render_html_to_pdf;
use tauri::Manager;

fn page_count_from_bytes(bytes: &[u8]) -> usize {
    let s = String::from_utf8_lossy(bytes);
    let mut count = 0;
    let needle = "/Type /Page";
    let mut pos = 0;
    while let Some(idx) = s[pos..].find(needle) {
        let abs = pos + idx;
        let next = s[abs + needle.len()..].chars().next().unwrap_or(' ');
        if next != 's' {
            count += 1;
        }
        pos = abs + needle.len();
    }
    count
}

fn build_sample_db() -> rusqlite::Connection {
    let mut conn = open_in_memory().unwrap();
    let names = ["Иван Петров", "Алексей Смирнов", "Денис Волков", "Максим Орлов", "Пётр Соколов"];
    let mechs: Vec<_> = names.iter().map(|n| create_mechanic(&mut conn, n).unwrap()).collect();
    let units = ["шт.", "набор", "компл."];
    let mut tools = Vec::new();
    for i in 0..32 {
        let name = if i % 7 == 0 {
            format!("Специальный съёмник ступичных подшипников универсальный усиленный вариант {i:02}")
        } else {
            format!("Инструмент слесарный измерительный профессиональный тип {i:02} серия ProfInst")
        };
        let t = create_tool(&mut conn, &name, units[i % 3], i % 4 == 0).unwrap();
        let tid = t.id;
        tools.push(t);
        for m in mechs.iter() {
            if (i + m.id as usize) % 5 != 0 {
                create_operation(&mut conn, "issue", tid, m.id, ((i + m.id as usize) % 9) as i64 + 1, "2026-12-10", None).unwrap();
            }
        }
    }
    create_operation(&mut conn, "return", tools[2].id, mechs[1].id, 4, "2026-12-15", None).unwrap();

    let inv = create_inventory(&mut conn, "2026-12-23", false).unwrap();
    let d = get_inventory(&conn, inv.id).unwrap();
    for (idx, l) in d.lines.iter().enumerate() {
        if idx % 11 == 3 {
            continue;
        }
        let fact = if idx % 5 == 0 {
            (l.accounting_quantity + 2).max(0)
        } else if idx % 7 == 0 {
            (l.accounting_quantity - 2).max(0)
        } else {
            l.accounting_quantity.max(0)
        };
        update_inventory_actual(&mut conn, l.id, Some(fact)).unwrap();
    }
    if let Ok(line) = add_inventory_line(&mut conn, inv.id, mechs[0].id, tools[1].id) {
        if line.accounting_quantity == 0 {
            update_inventory_actual(&mut conn, line.id, Some(3)).unwrap();
        }
    }

    // Нулевая инвентаризация на дату до начала выдач — для акта без расхождений с пустым снимком не подходит,
    // поэтому закрываем раннюю инвентаризацию с факт=учёт (на 01.12.2026 учёт равен 0, строк 0 -> добавим 1 строку вручную с 0=0).
    let inv_clean = create_inventory(&mut conn, "2026-12-01", true).unwrap();
    add_inventory_line(&mut conn, inv_clean.id, mechs[0].id, tools[0].id).unwrap();
    let dc = get_inventory(&conn, inv_clean.id).unwrap();
    for l in &dc.lines {
        update_inventory_actual(&mut conn, l.id, Some(0)).unwrap();
    }
    close_inventory(&mut conn, inv_clean.id).unwrap();
    conn
}

fn run_pdf(app: &tauri::AppHandle, tmp_dir: &PathBuf, out_dir: &PathBuf, label: &str, html: &str, note: &str) {
    let t0 = Instant::now();
    eprintln!("step: start PDF {label} ({note})");
    let bytes = render_html_to_pdf(app, html, tmp_dir).expect("PDF должен формироваться");
    let elapsed = t0.elapsed();
    assert_eq!(&bytes[..5], b"%PDF-");
    fs::write(out_dir.join(format!("{label}.pdf")), &bytes).unwrap();
    fs::write(out_dir.join(format!("{label}.html")), html).unwrap();
    let pages = page_count_from_bytes(&bytes);
    let embedded_font = String::from_utf8_lossy(&bytes).contains("/FontFile");
    println!(
        "SPIKE {label} ({note}): pages={pages}, bytes={}, fontEmbedded={embedded_font}, timeMs={}",
        bytes.len(),
        elapsed.as_millis()
    );
    assert!(pages >= 1);
    assert!(elapsed.as_millis() < 10000, "Обычный PDF должен формироваться быстрее целевого предела");
}

fn run_all_inner(handle: &tauri::AppHandle, out_dir: &PathBuf, tmp_dir: &PathBuf) {
    let conn = build_sample_db();
    let inv_draft_id: i64 = conn.query_row("SELECT id FROM inventories WHERE status='draft' ORDER BY id LIMIT 1", [], |r| r.get(0)).unwrap();
    let clean_inv_id: i64 = conn.query_row("SELECT id FROM inventories WHERE status='closed' ORDER BY id LIMIT 1", [], |r| r.get(0)).unwrap();

    let one_mech: i64 = conn.query_row("SELECT id FROM mechanics ORDER BY id LIMIT 1", [], |r| r.get(0)).unwrap();
    let q_small = DocumentQuery { kind: "tool_statement".into(), inventory_id: None, mechanic_id: Some(one_mech), include_zero: false, only_special: true, all_mechanics: false };
    let m_small = get_document_data(&conn, &q_small).unwrap();
    run_pdf(handle, tmp_dir, out_dir, "01_small", &render_document_html(&m_small), "compact");

    let q_40 = DocumentQuery { kind: "tool_statement".into(), inventory_id: None, mechanic_id: None, include_zero: false, only_special: false, all_mechanics: true };
    let m_40 = get_document_data(&conn, &q_40).unwrap();
    run_pdf(handle, tmp_dir, out_dir, "01_month", &render_document_html(&m_40), "month");

    let q_long = DocumentQuery { kind: "tool_statement".into(), inventory_id: None, mechanic_id: None, include_zero: true, only_special: false, all_mechanics: true };
    let m_long = get_document_data(&conn, &q_long).unwrap();
    run_pdf(handle, tmp_dir, out_dir, "01_long", &render_document_html(&m_long), "120+ rows");

    let q_inv = DocumentQuery { kind: "inventory_statement".into(), inventory_id: Some(inv_draft_id), mechanic_id: None, include_zero: false, only_special: false, all_mechanics: true };
    let m_inv = get_document_data(&conn, &q_inv).unwrap();
    run_pdf(handle, tmp_dir, out_dir, "02_draft", &render_document_html(&m_inv), "draft");

    let q_act = DocumentQuery { kind: "discrepancy_act".into(), inventory_id: Some(inv_draft_id), mechanic_id: None, include_zero: false, only_special: false, all_mechanics: true };
    let m_act = get_document_data(&conn, &q_act).unwrap();
    run_pdf(handle, tmp_dir, out_dir, "03_act_draft", &render_document_html(&m_act), "draft act");

    let q_empty = DocumentQuery { kind: "discrepancy_act".into(), inventory_id: Some(clean_inv_id), mechanic_id: None, include_zero: false, only_special: false, all_mechanics: true };
    let m_empty = get_document_data(&conn, &q_empty).unwrap();
    assert!(render_document_html(&m_empty).contains("Расхождений между учётным и фактическим количеством не выявлено"));
    run_pdf(handle, tmp_dir, out_dir, "03_empty_act", &render_document_html(&m_empty), "empty-act");
}

fn main() {
    let out_dir = std::env::var_os("PROFINST_SPIKE_OUT").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("samples-test/pdf-spike"));
    let _ = fs::create_dir_all(&out_dir);
    let tmp_dir = out_dir.join("tmp");
    let _ = fs::create_dir_all(&tmp_dir);

    tauri::Builder::default()
        .manage(profinst_lib::pdf::PdfRenderState::default())
        .setup(move |app| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.hide();
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run_all_inner(&handle, &out_dir, &tmp_dir);
                }));
                match result {
                    Ok(()) => {
                        println!("PDF_SPIKE_DONE");
                        let _ = std::io::Write::flush(&mut std::io::stdout());
                        handle.exit(0);
                        std::process::exit(0);
                    }
                    Err(_) => {
                        eprintln!("PDF_SPIKE_FAILED");
                        let _ = std::io::Write::flush(&mut std::io::stderr());
                        handle.exit(2);
                        std::process::exit(2);
                    }
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Ошибка запуска spike PDF");
}
