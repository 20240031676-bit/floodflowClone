# MongoDB database layout

FloodFlow uses MongoDB Atlas (or any MongoDB server) as its persistent store.
Set `MONGODB_URI` in `.env` or the host environment. Do not commit the URI.

The live app keeps domain entities in memory and flushes them to MongoDB after
successful API mutations. Photos are read and written directly in MongoDB.

## Collections

| Collection | Contents |
| --- | --- |
| `users` | Accounts, password hashes, profile fields, and optional coverage-area assignment. |
| `coverage_areas` | Active service areas and their barangay metadata. |
| `coverage_area_suggestions` | User submissions and admin review state for new areas. |
| `streets` | Named streets with embedded `locations[]`, `connected_street_ids[]`, highway types, way IDs, and OSM attributes. |
| `reports` | Flood observations and verification/resolution state. |
| `advisories` | Citywide or coverage-area safety advisories. |
| `assistance_requests` | Help requests, status, and optional live-location fields. |
| `notifications` | User/admin notifications and read state. |
| `photos` | Profile, report, and assistance images stored as BSON Binary (`data`). |
| `app_metadata` | Shared counters and flags: `next_id`, `photo_id`, `state_initialized`. |

Documents use the existing integer `id` as MongoDB `_id` so the public API stays
unchanged. Computed flood status is derived from reports and is not stored.

The source OSM import remains in `data/cdo-streets.json`. On first startup with
an empty database, that catalog is seeded into the `streets` collection.

## Indexes

Created automatically on connect:

- `users.email` (unique, case-insensitive collation)
- `streets.coverage_area_id`, `streets.catalog_id`
- `reports` by street/observed and status/expires
- `notifications` by user/admin + created time
- `photos` by entity and owner
- `coverage_area_suggestions.status`
- `advisories.expires_at`
- `assistance_requests` by requester and status

## Migrating from SQLite

Existing SQLite installs can be imported with:

```sh
npm run migrate:mongo:dry-run
npm run migrate:mongo
npm run migrate:mongo:verify
```

The script reads `FLOODFLOW_DB_PATH` (default `data/floodflow.sqlite`), upserts
into MongoDB, embeds street locations/connections, copies photo bytes as Binary,
and fails if counts or sample checks do not match. Stop the app before a final
production migrate so no SQLite writes are missed. Keep the SQLite file as a
backup until MongoDB has been verified in production.

Historical `src/database/schema.sql` describes the previous SQLite layout and is
not used at runtime.

## Backups

Use MongoDB Atlas backups (or `mongodump`) instead of copying local database
files. Keep backups private: they contain personal information, password hashes,
and user-uploaded photos.
