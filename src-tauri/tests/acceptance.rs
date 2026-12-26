use std::fs;
use std::path::Path;

use profinst_lib::db::open_connection;
use profinst_lib::documents::{get_document_data, render_document_html, render_document_preview_html};
use profinst_lib::domain::inventory::{
    add_inventory_line, close_inventory, create_inventory, get_inventory, list_inventories,
    recalculate_inventory, remove_inventory_line, update_inventory_actual,
};
use profinst_lib::domain::mechanics::{
    create_mechanic, list_mechanics, set_mechanic_hidden, update_mechanic,
};
use profinst_lib::domain::operations::{
    cancel_operation, create_operation, get_balances, list_operations,
};
use profinst_lib::domain::tools::{
    create_tool, delete_tool, list_tools, update_tool,
};
use profinst_lib::models::{DocumentQuery, OperationFilter};
use profinst_lib::photos::{
    add_tool_photos, get_photo_data_url, remove_tool_photo, reorder_tool_photos, set_primary_photo,
};

fn mem() -> rusqlite::Connection {
    profinst_lib::db::open_in_memory().expect("открытие тестовой БД")
}

fn pair_id(conn: &mut rusqlite::Connection, name: &str, unit: &str) -> (i64, i64) {
    let m = create_mechanic(conn, name).unwrap();
    let t = create_tool(conn, name, unit, false).unwrap();
    (t.id, m.id)
}

fn doc_query(kind: &str, inventory_id: Option<i64>) -> DocumentQuery {
    DocumentQuery {
        kind: kind.to_string(),
        inventory_id,
        mechanic_id: None,
        include_zero: false,
        only_special: false,
        all_mechanics: true,
    }
}

#[test]
fn mechanics_crud_hide_rules_and_history() {
    let mut conn = mem();
    let err = create_mechanic(&mut conn, "   ").unwrap_err();
    assert_eq!(err.code_and_message().0, "VALIDATION_ERROR");

    let m = create_mechanic(&mut conn, "  Иван Петров  ").unwrap();
    assert_eq!(m.full_name, "Иван Петров");
    let t = create_tool(&mut conn, "Ключ динамометрический", "шт.", true).unwrap();
    let res = create_operation(&mut conn, "issue", t.id, m.id, 4, "2026-12-01", None).unwrap();
    assert_eq!(res.balance, 4);

    set_mechanic_hidden(&mut conn, m.id, true).unwrap();
    let active = list_mechanics(&conn, false).unwrap();
    assert!(active.is_empty());
    let all = list_mechanics(&conn, true).unwrap();
    assert_eq!(all.len(), 1);
    assert!(all[0].is_hidden);

    // Скрытый недоступен для новой операции
    let err = create_operation(&mut conn, "issue", t.id, m.id, 1, "2026-12-02", None).unwrap_err();
    assert_eq!(err.code_and_message().0, "HIDDEN_MECHANIC");

    // История, остатки и автостроки инвентаризации сохраняют скрытого механика
    let history = list_operations(&conn, &OperationFilter::default()).unwrap();
    assert_eq!(history.total, 1);
    assert!(history.items[0].mechanic_hidden);
    let bal = get_balances(&conn, None, None, None, false, false, None).unwrap();
    assert_eq!(bal.rows.len(), 1);
    assert_eq!(bal.rows[0].quantity, 4);

    let inv = create_inventory(&mut conn, "2026-12-24", false).unwrap();
    let detail = get_inventory(&conn, inv.id).unwrap();
    assert_eq!(detail.lines.len(), 1);
    assert_eq!(detail.lines[0].mechanic_id, m.id);

    // Скрытие обратимо, удаления физического не происходит
    set_mechanic_hidden(&mut conn, m.id, false).unwrap();
    assert_eq!(list_mechanics(&conn, false).unwrap().len(), 1);
    let renamed = update_mechanic(&mut conn, m.id, "Иван Иванович Петров").unwrap();
    assert_eq!(renamed.id, m.id);
    let hist_after = list_operations(&conn, &OperationFilter::default()).unwrap();
    assert_eq!(hist_after.items[0].mechanic_full_name, "Иван Иванович Петров");
}

#[test]
fn tools_crud_search_and_delete_protection() {
    let mut conn = mem();
    assert!(create_tool(&mut conn, " ", "шт.", false).is_err());
    assert!(create_tool(&mut conn, "Ключ", " ", false).is_err());

    let t1 = create_tool(&mut conn, "Штангенциркуль 150 мм", "шт.", true).unwrap();
    let t2 = create_tool(&mut conn, "Набор ёлочек ключей", "набор", false).unwrap();
    assert_eq!(list_tools(&conn, None, Some("special")).unwrap().len(), 1);
    assert_eq!(list_tools(&conn, None, Some("regular")).unwrap().len(), 1);
    assert_eq!(list_tools(&conn, Some("елоч"), None).unwrap().len(), 1, "поиск без учёта ё/е");

    // Неиспользованный удаляется
    let t3 = create_tool(&mut conn, "Молоток", "шт.", false).unwrap();
    delete_tool(&mut conn, t3.id, Path::new("nonexistent-photos")).unwrap();
    assert_eq!(list_tools(&conn, None, None).unwrap().len(), 2);

    // Использованный в операциях не удаляется
    let m = create_mechanic(&mut conn, "Пётр Сидоров").unwrap();
    create_operation(&mut conn, "issue", t1.id, m.id, 1, "2026-12-20", None).unwrap();
    assert_eq!(delete_tool(&mut conn, t1.id, Path::new("nonexistent-photos")).unwrap_err().code_and_message().0, "TOOL_IN_USE");

    // Использованный только в строках инвентаризации (с нулевым учётом) тоже защищён
    let inv = create_inventory(&mut conn, "2026-12-21", false).unwrap();
    add_inventory_line(&mut conn, inv.id, m.id, t2.id).unwrap();
    assert_eq!(delete_tool(&mut conn, t2.id, Path::new("nonexistent-photos")).unwrap_err().code_and_message().0, "TOOL_IN_USE");
}

#[test]
fn photos_storage_copy_order_primary_and_missing_file() {
    let dir = tempfile::tempdir().unwrap();
    let photos_dir = dir.path().join("photos");
    fs::create_dir_all(&photos_dir).unwrap();
    let src_dir = dir.path().join("downloads");
    fs::create_dir_all(&src_dir).unwrap();

    let mut conn = profinst_lib::db::open_connection(&dir.path().join("profinst.db")).unwrap();
    let t = create_tool(&mut conn, "Динамометр", "шт.", true).unwrap();

    let p1 = src_dir.join("p1.png");
    let p2 = src_dir.join("p2.png");
    let png_sig: [u8; 16] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4, 5, 6, 7, 8];
    fs::write(&p1, png_sig).unwrap();
    fs::write(&p2, png_sig).unwrap();

    // Неверное содержимое отклоняется
    let bad = src_dir.join("fake.png");
    fs::write(&bad, b"not an image").unwrap();
    assert!(add_tool_photos(&mut conn, &photos_dir, t.id, vec![bad]).is_err());

    let photos = add_tool_photos(&mut conn, &photos_dir, t.id, vec![p1.clone(), p2.clone()]).unwrap();
    assert_eq!(photos.len(), 2);
    assert!(photos[0].is_primary && !photos[1].is_primary);
    assert_eq!(photos[1].sort_order, 1);
    assert!(photos_dir.join(&photos[0].file_path).is_file());

    // Удаляем исходники из «Загрузок» — копии и data URL продолжают работать
    fs::remove_file(&p1).unwrap();
    fs::remove_file(&p2).unwrap();
    let url = get_photo_data_url(&conn, &photos_dir, photos[0].id).unwrap();
    assert!(url.unwrap().starts_with("data:image/png;base64,"));

    // Основная фото, порядок, удаление основной -> назначение следующей
    set_primary_photo(&mut conn, photos[1].id).unwrap();
    let after_primary = profinst_lib::photos::list_tool_photos(&conn, t.id).unwrap();
    assert_eq!(after_primary.iter().find(|p| p.is_primary).unwrap().id, photos[1].id);

    let reordered = reorder_tool_photos(&mut conn, t.id, vec![photos[1].id, photos[0].id]).unwrap();
    assert_eq!(reordered[0].id, photos[1].id);

    remove_tool_photo(&mut conn, &photos_dir, photos[1].id).unwrap();
    let remaining = profinst_lib::photos::list_tool_photos(&conn, t.id).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, photos[0].id);
    assert!(remaining[0].is_primary);

    // Потеря файла на диске -> None без паники
    let file_on_disk = photos_dir.join(&remaining[0].file_path);
    fs::remove_file(&file_on_disk).unwrap();
    assert!(get_photo_data_url(&conn, &photos_dir, remaining[0].id).unwrap().is_none());
}

#[test]
fn operations_signs_negative_balance_dates_and_cancel() {
    let mut conn = mem();
    let m = create_mechanic(&mut conn, "Алексей Смирнов").unwrap();
    let t = create_tool(&mut conn, "Головка 17 мм", "шт.", false).unwrap();

    assert!(create_operation(&mut conn, "issue", t.id, m.id, 0, "2026-12-10", None).is_err());
    assert!(create_operation(&mut conn, "issue", t.id, m.id, -2, "2026-12-10", None).is_err());
    assert!(create_operation(&mut conn, "issue", t.id, m.id, 1, "2026-02-30", None).is_err());
    assert!(create_operation(&mut conn, "transfer", t.id, m.id, 1, "2026-12-10", None).is_err());

    // Выдача +10 в прошлую дату, далее возврат -3 на следующий день
    let r1 = create_operation(&mut conn, "issue", t.id, m.id, 10, "2026-12-10", None).unwrap();
    assert_eq!(r1.balance, 10);
    let created_at_first = r1.operation.created_at.clone();
    let r2 = create_operation(&mut conn, "return", t.id, m.id, 3, "2026-12-15", None).unwrap();
    assert_eq!(r2.balance, 7);

    // На дату 12-12 только выдача 10
    let on_12 = get_balances(&conn, Some("2026-12-12"), None, None, false, false, None).unwrap();
    assert_eq!(on_12.rows[0].quantity, 10);
    let on_20 = get_balances(&conn, Some("2026-12-20"), None, None, false, false, None).unwrap();
    assert_eq!(on_20.rows[0].quantity, 7);

    // Списание и потеря — разные виды, оба минусуют
    create_operation(&mut conn, "write_off", t.id, m.id, 1, "2026-12-16", None).unwrap();
    let r4 = create_operation(&mut conn, "loss", t.id, m.id, 2, "2026-12-17", None).unwrap();
    assert_eq!(r4.balance, 4);

    // Будущая дата не блокируется, текущий остаток включает все неотменённые (ОВ-1)
    create_operation(&mut conn, "issue", t.id, m.id, 5, "2027-01-10", None).unwrap();
    assert_eq!(get_balances(&conn, None, None, None, false, false, None).unwrap().rows[0].quantity, 9);
    assert_eq!(get_balances(&conn, Some("2026-12-31"), None, None, false, false, None).unwrap().rows[0].quantity, 4);

    // Последовательные операции: отмена первой не сбрасывает последующие (нет oldValue)
    let other = create_tool(&mut conn, "Ключ рожковый", "шт.", false).unwrap();
    let o1 = create_operation(&mut conn, "issue", other.id, m.id, 10, "2026-12-20", None).unwrap();
    create_operation(&mut conn, "issue", other.id, m.id, 5, "2026-12-21", None).unwrap();
    let cancelled = cancel_operation(&mut conn, o1.operation.id, None).unwrap();
    assert_eq!(cancelled.balance, 5);
    assert!(cancelled.operation.cancelled_at.is_some());

    // Повторная отмена запрещена
    assert_eq!(cancel_operation(&mut conn, o1.operation.id, None).unwrap_err().code_and_message().0, "ALREADY_CANCELLED");

    // Отменённая остаётся в истории с пометкой и фильтруется
    let with_c = list_operations(&conn, &OperationFilter { tool_id: Some(other.id), include_cancelled: true, ..Default::default() }).unwrap();
    assert_eq!(with_c.total, 2);
    assert!(with_c.items.iter().any(|o| o.id == o1.operation.id && o.cancelled_at.is_some()));
    let without_c = list_operations(&conn, &OperationFilter { tool_id: Some(other.id), include_cancelled: false, ..Default::default() }).unwrap();
    assert_eq!(without_c.total, 1);

    // Проверка created_at исходной записи: не редактировалась
    let r1_now = list_operations(&conn, &OperationFilter { tool_id: Some(t.id), include_cancelled: true, ..Default::default() }).unwrap();
    let first_row = r1_now.items.iter().find(|o| o.id == r1.operation.id).unwrap();
    assert_eq!(first_row.created_at, created_at_first);
}

#[test]
fn negative_balance_is_allowed_and_highlighted() {
    let mut conn = mem();
    let (t, m) = pair_id(&mut conn, "Иван Петров", "шт.");
    let r = create_operation(&mut conn, "return", t, m, 4, "2026-12-20", None).unwrap();
    assert_eq!(r.balance, -4);
    let b = get_balances(&conn, None, None, None, false, false, None).unwrap();
    assert_eq!(b.rows[0].quantity, -4);
    assert_eq!(b.negative_count, 1);

    // Фильтр дат до даты операции не видит будущую операцию возврата
    let b_prev = get_balances(&conn, Some("2026-12-01"), None, None, true, false, None).unwrap();
    assert_eq!(b_prev.rows[0].quantity, 0);
}

#[test]
fn transaction_rollback_leaves_no_partial_writes() {
    let mut conn = mem();
    let (t, m) = pair_id(&mut conn, "Денис Волков", "шт.");

    conn.execute_batch(
        "CREATE TRIGGER fail_op_insert AFTER INSERT ON operations BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
    )
    .unwrap();
    assert!(create_operation(&mut conn, "issue", t, m, 5, "2026-12-20", None).is_err());
    conn.execute_batch("DROP TRIGGER fail_op_insert").unwrap();

    let count: i64 = conn.query_row("SELECT COUNT(*) FROM operations", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 0, "откат транзакции не оставил строку в operations");
    assert!(get_balances(&conn, None, None, None, true, false, None).unwrap().rows.iter().all(|r| r.quantity == 0));

    // Сбой при отмене также откатывает cancelled_at
    let op = create_operation(&mut conn, "issue", t, m, 5, "2026-12-20", None).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER fail_op_cancel BEFORE UPDATE ON operations WHEN NEW.cancelled_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'simulated cancel failure'); END;",
    )
    .unwrap();
    assert!(cancel_operation(&mut conn, op.operation.id, None).is_err());
    conn.execute_batch("DROP TRIGGER fail_op_cancel").unwrap();
    assert_eq!(get_balances(&conn, None, None, None, false, false, None).unwrap().rows[0].quantity, 5);

    // Откат многострочного пересчёта инвентаризации при сбое на второй строке
    let t2 = create_tool(&mut conn, "Второй инструмент", "шт.", false).unwrap();
    create_operation(&mut conn, "issue", t, m, 2, "2026-12-21", None).unwrap();
    create_operation(&mut conn, "issue", t2.id, m, 3, "2026-12-21", None).unwrap();
    let inv = create_inventory(&mut conn, "2026-12-21", false).unwrap();
    let d = get_inventory(&conn, inv.id).unwrap();
    assert_eq!(d.lines.len(), 2);
    update_inventory_actual(&mut conn, d.lines[0].id, Some(5)).unwrap();
    update_inventory_actual(&mut conn, d.lines[1].id, Some(4)).unwrap();
    // Меняем учёт обеих пар задним числом
    create_operation(&mut conn, "issue", t, m, 10, "2026-12-21", None).unwrap();
    create_operation(&mut conn, "issue", t2.id, m, 10, "2026-12-21", None).unwrap();
    let before_recalc = get_inventory(&conn, inv.id).unwrap().lines;

    conn.execute_batch(
        "CREATE TRIGGER fail_inv_update BEFORE UPDATE ON inventory_lines WHEN OLD.id != (SELECT MIN(id) FROM inventory_lines WHERE inventory_id = OLD.inventory_id) BEGIN SELECT RAISE(ABORT, 'fail second update'); END;",
    )
    .unwrap();
    let res = recalculate_inventory(&mut conn, inv.id, true);
    assert!(res.is_err(), "сбой на второй строке должен вернуть ошибку");
    conn.execute_batch("DROP TRIGGER fail_inv_update").unwrap();
    let after_recalc = get_inventory(&conn, inv.id).unwrap().lines;
    for l in &before_recalc {
        let after = after_recalc.iter().find(|x| x.id == l.id).unwrap();
        assert_eq!(&after.accounting_quantity, &l.accounting_quantity, "частичный пересчёт откачен, строки не перезаписаны");
        assert_eq!(&after.discrepancy, &l.discrepancy);
    }
}

#[test]
fn inventory_lifecycle_null_zero_recalc_and_snapshot_immutability() {
    let mut conn = mem();
    let m1 = create_mechanic(&mut conn, "Иван Петров").unwrap();
    let m2 = create_mechanic(&mut conn, "Алексей Смирнов").unwrap();
    let t1 = create_tool(&mut conn, "Динамометрический ключ 1/2\"", "шт.", true).unwrap();
    let t2 = create_tool(&mut conn, "Набор ключей", "набор", false).unwrap();

    create_operation(&mut conn, "issue", t1.id, m1.id, 6, "2026-12-01", None).unwrap();
    create_operation(&mut conn, "issue", t2.id, m2.id, 2, "2026-12-05", None).unwrap();
    // Операция после даты инвентаризации не входит в учёт на эту дату
    create_operation(&mut conn, "issue", t1.id, m2.id, 4, "2026-12-28", None).unwrap();

    let inv = create_inventory(&mut conn, "2026-12-24", false).unwrap();
    let detail = get_inventory(&conn, inv.id).unwrap();
    assert_eq!(detail.lines.len(), 2, "только ненулевые пары на дату инвентаризации");
    assert!(detail.lines.iter().all(|l| l.actual_quantity.is_none() && l.discrepancy.is_none()));
    assert_eq!(detail.summary.remaining, 2);

    // Предупреждение о втором черновике с возможностью подтверждения
    let err = create_inventory(&mut conn, "2026-12-25", false).unwrap_err();
    assert_eq!(err.code_and_message().0, "DRAFT_EXISTS");
    assert!(err.code_and_message().2.unwrap()["drafts"].as_array().unwrap().len() == 1);
    let second = create_inventory(&mut conn, "2026-12-25", true).unwrap();
    assert_ne!(second.id, inv.id);
    close_inventory(&mut conn, second.id).unwrap_err(); // пустой второй черновик — закрытие запрещено, но он не связан с первым

    // Ручная строка с нулевым учётом и положительным фактом
    let manual = add_inventory_line(&mut conn, inv.id, m2.id, t1.id).unwrap();
    assert_eq!(manual.accounting_quantity, 0, "на 24.12 у второго механика ещё нет t1");
    assert_eq!(add_inventory_line(&mut conn, inv.id, m2.id, t1.id).unwrap_err().code_and_message().0, "DUPLICATE_INVENTORY_LINE");
    let manual_updated = update_inventory_actual(&mut conn, manual.id, Some(5)).unwrap();
    assert_eq!(manual_updated.discrepancy, Some(5));

    // Явный 0 против NULL
    assert!(update_inventory_actual(&mut conn, manual.id, Some(-1)).is_err());
    update_inventory_actual(&mut conn, manual.id, Some(0)).unwrap();
    assert_eq!(get_inventory(&conn, inv.id).unwrap().summary.remaining, 2);
    update_inventory_actual(&mut conn, manual.id, None).unwrap();
    assert_eq!(get_inventory(&conn, inv.id).unwrap().summary.remaining, 3);

    // Закрытие с пустыми запрещено с точным количеством в сообщении
    let close_err = close_inventory(&mut conn, inv.id).unwrap_err();
    assert_eq!(close_err.code_and_message().0, "INVENTORY_UNFILLED");
    assert!(close_err.to_string().contains('3'), "в сообщении указано число незаполненных: {close_err}");

    // Заполняем все строки: факт первой = учёту (без расхождения), ручной = 5 (излишек)
    for l in &detail.lines {
        update_inventory_actual(&mut conn, l.id, Some(l.accounting_quantity)).unwrap();
    }
    update_inventory_actual(&mut conn, manual.id, Some(5)).unwrap();

    // Закрытие НЕ создаёт операций и НЕ меняет остатки
    let ops_before: i64 = conn.query_row("SELECT COUNT(*) FROM operations", [], |r| r.get(0)).unwrap();
    let balances_before = get_balances(&conn, None, None, None, true, false, None).unwrap().rows;
    let closed = close_inventory(&mut conn, inv.id).unwrap();
    assert_eq!(closed.status, "closed");
    assert!(closed.closed_at.is_some());
    assert_eq!(conn.query_row("SELECT COUNT(*) FROM operations", [], |r| r.get::<_, i64>(0)).unwrap(), ops_before);
    assert_eq!(get_balances(&conn, None, None, None, true, false, None).unwrap().rows, balances_before);

    // После закрытия редактирование, удаление, пересчёт, повторное закрытие и ручное добавление запрещены
    let line0 = get_inventory(&conn, inv.id).unwrap().lines[0].clone();
    assert_eq!(update_inventory_actual(&mut conn, line0.id, Some(99)).unwrap_err().code_and_message().0, "INVENTORY_CLOSED");
    assert_eq!(recalculate_inventory(&mut conn, inv.id, true).unwrap_err().code_and_message().0, "INVENTORY_CLOSED");
    assert_eq!(remove_inventory_line(&mut conn, manual.id).unwrap_err().code_and_message().0, "INVENTORY_CLOSED");
    assert_eq!(close_inventory(&mut conn, inv.id).unwrap_err().code_and_message().0, "INVENTORY_ALREADY_CLOSED");
    assert_eq!(add_inventory_line(&mut conn, inv.id, m2.id, t2.id).unwrap_err().code_and_message().0, "INVENTORY_CLOSED");

    // Переименования, новые операции и отмены после закрытия НЕ меняют снимок и акт
    update_mechanic(&mut conn, m1.id, "Совсем Другое ФИО").unwrap();
    update_tool(&mut conn, t1.id, "Новое имя ключа", "компл.", false).unwrap();
    create_operation(&mut conn, "issue", t1.id, m1.id, 10, "2026-12-26", None).unwrap();
    let new_op = list_operations(&conn, &OperationFilter { tool_id: Some(t1.id), include_cancelled: false, ..Default::default() }).unwrap();
    let last_new = new_op.items.iter().find(|o| o.operation_date == "2026-12-26").unwrap();
    cancel_operation(&mut conn, last_new.id, None).unwrap();

    let after = get_inventory(&conn, inv.id).unwrap();
    assert!(after.lines.iter().any(|l| l.mechanic_full_name == "Иван Петров" && l.tool_name.contains("Динамометрический")));
    assert!(after.lines.iter().all(|l| l.tool_name != "Новое имя ключа" && l.unit != "компл."));

    let mut act_q = doc_query("discrepancy_act", Some(inv.id));
    act_q.all_mechanics = true;
    let act_model = get_document_data(&conn, &act_q).unwrap();
    assert_eq!(act_model.positions_count, 1, "в акте только строка с расхождением != 0");
    assert!(!act_model.preliminary_warning.is_some());
    let act_html = render_document_html(&act_model);
    assert!(act_html.contains("Акт фиксирует результат инвентаризации"));
}

#[test]
fn inventory_recalculate_preserves_facts_with_confirmation() {
    let mut conn = mem();
    let m = create_mechanic(&mut conn, "Максим Орлов").unwrap();
    let t1 = create_tool(&mut conn, "Пассатижи", "шт.", false).unwrap();
    let t2 = create_tool(&mut conn, "Мультиметр", "шт.", true).unwrap();

    create_operation(&mut conn, "issue", t1.id, m.id, 4, "2026-12-01", None).unwrap();
    let inv = create_inventory(&mut conn, "2026-12-10", false).unwrap();
    let line = get_inventory(&conn, inv.id).unwrap().lines[0].clone();
    update_inventory_actual(&mut conn, line.id, Some(3)).unwrap();

    // Операция задним числом меняет учёт на дату инвентаризации
    create_operation(&mut conn, "issue", t1.id, m.id, 2, "2026-12-05", None).unwrap();
    create_operation(&mut conn, "issue", t2.id, m.id, 1, "2026-12-06", None).unwrap();

    // Без подтверждения не применяется, факт и учёт остаются прежними
    let preview = recalculate_inventory(&mut conn, inv.id, false).unwrap();
    assert!(!preview.applied);
    assert_eq!(preview.changed_filled_count, 1);
    assert_eq!(preview.added_lines, 1);
    assert_eq!(preview.detail.lines.iter().find(|l| l.id == line.id).unwrap().accounting_quantity, 4);

    // С подтверждением учёт обновляется, факт сохраняется, новая строка приходит с NULL
    let applied = recalculate_inventory(&mut conn, inv.id, true).unwrap();
    assert!(applied.applied);
    let kept = applied.detail.lines.iter().find(|l| l.id == line.id).unwrap();
    assert_eq!(kept.accounting_quantity, 6);
    assert_eq!(kept.actual_quantity, Some(3));
    assert_eq!(kept.discrepancy, Some(-3));
    let added = applied.detail.lines.iter().find(|l| l.tool_id == t2.id).unwrap();
    assert_eq!(added.accounting_quantity, 1);
    assert_eq!(added.actual_quantity, None);
}

#[test]
fn inventory_draft_survives_reopen_and_manual_line_remove_rule() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("profinst.db");
    let (inv_id, line_id, manual_id, inv_auto_id);
    {
        let mut conn = open_connection(&db_path).unwrap();
        let m = create_mechanic(&mut conn, "Денис Волков").unwrap();
        let t1 = create_tool(&mut conn, "Съёмник подшипников", "шт.", true).unwrap();
        let t2 = create_tool(&mut conn, "Индикаторный щуп", "шт.", false).unwrap();
        create_operation(&mut conn, "issue", t1.id, m.id, 3, "2026-12-01", None).unwrap();
        let inv = create_inventory(&mut conn, "2026-12-20", false).unwrap();
        inv_id = inv.id;
        let detail = get_inventory(&conn, inv.id).unwrap();
        line_id = detail.lines[0].id;
        inv_auto_id = detail.lines[0].id;
        update_inventory_actual(&mut conn, line_id, Some(1)).unwrap();
        let manual = add_inventory_line(&mut conn, inv.id, m.id, t2.id).unwrap();
        manual_id = manual.id;
        // Автостроку нельзя удалить кнопкой ручных строк — только добавленную вручную
        assert_eq!(remove_inventory_line(&mut conn, inv_auto_id).unwrap_err().code_and_message().0, "LINE_NOT_MANUAL");
    }
    // «Перезапуск» — новое соединение с тем же файлом
    {
        let mut conn = open_connection(&db_path).unwrap();
        let detail = get_inventory(&conn, inv_id).unwrap();
        let l1 = detail.lines.iter().find(|l| l.id == line_id).unwrap();
        assert_eq!(l1.actual_quantity, Some(1));
        assert_eq!(l1.discrepancy, Some(-2));
        let lm = detail.lines.iter().find(|l| l.id == manual_id).unwrap();
        assert!(lm.actual_quantity.is_none());
        assert!(lm.is_manual);
        remove_inventory_line(&mut conn, manual_id).unwrap();
        assert_eq!(get_inventory(&conn, inv_id).unwrap().summary.total, 1);
        // Отменённые и завершённые инвентаризации в списке
        assert_eq!(list_inventories(&conn, Some("draft")).unwrap().len(), 1);
    }
}

#[test]
fn migration_from_v1_to_v2_preserves_data() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("profinst.db");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        // Применяем только первую версию схемы
        conn.execute_batch(include_str!("../migrations/0001_init.sql")).unwrap();
        conn.pragma_update(None, "user_version", 1).unwrap();
        conn.execute("INSERT INTO mechanics(id, full_name, created_at, updated_at) VALUES (1, 'Старый Механик', '2026-01-01T10:00:00', '2026-01-01T10:00:00')", []).unwrap();
        conn.execute("INSERT INTO tools(id, name, unit, is_special, created_at, updated_at) VALUES (1, 'Старый инструмент', 'шт.', 0, '2026-01-01T10:00:00', '2026-01-01T10:00:00')", []).unwrap();
        conn.execute("INSERT INTO operations(id, tool_id, mechanic_id, kind, quantity, operation_date, created_at) VALUES (1, 1, 1, 'issue', 7, '2026-01-02', '2026-01-02T10:00:00')", []).unwrap();
    }
    {
        let conn = open_connection(&db_path).unwrap();
        let v: i32 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(v, 2);
        let bal: i64 = conn.query_row("SELECT SUM(quantity) FROM operations WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(bal, 7);
        // Повторное открытие — идемпотентность миграций
        drop(conn);
        let conn2 = open_connection(&db_path).unwrap();
        let v2: i32 = conn2.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(v2, 2);
    }
}

#[test]
fn documents_match_rules_and_reference_layout() {
    let mut conn = mem();
    let m1 = create_mechanic(&mut conn, "Иван Петров").unwrap();
    let m2 = create_mechanic(&mut conn, "Алексей Смирнов").unwrap();
    let t1 = create_tool(&mut conn, "Динамометрический ключ 1/2\"", "шт.", true).unwrap();
    let t2 = create_tool(&mut conn, "Набор комбинированных ключей", "набор", false).unwrap();

    create_operation(&mut conn, "issue", t1.id, m1.id, 5, "2026-12-01", None).unwrap();
    create_operation(&mut conn, "issue", t2.id, m1.id, 3, "2026-12-01", None).unwrap();
    create_operation(&mut conn, "return", t1.id, m2.id, 2, "2026-12-02", None).unwrap();

    // Форма 01: разбивка итогов по единицам измерения, отрицательные с − и neg, группы tbody, без реквизитов
    let f1 = get_document_data(&conn, &doc_query("tool_statement", None)).unwrap();
    assert!(f1.unit_totals_text.contains("шт.") && f1.unit_totals_text.contains("набор"));
    assert!(f1.unit_totals_text.contains('·'), "единицы перечисляются раздельно через разделитель");
    let f1_html = render_document_html(&f1);
    assert!(f1_html.contains("−2") && f1_html.contains("num neg"));
    assert_eq!(f1_html.matches("<tbody>").count(), 2, "по одному tbody на группу механика");
    assert!(f1_html.contains("tag-special\">Спец.") && f1_html.contains("class=\"signatures\""));
    assert!(f1_html.contains("data:font/ttf;base64,"));
    assert!(!f1_html.contains("./fonts/"), "шрифты встроены без сети и file-путей");
    assert!(!f1_html.contains("ИНН") && !f1_html.contains("ООО "));

    // Фильтр формы 01: один механик, только специнструмент, нулевые
    let mut f1_single_q = doc_query("tool_statement", None);
    f1_single_q.all_mechanics = false;
    f1_single_q.mechanic_id = Some(m1.id);
    f1_single_q.only_special = true;
    let f1_single = get_document_data(&conn, &f1_single_q).unwrap();
    assert_eq!(f1_single.groups.len(), 1);
    assert!(f1_single.groups[0].rows.iter().all(|r| r.is_special));
    f1_single_q.mechanic_id = Some(m2.id);
    f1_single_q.include_zero = true;
    f1_single_q.only_special = false;
    let f1_zero = get_document_data(&conn, &f1_single_q).unwrap();
    assert!(f1_zero.groups[0].rows.len() >= 2, "нулевые позиции механика включены");

    // Инвентаризация: закрываем одну без расхождений на дату до отрицательного остатка, другую с черновиком/излишком
    let inv_empty = create_inventory(&mut conn, "2026-12-01", false).unwrap();
    let d1 = get_inventory(&conn, inv_empty.id).unwrap();
    for l in &d1.lines {
        update_inventory_actual(&mut conn, l.id, Some(l.accounting_quantity)).unwrap();
    }
    close_inventory(&mut conn, inv_empty.id).unwrap();

    // Форма 02 по закрытой
    let f2_closed = get_document_data(&conn, &doc_query("inventory_statement", Some(inv_empty.id))).unwrap();
    let f2_closed_html = render_document_html(&f2_closed);
    assert!(f2_closed_html.contains("Инвентаризация закрыта") && f2_closed_html.contains("status closed"));

    // Акт без расхождений — .empty-act с точной фразой и без пустой таблицы
    let act_empty = get_document_data(&conn, &doc_query("discrepancy_act", Some(inv_empty.id))).unwrap();
    assert!(!act_empty.has_discrepancies);
    let act_empty_html = render_document_html(&act_empty);
    assert!(act_empty_html.contains("class=\"empty-act\""));
    assert!(act_empty_html.contains("Расхождений между учётным и фактическим количеством не выявлено"));
    assert!(!act_empty_html.contains("<table>"), "при отсутствии расхождений таблица не выводится");
    assert!(act_empty_html.contains("class=\"signatures\""));

    // Черновик: NULL факт -> прочерк, отметка черновика и предварительного акта, незаполненные не в акте
    let inv_draft = create_inventory(&mut conn, "2026-12-22", false).unwrap();
    let dd = get_inventory(&conn, inv_draft.id).unwrap();
    update_inventory_actual(&mut conn, dd.lines[0].id, Some(0)).unwrap(); // даёт недостачу (или излишек при отрицательном учёте)
    let f2_draft = get_document_data(&conn, &doc_query("inventory_statement", Some(inv_draft.id))).unwrap();
    let f2_draft_html = render_document_html(&f2_draft);
    assert!(f2_draft_html.contains("Черновик, не закрыта") && f2_draft_html.contains("status draft"));
    assert!(f2_draft_html.contains(">—</td>"), "пустой факт отображается прочерком, а не нулём");

    let act_draft = get_document_data(&conn, &doc_query("discrepancy_act", Some(inv_draft.id))).unwrap();
    assert_eq!(act_draft.preliminary_warning.as_deref(), Some("Предварительные данные, инвентаризация не закрыта"));
    assert!(act_draft.flat_rows.iter().all(|r| r.discrepancy.unwrap_or(0) != 0));
    assert_eq!(act_draft.unfilled_count, (dd.lines.len() - 1) as i64);

    // Акт по одному механику содержит строку «Механик» в подписях и фильтрует строки
    let mut act_one_q = doc_query("discrepancy_act", Some(inv_draft.id));
    act_one_q.all_mechanics = false;
    act_one_q.mechanic_id = Some(dd.lines[0].mechanic_id);
    let act_one = get_document_data(&conn, &act_one_q).unwrap();
    assert!(act_one.mechanic_signature);
    assert!(act_one.flat_rows.iter().all(|r| r.mechanic_name == act_one.mechanic_filter_name.clone().unwrap()));
    assert!(render_document_html(&act_one).contains(">Механик</span>"));
}

#[test]
fn list_operations_filters_kinds_search_and_period() {
    let mut conn = mem();
    let m1 = create_mechanic(&mut conn, "Иван Петров").unwrap();
    let m2 = create_mechanic(&mut conn, "Ёлкин Павел").unwrap();
    let t1 = create_tool(&mut conn, "Ключ динамометрический", "шт.", true).unwrap();

    create_operation(&mut conn, "issue", t1.id, m1.id, 1, "2026-12-01", None).unwrap();
    create_operation(&mut conn, "write_off", t1.id, m1.id, 2, "2026-12-10", None).unwrap();
    create_operation(&mut conn, "loss", t1.id, m2.id, 3, "2026-12-15", None).unwrap();

    let multi_kind = list_operations(&conn, &OperationFilter {
        kinds: Some(vec!["write_off".into(), "loss".into()]),
        include_cancelled: true,
        ..Default::default()
    })
    .unwrap();
    assert_eq!(multi_kind.total, 2);

    let search_yo = list_operations(&conn, &OperationFilter {
        search: Some("елкин".into()),
        include_cancelled: true,
        ..Default::default()
    })
    .unwrap();
    assert_eq!(search_yo.total, 1, "поиск по ФИО игнорирует регистр и ё/е");

    let period = list_operations(&conn, &OperationFilter {
        date_from: Some("2026-12-05".into()),
        date_to: Some("2026-12-12".into()),
        include_cancelled: true,
        ..Default::default()
    })
    .unwrap();
    assert_eq!(period.total, 1);

    // Сортировка по количеству по убыванию
    let sorted = list_operations(&conn, &OperationFilter {
        sort_by: Some("quantity".into()),
        sort_dir: Some("desc".into()),
        include_cancelled: true,
        ..Default::default()
    })
    .unwrap();
    assert_eq!(sorted.items[0].quantity, 3);
}

#[test]
fn preview_html_adds_csp_keeps_body_and_escapes_user_text() {
    let mut conn = mem();
    let m1 = create_mechanic(&mut conn, "Смирнов <b>Тест</b>").unwrap();
    let t1 = create_tool(&mut conn, "<script>alert(1)</script><img src=x>", "шт.", true).unwrap();
    create_operation(&mut conn, "issue", t1.id, m1.id, 2, "2026-12-01", None).unwrap();

    let model = get_document_data(&conn, &doc_query("tool_statement", None)).unwrap();
    let pdf_html = render_document_html(&model);
    let preview_html = render_document_preview_html(&model);

    assert!(!pdf_html.contains("Content-Security-Policy"), "PDF HTML не получает meta CSP предпросмотра");
    assert!(preview_html.contains("http-equiv=\"Content-Security-Policy\""));
    for directive in ["default-src 'none'", "script-src 'none'", "style-src 'unsafe-inline'", "font-src data:", "img-src data:", "base-uri 'none'", "form-action 'none'"] {
        assert!(preview_html.contains(directive), "нет CSP-директивы {directive}");
    }

    let main_start = "<main class=\"doc\">";
    let pdf_body = &pdf_html[pdf_html.find(main_start).unwrap()..=pdf_html.rfind("</main>").unwrap() + "</main>".len() - 1];
    let preview_body = &preview_html[preview_html.find(main_start).unwrap()..=preview_html.rfind("</main>").unwrap() + "</main>".len() - 1];
    assert_eq!(pdf_body, preview_body, "тело документа в PDF и предпросмотре совпадает");

    assert!(!preview_html.contains("<script>") && !preview_html.contains("<img src=x>"));
    assert!(preview_html.contains("&lt;script&gt;") && preview_html.contains("&lt;img src=x&gt;"));
    assert!(preview_html.contains("data:font/ttf;base64,"));
}
