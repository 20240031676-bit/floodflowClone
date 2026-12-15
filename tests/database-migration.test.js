"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { MongoClient } = require("mongodb");
const test = require("node:test");
const { createMemoryMongo, stopMemoryMongo } = require("./helpers/mongo");

test("sqlite to mongodb migrate script imports entities and verifies counts", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "floodflow-migrate-"));
  const databasePath = path.join(temporaryDirectory, "fixture.sqlite");
  const { memoryServer, uri } = await createMemoryMongo("migrate_script");
  t.after(async () => {
    await stopMemoryMongo(memoryServer);
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  const sqlite = new DatabaseSync(databasePath);
  sqlite.exec(fs.readFileSync(path.join(__dirname, "..", "src", "database", "schema.sql"), "utf8"));
  sqlite.prepare(`
    INSERT INTO coverage_areas(id, name, barangay, city, district, is_coastal_riverfront, description, is_active, created_at)
    VALUES (7, 'Test Area', 'Test', 'Cagayan de Oro', 'first_district', 0, NULL, 1, '2026-01-01T00:00:00.000Z')
  `).run();
  sqlite.prepare(`
    INSERT INTO users(id, name, email, password, role, coverage_area_id, profile_completed, created_at, email_verified)
    VALUES (42, 'Test Reporter', 'reporter@example.test', 'legacy-password', 'civilian', 7, 1, '2026-01-01T00:00:00.000Z', 1)
  `).run();
  sqlite.prepare(`
    INSERT INTO streets(id, name, coverage_area_id, latitude, longitude, segment_count, highway_types_json, way_ids_json, address_json, attributes_json, osm_source, catalog_id, is_active, created_at)
    VALUES (55, 'Legacy Test Street', 7, 8.48, 124.64, 1, '["residential"]', '[550]', '{}', '{}', 'OpenStreetMap', 100000055, 1, '2026-01-01T00:00:00.000Z')
  `).run();
  sqlite.prepare(`
    INSERT INTO street_locations(street_id, position, way_id, latitude, longitude)
    VALUES (55, 0, 550, 8.48, 124.64)
  `).run();
  sqlite.prepare(`
    INSERT INTO reports(id, street_id, reporter_id, severity, description, location_details, observed_at, expires_at, is_active, status, verified_by, verified_at, verification_reason, resolved_at, created_at, updated_at)
    VALUES (80, 55, 42, 'moderate', 'Saved report', NULL, '2026-01-02T00:00:00.000Z', '2026-01-02T06:00:00.000Z', 1, 'pending', NULL, NULL, NULL, NULL, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')
  `).run();
  sqlite.prepare(`
    INSERT INTO advisories(id, title, message, advisory_type, level, coverage_area_id, created_by, starts_at, expires_at, is_active, created_at, updated_at)
    VALUES (60, 'Test Advisory', 'Saved advisory', 'general', 'info', 7, 42, '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z', 1, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')
  `).run();
  sqlite.prepare(`
    INSERT INTO assistance_requests(id, requester_id, street_id, coverage_area_id, report_id, request_type, description, location_details, contact_number, number_of_people, status, status_note, handled_by, location_sharing_active, location_latitude, location_longitude, location_updated_at, created_at, updated_at, resolved_at)
    VALUES (90, 42, 55, 7, 80, 'supplies', 'Saved request', 'Test corner', '09170000000', 2, 'open', NULL, NULL, 0, NULL, NULL, NULL, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z', NULL)
  `).run();
  sqlite.prepare(`
    INSERT INTO notifications(id, user_id, admin_only, type, title, description, page, entity_id, created_at, read_at)
    VALUES (65, 42, 0, 'test', 'Saved notification', 'Migration check', NULL, 80, '2026-01-02T00:00:00.000Z', NULL)
  `).run();
  sqlite.prepare(`
    INSERT INTO photos(entity_type, entity_id, owner_id, filename, mime_type, data, created_at)
    VALUES ('report', 80, 42, 'legacy.png', 'image/png', ?, '2026-01-02T00:00:00.000Z')
  `).run(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  sqlite.prepare("INSERT INTO app_metadata(key, value) VALUES ('next_id', '100'), ('state_initialized', '1')").run();
  sqlite.close();

  const migrate = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "migrate-sqlite-to-mongodb.js")], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env,
      MONGODB_URI: uri,
      FLOODFLOW_DB_PATH: databasePath,
    },
    encoding: "utf8",
  });
  assert.equal(migrate.status, 0, migrate.stderr || migrate.stdout);
  assert.match(migrate.stdout, /PASSED: SQLite and MongoDB match/);

  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();
  assert.equal(await db.collection("users").countDocuments(), 1);
  assert.equal(await db.collection("streets").countDocuments(), 1);
  assert.equal(await db.collection("reports").countDocuments(), 1);
  assert.equal(await db.collection("photos").countDocuments(), 1);
  const street = await db.collection("streets").findOne({ _id: 55 });
  assert.equal(street.name, "Legacy Test Street");
  assert.equal(street.locations[0].way_id, 550);
  const photo = await db.collection("photos").findOne({ filename: "legacy.png" });
  assert.equal(photo.mime_type, "image/png");
  assert.ok(photo.data);
  const nextId = await db.collection("app_metadata").findOne({ _id: "next_id" });
  assert.equal(nextId.value, "100");
  await client.close();
});
