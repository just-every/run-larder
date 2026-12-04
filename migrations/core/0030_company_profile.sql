-- Installation presentation, separate from the operational ledger and owner identity.
CREATE TABLE larder_company_profile (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  profile TEXT NOT NULL CHECK (json_valid(profile)),
  source TEXT NOT NULL CHECK (source = 'rer setup'),
  applied_at TEXT NOT NULL
);
