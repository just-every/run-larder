-- Partial cancellations release the most recently allocated bins first. A
-- keyed table's hidden rowids are not part of an installation archive.
ALTER TABLE larder_reservations ADD COLUMN allocation_order INTEGER NOT NULL DEFAULT 0;
UPDATE larder_reservations SET allocation_order = rowid;
CREATE UNIQUE INDEX larder_allocation_order ON larder_reservations(allocation_order);
