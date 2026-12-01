-- Live connection custody stays outside the portable business archive.
CREATE TABLE larder_webhook_receivers (
  subscription_id TEXT PRIMARY KEY,
  sealed TEXT NOT NULL
);

CREATE INDEX larder_webhook_due ON larder_records(
  json_extract(data,'$.dueAt'), id
) WHERE kind='webhookDeliveries' AND json_extract(data,'$.status') IN ('queued','sending','failed');
