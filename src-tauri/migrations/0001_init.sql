CREATE TABLE mechanics (
    id INTEGER PRIMARY KEY,
    full_name TEXT NOT NULL CHECK(length(trim(full_name)) > 0),
    is_hidden INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE tools (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    unit TEXT NOT NULL CHECK(length(trim(unit)) > 0),
    is_special INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE tool_photos (
    id INTEGER PRIMARY KEY,
    tool_id INTEGER NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_primary INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_tool_photos_tool_order ON tool_photos(tool_id, sort_order);

CREATE TABLE operations (
    id INTEGER PRIMARY KEY,
    tool_id INTEGER NOT NULL REFERENCES tools(id) ON DELETE RESTRICT,
    mechanic_id INTEGER NOT NULL REFERENCES mechanics(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK(kind IN ('issue','return','write_off','loss')),
    quantity INTEGER NOT NULL CHECK(quantity > 0),
    operation_date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    cancelled_at TEXT,
    cancelled_by_operation_id INTEGER
);
CREATE INDEX idx_operations_m_t_date ON operations(mechanic_id, tool_id, operation_date);
CREATE INDEX idx_operations_date ON operations(operation_date);
CREATE INDEX idx_operations_tool ON operations(tool_id);
CREATE INDEX idx_operations_kind ON operations(kind);
CREATE INDEX idx_operations_cancelled ON operations(cancelled_at) WHERE cancelled_at IS NOT NULL;

CREATE TABLE inventories (
    id INTEGER PRIMARY KEY,
    inventory_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('draft','closed')) DEFAULT 'draft',
    accounting_as_of TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
);

CREATE TABLE inventory_lines (
    id INTEGER PRIMARY KEY,
    inventory_id INTEGER NOT NULL REFERENCES inventories(id) ON DELETE CASCADE,
    tool_id INTEGER NOT NULL REFERENCES tools(id) ON DELETE RESTRICT,
    mechanic_id INTEGER NOT NULL REFERENCES mechanics(id) ON DELETE RESTRICT,
    accounting_quantity INTEGER NOT NULL,
    actual_quantity INTEGER CHECK(actual_quantity IS NULL OR actual_quantity >= 0),
    discrepancy INTEGER,
    tool_name TEXT NOT NULL,
    unit TEXT NOT NULL,
    is_special INTEGER NOT NULL,
    mechanic_full_name TEXT NOT NULL,
    is_manual INTEGER NOT NULL DEFAULT 0,
    UNIQUE(inventory_id, mechanic_id, tool_id)
);
CREATE INDEX idx_inventory_lines_inventory ON inventory_lines(inventory_id);
CREATE INDEX idx_inventory_lines_tool ON inventory_lines(tool_id);
CREATE INDEX idx_inventory_lines_mechanic ON inventory_lines(mechanic_id);
