const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");

test("legacy JSON state migrates to relational tables and survives restart", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "floodflow-migration-"));
  const databasePath = path.join(temporaryDirectory, "legacy.sqlite");
  const previousDatabasePath = process.env.FLOODFLOW_DB_PATH;
  const previousDemoSetting = process.env.DISABLE_DEMO_ACCOUNTS;
  process.env.FLOODFLOW_DB_PATH = databasePath;
  delete process.env.DISABLE_DEMO_ACCOUNTS;

  const state = {
    coverageAreas: [{ id: 7, name: "Test Area", barangay: "Test", city: "Cagayan de Oro", district: "first_district", is_coastal_riverfront: false, description: null, is_active: true, created_at: "2026-01-01T00:00:00.000Z" }],
    coverageAreaSuggestions: [{ id: 70, name: "Suggested Area", barangay: "Sample", city: "Cagayan de Oro", district: "first_district", description: null, status: "pending", submitted_by: 42, submitted_at: "2026-01-02T00:00:00.000Z", reviewed_by: null, reviewed_at: null, review_note: null, approved_area_id: null }],
    users: [{ id: 42, name: "Test Reporter", email: "reporter@example.test", password: "legacy-password", role: "civilian", coverage_area_id: 7, profile_completed: true, created_at: "2026-01-01T00:00:00.000Z" }],
    streets: [],
    reports: [{ id: 80, street_id: 55, reporter_id: 42, severity: "moderate", description: "Saved report", location_details: null, observed_at: "2026-01-02T00:00:00.000Z", expires_at: "2026-01-02T06:00:00.000Z", is_active: true, status: "pending", verified_by: null, verified_at: null, verification_reason: null, resolved_at: null, created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z" }],
    advisories: [{ id: 60, title: "Test Advisory", message: "Saved advisory", advisory_type: "general", level: "info", coverage_area_id: 7, created_by: 42, starts_at: "2026-01-02T00:00:00.000Z", expires_at: "2026-01-03T00:00:00.000Z", is_active: true, created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z" }],
    assistanceRequests: [{ id: 90, requester_id: 42, street_id: 55, coverage_area_id: 7, report_id: 80, request_type: "supplies", description: "Saved request", location_details: "Test corner", contact_number: "09170000000", number_of_people: 2, status: "open", status_note: null, handled_by: null, location_sharing_active: false, location_latitude: null, location_longitude: null, location_updated_at: null, created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z", resolved_at: null }],
    notifications: [{ id: 65, user_id: 42, admin_only: false, type: "test", title: "Saved notification", description: "Migration check", page: null, entity_id: 80, created_at: "2026-01-02T00:00:00.000Z", read_at: null }],
    nextId: 100,
  };
  const legacyStreet = {
    id: 55, name: "Legacy Test Street", coverage_area_id: 7, latitude: 8.48, longitude: 124.64,
    segment_count: 1, highway_types: ["residential"], way_ids: [550], locations: [{ way_id: 550, latitude: 8.48, longitude: 124.64 }],
    connected_street_ids: [], address: { city: "Cagayan de Oro", country: "Philippines", tags: {} },
    attributes: {}, osm_source: "OpenStreetMap", catalog_id: 100000055, is_active: true,
    created_at: "2026-01-01T00:00:00.000Z",
  };
  const legacyDatabase = new DatabaseSync(databasePath);
  legacyDatabase.exec(`
    CREATE TABLE app_state (id INTEGER PRIMARY KEY CHECK (id = 1), state_json TEXT NOT NULL);
    CREATE TABLE street_state (id INTEGER PRIMARY KEY CHECK (id = 1), streets_json TEXT NOT NULL);
    CREATE TABLE photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL,
      owner_id INTEGER NOT NULL, filename TEXT NOT NULL, mime_type TEXT NOT NULL, data BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  legacyDatabase.prepare("INSERT INTO app_state(id, state_json) VALUES (1, ?)").run(JSON.stringify(state));
  legacyDatabase.prepare("INSERT INTO street_state(id, streets_json) VALUES (1, ?)").run(JSON.stringify([legacyStreet]));
  legacyDatabase.prepare("INSERT INTO photos(entity_type, entity_id, owner_id, filename, mime_type, data, created_at) VALUES ('report', 80, 42, 'legacy.png', 'image/png', ?, '2026-01-02T00:00:00.000Z')").run(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  legacyDatabase.close();

  let databaseModule;
  const servers = [];
  async function startServer() {
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../src/database")];
    const app = require("../server");
    databaseModule = require("../src/database");
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${server.address().port}`;
  }
  t.after(async () => {
    await Promise.all(servers.filter((server) => server.listening).map((server) => new Promise((resolve) => server.close(resolve))));
    if (databaseModule?.database.isOpen) databaseModule.database.close();
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../src/database")];
    if (previousDatabasePath === undefined) delete process.env.FLOODFLOW_DB_PATH;
    else process.env.FLOODFLOW_DB_PATH = previousDatabasePath;
    if (previousDemoSetting === undefined) delete process.env.DISABLE_DEMO_ACCOUNTS;
    else process.env.DISABLE_DEMO_ACCOUNTS = previousDemoSetting;
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  let baseUrl = await startServer();
  const firstLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "reporter@example.test", password: "legacy-password" }),
  });
  assert.equal(firstLogin.status, 200);
  const session = await firstLogin.json();
  const authHeaders = { Authorization: `Bearer ${session.token}` };
  const streetResponse = await fetch(`${baseUrl}/api/streets/55`, { headers: authHeaders });
  assert.equal(streetResponse.status, 200);
  assert.equal((await streetResponse.json()).name, "Legacy Test Street");
  const assistanceResponse = await fetch(`${baseUrl}/api/assistance-requests/90`, { headers: authHeaders });
  assert.equal(assistanceResponse.status, 200);
  assert.equal((await assistanceResponse.json()).report_id, 80);

  const normalized = new DatabaseSync(databasePath);
  assert.equal(normalized.prepare("SELECT COUNT(*) AS count FROM reports WHERE street_id = 55 AND reporter_id = 42").get().count, 1);
  assert.equal(normalized.prepare("SELECT COUNT(*) AS count FROM advisories WHERE id = 60 AND created_by = 42").get().count, 1);
  assert.equal(normalized.prepare("SELECT COUNT(*) AS count FROM coverage_area_suggestions WHERE id = 70 AND submitted_by = 42").get().count, 1);
  assert.equal(normalized.prepare("SELECT COUNT(*) AS count FROM notifications WHERE id = 65 AND user_id = 42").get().count, 1);
  assert.equal(normalized.prepare("SELECT COUNT(*) AS count FROM photos WHERE entity_id = 80 AND filename = 'legacy.png'").get().count, 1);
  assert.equal(normalized.prepare("SELECT way_id FROM street_locations WHERE street_id = 55").get().way_id, 550);
  assert.equal(normalized.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_state'").get(), undefined);
  assert.deepEqual(normalized.prepare("PRAGMA foreign_key_check").all(), []);
  normalized.close();

  await new Promise((resolve) => servers[0].close(resolve));
  databaseModule.database.close();
  baseUrl = await startServer();
  const secondLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "reporter@example.test", password: "legacy-password" }),
  });
  assert.equal(secondLogin.status, 200);
  const secondSession = await secondLogin.json();
  const persistedReport = await fetch(`${baseUrl}/api/reports/80`, {
    headers: { Authorization: `Bearer ${secondSession.token}` },
  });
  assert.equal(persistedReport.status, 200);
  assert.equal((await persistedReport.json()).street_details.name, "Legacy Test Street");
});

test("legacy state without a street snapshot keeps reports linked to the bundled street catalog", (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "floodflow-street-migration-"));
  const databasePath = path.join(temporaryDirectory, "legacy.sqlite");
  const previousDatabasePath = process.env.FLOODFLOW_DB_PATH;
  process.env.FLOODFLOW_DB_PATH = databasePath;
  let migratedDatabase;
  t.after(() => {
    if (migratedDatabase?.isOpen) migratedDatabase.close();
    delete require.cache[require.resolve("../src/database")];
    if (previousDatabasePath === undefined) delete process.env.FLOODFLOW_DB_PATH;
    else process.env.FLOODFLOW_DB_PATH = previousDatabasePath;
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  const legacyDatabase = new DatabaseSync(databasePath);
  legacyDatabase.exec("CREATE TABLE app_state (id INTEGER PRIMARY KEY CHECK (id = 1), state_json TEXT NOT NULL)");
  legacyDatabase.prepare("INSERT INTO app_state(id, state_json) VALUES (1, ?)").run(JSON.stringify({
    coverageAreas: [],
    coverageAreaSuggestions: [],
    users: [],
    reports: [{ id: 8, street_id: 1, reporter_id: null, severity: "low", description: null, observed_at: "2026-01-02T00:00:00.000Z", expires_at: "2026-01-02T06:00:00.000Z", is_active: true, status: "pending", verified_by: null, verified_at: null, verification_reason: null, resolved_at: null, created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z" }],
    advisories: [],
    assistanceRequests: [],
    notifications: [],
    nextId: 100,
  }));
  legacyDatabase.close();

  delete require.cache[require.resolve("../src/database")];
  migratedDatabase = require("../src/database").database;
  const database = migratedDatabase;
  assert.equal(database.prepare("SELECT name FROM streets WHERE id = 1").get().name, "Villarin Street");
  assert.equal(database.prepare("SELECT street_id FROM reports WHERE id = 8").get().street_id, 1);
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
  database.close();
});
