CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_metadata (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS coverage_areas (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  barangay TEXT NOT NULL,
  city TEXT NOT NULL,
  district TEXT NOT NULL,
  is_coastal_riverfront INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL,
  coverage_area_id INTEGER REFERENCES coverage_areas(id) ON DELETE SET NULL,
  profile_completed INTEGER NOT NULL DEFAULT 0,
  age INTEGER,
  sex TEXT,
  sex_other TEXT,
  barangay TEXT,
  city TEXT,
  address TEXT,
  prescribed_medications TEXT,
  profile_description TEXT,
  created_at TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 1,
  email_verification_token TEXT,
  email_verification_expires_at TEXT
);

CREATE TABLE IF NOT EXISTS coverage_area_suggestions (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  barangay TEXT NOT NULL,
  city TEXT NOT NULL,
  district TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL,
  submitted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  submitted_at TEXT NOT NULL,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_note TEXT,
  approved_area_id INTEGER REFERENCES coverage_areas(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS coverage_area_suggestions_status_idx ON coverage_area_suggestions(status);

CREATE TABLE IF NOT EXISTS streets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  coverage_area_id INTEGER REFERENCES coverage_areas(id) ON DELETE SET NULL,
  latitude REAL,
  longitude REAL,
  segment_count INTEGER NOT NULL DEFAULT 1,
  highway_types_json TEXT NOT NULL DEFAULT '[]',
  way_ids_json TEXT NOT NULL DEFAULT '[]',
  address_json TEXT NOT NULL DEFAULT '{}',
  attributes_json TEXT NOT NULL DEFAULT '{}',
  osm_source TEXT,
  catalog_id INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS streets_coverage_area_idx ON streets(coverage_area_id);
CREATE INDEX IF NOT EXISTS streets_catalog_id_idx ON streets(catalog_id);

CREATE TABLE IF NOT EXISTS street_locations (
  street_id INTEGER NOT NULL REFERENCES streets(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  way_id INTEGER NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  PRIMARY KEY (street_id, position)
);
CREATE INDEX IF NOT EXISTS street_locations_way_id_idx ON street_locations(way_id);

CREATE TABLE IF NOT EXISTS street_connections (
  street_id INTEGER NOT NULL REFERENCES streets(id) ON DELETE CASCADE,
  connected_street_id INTEGER NOT NULL REFERENCES streets(id) ON DELETE CASCADE,
  PRIMARY KEY (street_id, connected_street_id),
  CHECK (street_id <> connected_street_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  street_id INTEGER NOT NULL REFERENCES streets(id) ON DELETE RESTRICT,
  reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  severity TEXT NOT NULL,
  description TEXT,
  location_details TEXT,
  observed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  verified_at TEXT,
  verification_reason TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_street_observed_idx ON reports(street_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS reports_status_expires_idx ON reports(status, expires_at);

CREATE TABLE IF NOT EXISTS advisories (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  advisory_type TEXT NOT NULL,
  level TEXT NOT NULL,
  coverage_area_id INTEGER REFERENCES coverage_areas(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS advisories_expiry_idx ON advisories(expires_at);

CREATE TABLE IF NOT EXISTS assistance_requests (
  id INTEGER PRIMARY KEY,
  requester_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  street_id INTEGER NOT NULL REFERENCES streets(id) ON DELETE RESTRICT,
  coverage_area_id INTEGER REFERENCES coverage_areas(id) ON DELETE SET NULL,
  report_id INTEGER REFERENCES reports(id) ON DELETE SET NULL,
  request_type TEXT NOT NULL,
  description TEXT NOT NULL,
  location_details TEXT,
  contact_number TEXT NOT NULL,
  number_of_people INTEGER NOT NULL,
  status TEXT NOT NULL,
  status_note TEXT,
  handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  location_sharing_active INTEGER NOT NULL DEFAULT 0,
  location_latitude REAL,
  location_longitude REAL,
  location_updated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS assistance_requests_requester_idx ON assistance_requests(requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS assistance_requests_status_idx ON assistance_requests(status);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  admin_only INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  page TEXT,
  entity_id INTEGER,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_admin_created_idx ON notifications(admin_only, created_at DESC);

CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('profile', 'report', 'assistance')),
  entity_id INTEGER NOT NULL,
  owner_id INTEGER,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_entity_idx ON photos(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS photos_owner_idx ON photos(owner_id);

INSERT OR IGNORE INTO schema_migrations(version, applied_at)
VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
