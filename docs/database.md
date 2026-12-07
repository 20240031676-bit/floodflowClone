# Database layout and migration

FloodFlow uses SQLite as its persistent store. The database is created at
`data/floodflow.sqlite` by default; `FLOODFLOW_DB_PATH` can point to another
location. Database files and their WAL files should stay out of version control.

## Application tables

| Table | Contents |
| --- | --- |
| `users` | Accounts, password hashes, profile fields, and optional coverage-area assignment. |
| `coverage_areas` | Active service areas and their barangay metadata. |
| `coverage_area_suggestions` | User submissions and admin review state for new areas. |
| `streets` | Named streets and individually addressable OSM road segments. OSM address tags, highway types, way IDs, and other tags are stored as JSON columns. |
| `street_locations` | One coordinate row per OSM way location, keyed by street and position. |
| `street_connections` | Stored street-to-street links used by bypass suggestions. |
| `reports` | Flood observations and verification/resolution state. |
| `advisories` | Citywide or coverage-area safety advisories. |
| `assistance_requests` | Help requests, status, and optional live-location fields. |
| `notifications` | User/admin notifications and read state. |
| `photos` | Profile, report, and assistance images stored as binary data. |
| `app_metadata` | Small application values such as the shared next-ID counter and initialization marker. |
| `schema_migrations` | Applied schema version records. |

Foreign keys and indexes protect entity relationships and common lookup paths.
Computed flood status is derived from reports and is not stored as a separate
record. The source OSM import remains in `data/cdo-streets.json`; its records
are loaded into the SQLite street and location tables on first startup.

## Existing installations

On startup, the database module checks for the previous `app_state` and
`street_state` JSON snapshot tables. If found, it imports their data into the
normalized tables in a single transaction, then removes the old snapshot
tables. If import fails, the transaction rolls back and the legacy rows remain
available for another startup attempt. Existing profile/report/request photos
remain in `photos`.

Back up the SQLite database while the server is stopped, or use SQLite's backup
API so the WAL contents are included. Keep backups private because they contain
personal information, password hashes, and user-uploaded photos.

## MongoDB migration

`npm run migrate:mongodb` exports every normalized SQLite table to a MongoDB
collection with the same name. Documents retain their original numeric `id` and
also receive `_legacy_id` for stable, repeatable upserts. JSON text columns are
copied unchanged, and `photos.data` is stored as BSON binary. The migration
does not delete or modify SQLite and can be rerun after a partial migration.
