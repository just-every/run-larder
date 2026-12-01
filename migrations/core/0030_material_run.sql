-- One latest MRP run per installation database. Checkpoints and results are
-- derived planning data, separate from inventory and order records.
CREATE TABLE larder_material_run (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  requester TEXT NOT NULL,
  progress TEXT NOT NULL,
  shortages TEXT
);
