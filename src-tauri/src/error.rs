use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};
use serde_json::Value;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Validation(String),
    #[error("{0}")]
    NotFound(String),
    #[error("Операция уже отменена")]
    AlreadyCancelled,
    #[error("Инструмент используется в операциях или инвентаризациях, физическое удаление запрещено")]
    ToolInUse,
    #[error("Инвентаризация закрыта и доступна только для просмотра")]
    InventoryClosed,
    #[error("Инвентаризация уже закрыта")]
    InventoryAlreadyClosed,
    #[error("Нельзя закрыть инвентаризацию: не заполнено позиций — {0}. Укажите фактическое количество во всех строках, включая явный 0 при отсутствии.")]
    InventoryUnfilled(i64),
    #[error("Эта позиция уже есть в инвентаризации")]
    DuplicateInventoryLine,
    #[error("У вас уже есть незакрытый черновик от {0}. Откройте его или создайте дополнительный.")]
    DraftExists(String, Value),
    #[error("Скрытый механик недоступен для новой операции. Верните его в активные или выберите другого механика.")]
    HiddenMechanic,
    #[error("Можно удалить только позицию, добавленную вручную")]
    LineNotManual,
    #[error("Поддерживаются только изображения JPG, JPEG, PNG или WebP. Проверьте формат файла.")]
    PhotoFormat,
    #[error("Файл фотографии не найден на диске. Миниатюра временно заменена значком инструмента.")]
    PhotoMissing,
    #[error("{0}")]
    Pdf(String),
    #[error("Ошибка базы данных")]
    Database(#[from] rusqlite::Error),
    #[error("Ошибка файловой системы")]
    Io(#[from] std::io::Error),
    #[error("Внутренняя ошибка выполнения")]
    Internal(String),
}

impl AppError {
    pub fn validation(msg: impl Into<String>) -> Self {
        Self::Validation(msg.into())
    }

    pub fn not_found(entity: &str) -> Self {
        Self::NotFound(format!("{entity} не найден. Обновите данные и повторите попытку."))
    }

    pub fn code_and_message(&self) -> (&'static str, String, Option<Value>) {
        match self {
            Self::Validation(m) => ("VALIDATION_ERROR", m.clone(), None),
            Self::NotFound(m) => ("NOT_FOUND", m.clone(), None),
            Self::AlreadyCancelled => ("ALREADY_CANCELLED", self.to_string(), None),
            Self::ToolInUse => ("TOOL_IN_USE", self.to_string(), None),
            Self::InventoryClosed => ("INVENTORY_CLOSED", self.to_string(), None),
            Self::InventoryAlreadyClosed => ("INVENTORY_ALREADY_CLOSED", self.to_string(), None),
            Self::InventoryUnfilled(_) => ("INVENTORY_UNFILLED", self.to_string(), None),
            Self::DuplicateInventoryLine => ("DUPLICATE_INVENTORY_LINE", self.to_string(), None),
            Self::DraftExists(_, details) => ("DRAFT_EXISTS", self.to_string(), Some(details.clone())),
            Self::HiddenMechanic => ("HIDDEN_MECHANIC", self.to_string(), None),
            Self::LineNotManual => ("LINE_NOT_MANUAL", self.to_string(), None),
            Self::PhotoFormat => ("PHOTO_FORMAT", self.to_string(), None),
            Self::PhotoMissing => ("PHOTO_MISSING", self.to_string(), None),
            Self::Pdf(m) => ("PDF_ERROR", m.clone(), None),
            Self::Database(e) => {
                tracing::error!(error = %e, "Database error");
                (
                    "DATABASE_ERROR",
                    "Ошибка базы данных. Повторите действие; при повторении ошибки проверьте журнал программы в папке данных."
                        .to_string(),
                    None,
                )
            }
            Self::Io(e) => {
                tracing::error!(error = %e, "IO error");
                (
                    "IO_ERROR",
                    "Не удалось прочитать или записать файл. Проверьте доступ к папке и наличие свободного места на диске."
                        .to_string(),
                    None,
                )
            }
            Self::Internal(e) => {
                tracing::error!(error = %e, "Internal error");
                (
                    "INTERNAL_ERROR",
                    "Произошла внутренняя ошибка, подробности записаны в журнал".to_string(),
                    None,
                )
            }
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let (code, message, details) = self.code_and_message();
        let mut st = serializer.serialize_struct("AppError", if details.is_some() { 3 } else { 2 })?;
        st.serialize_field("code", code)?;
        st.serialize_field("message", &message)?;
        if let Some(d) = details {
            st.serialize_field("details", &d)?;
        }
        st.end()
    }
}

pub fn rows_word(n: i64) -> &'static str {
    let n10 = n % 10;
    let n100 = n % 100;
    if n10 == 1 && n100 != 11 {
        "строка"
    } else if (2..=4).contains(&n10) && !(12..=14).contains(&n100) {
        "строки"
    } else {
        "строк"
    }
}

pub fn unfilled_error(n: i64) -> AppError {
    AppError::InventoryUnfilled(n)
}

pub fn log_db_error(err: &rusqlite::Error) {
    tracing::error!(error = %err, "SQLite operation failed");
}
