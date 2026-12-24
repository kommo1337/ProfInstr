use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mechanic {
    pub id: i64,
    pub full_name: String,
    pub is_hidden: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolPhoto {
    pub id: i64,
    pub tool_id: i64,
    pub file_path: String,
    pub sort_order: i64,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub id: i64,
    pub name: String,
    pub unit: String,
    pub is_special: bool,
    pub created_at: String,
    pub updated_at: String,
    pub photos: Vec<ToolPhoto>,
    pub total_quantity: i64,
    pub nonzero_count: i64,
    pub negative_count: i64,
    pub in_use: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub id: i64,
    pub tool_id: i64,
    pub mechanic_id: i64,
    pub kind: String,
    pub quantity: i64,
    pub signed_quantity: i64,
    pub operation_date: String,
    pub created_at: String,
    pub cancelled_at: Option<String>,
    pub cancellation_note: Option<String>,
    pub comment: Option<String>,
    pub tool_name: String,
    pub unit: String,
    pub is_special: bool,
    pub mechanic_full_name: String,
    pub mechanic_hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationResult {
    pub operation: Operation,
    pub balance: i64,
}

#[derive(Debug, Clone, Default)]
pub struct OperationFilter {
    pub search: Option<String>,
    pub kinds: Option<Vec<String>>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub mechanic_id: Option<i64>,
    pub tool_id: Option<i64>,
    pub include_cancelled: bool,
    pub sort_by: Option<String>,
    pub sort_dir: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationListResult {
    pub items: Vec<Operation>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitTotal {
    pub unit: String,
    pub quantity: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BalanceRow {
    pub tool_id: i64,
    pub tool_name: String,
    pub unit: String,
    pub is_special: bool,
    pub mechanic_id: i64,
    pub mechanic_full_name: String,
    pub mechanic_hidden: bool,
    pub quantity: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BalancesResponse {
    pub rows: Vec<BalanceRow>,
    pub unit_totals: Vec<UnitTotal>,
    pub negative_count: i64,
    pub nonzero_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Inventory {
    pub id: i64,
    pub inventory_date: String,
    pub status: String,
    pub accounting_as_of: String,
    pub created_at: String,
    pub updated_at: String,
    pub closed_at: Option<String>,
    pub line_count: i64,
    pub filled_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryLine {
    pub id: i64,
    pub inventory_id: i64,
    pub tool_id: i64,
    pub mechanic_id: i64,
    pub accounting_quantity: i64,
    pub actual_quantity: Option<i64>,
    pub discrepancy: Option<i64>,
    pub tool_name: String,
    pub unit: String,
    pub is_special: bool,
    pub mechanic_full_name: String,
    pub is_manual: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventorySummary {
    pub total: i64,
    pub filled: i64,
    pub remaining: i64,
    pub shortage_count: i64,
    pub surplus_count: i64,
    pub discrepancy_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryDetail {
    pub inventory: Inventory,
    pub lines: Vec<InventoryLine>,
    pub summary: InventorySummary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecalculateResult {
    pub applied: bool,
    pub changed_filled_count: i64,
    pub changed_accounting_count: i64,
    pub added_lines: i64,
    pub detail: InventoryDetail,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftProgress {
    pub id: i64,
    pub inventory_date: String,
    pub filled: i64,
    pub total: i64,
    pub percent: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardStats {
    pub on_hands_total: i64,
    pub month_ops_count: i64,
    pub week_ops_count: i64,
    pub negative_count: i64,
    pub month_label: String,
    pub draft_progress: Option<DraftProgress>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapData {
    pub tools: Vec<Tool>,
    pub mechanics: Vec<Mechanic>,
    pub hidden_mechanics: Vec<Mechanic>,
    pub balances: Vec<BalanceRow>,
    pub recent_operations: Vec<Operation>,
    pub stats: DashboardStats,
    pub open_draft_count: i64,
    pub open_drafts: Vec<Inventory>,
    pub today: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentQuery {
    pub kind: String,
    pub inventory_id: Option<i64>,
    pub mechanic_id: Option<i64>,
    pub include_zero: bool,
    pub only_special: bool,
    pub all_mechanics: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentRow {
    pub mechanic_name: String,
    pub tool_name: String,
    pub unit: String,
    pub is_special: bool,
    pub quantity: Option<i64>,
    pub accounting: Option<i64>,
    pub actual: Option<i64>,
    pub discrepancy: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentGroup {
    pub title: String,
    pub meta: String,
    pub rows: Vec<DocumentRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryCard {
    pub label: String,
    pub value: String,
    pub tone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentModel {
    pub kind: String,
    pub title: String,
    pub form_code: String,
    pub subtitle: String,
    pub generated_date: String,
    pub data_date: String,
    pub status: Option<String>,
    pub status_label: Option<String>,
    pub preliminary_warning: Option<String>,
    pub mechanic_filter_name: Option<String>,
    pub groups: Vec<DocumentGroup>,
    pub flat_rows: Vec<DocumentRow>,
    pub summary_cards: Vec<SummaryCard>,
    pub unit_totals_text: String,
    pub shortage_text: String,
    pub surplus_text: String,
    pub positions_count: i64,
    pub unfilled_count: i64,
    pub include_zero: bool,
    pub has_discrepancies: bool,
    pub notes: Vec<String>,
    pub mechanic_signature: bool,
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedDocument {
    pub html: String,
    pub file_name: String,
    pub title: String,
    pub draft_warning: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPdfResult {
    pub path: String,
}
