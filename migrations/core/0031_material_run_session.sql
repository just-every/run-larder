-- Preserve current runs across upgrades. Only their session binding is local.
CREATE TABLE larder_material_run_session (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  run_id TEXT NOT NULL,
  actor TEXT NOT NULL
);
INSERT INTO larder_material_run_session(slot,run_id,actor)
  SELECT slot,id,requester FROM larder_material_run;
UPDATE larder_material_run SET requester=json_extract(requester,'$.id');
ALTER TABLE larder_material_run RENAME COLUMN requester TO requested_by;
