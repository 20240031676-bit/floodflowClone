const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const defaultStreets = require("./default-streets");

const databasePath = process.env.FLOODFLOW_DB_PATH || path.join(__dirname, "..", "..", "data", "floodflow.sqlite");
fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });

const database = new DatabaseSync(databasePath);
database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
database.exec(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
for (const [column, definition] of [
  ["email_verified", "INTEGER NOT NULL DEFAULT 1"],
  ["email_verification_token", "TEXT"],
  ["email_verification_expires_at", "TEXT"],
]) {
  const columns = database.prepare("PRAGMA table_info(users)").all();
  if (!columns.some((item) => item.name === column)) database.exec(`ALTER TABLE users ADD COLUMN ${column} ${definition}`);
}

function tableExists(name) {
  return Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function json(value, fallback = {}) {
  if (value === null || value === undefined) return fallback;
  return JSON.stringify(value);
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  return JSON.parse(value);
}

function boolean(value) {
  return value ? 1 : 0;
}

function nullableId(value, validIds) {
  if (value === null || value === undefined) return null;
  const id = Number(value);
  return validIds.has(id) ? id : null;
}

function saveRows(table, rows, upsert, toParameters) {
  const ids = new Set(rows.map((row) => Number(row.id)));
  for (const row of rows) upsert.run(...toParameters(row));
  return () => {
    const remove = database.prepare(`DELETE FROM ${table} WHERE id = ?`);
    for (const row of database.prepare(`SELECT id FROM ${table}`).all()) {
      if (!ids.has(Number(row.id))) remove.run(row.id);
    }
  };
}

const statements = {
  coverageAreas: database.prepare(`
    INSERT INTO coverage_areas(id, name, barangay, city, district, is_coastal_riverfront, description, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, barangay=excluded.barangay, city=excluded.city,
      district=excluded.district, is_coastal_riverfront=excluded.is_coastal_riverfront,
      description=excluded.description, is_active=excluded.is_active, created_at=excluded.created_at
  `),
  users: database.prepare(`
    INSERT INTO users(id, name, email, password, role, coverage_area_id, profile_completed, age, sex, sex_other,
      barangay, city, address, prescribed_medications, profile_description, created_at, email_verified,
      email_verification_token, email_verification_expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, email=excluded.email, password=excluded.password,
      role=excluded.role, coverage_area_id=excluded.coverage_area_id, profile_completed=excluded.profile_completed,
      age=excluded.age, sex=excluded.sex, sex_other=excluded.sex_other, barangay=excluded.barangay,
      city=excluded.city, address=excluded.address, prescribed_medications=excluded.prescribed_medications,
      profile_description=excluded.profile_description, created_at=excluded.created_at,
      email_verified=excluded.email_verified, email_verification_token=excluded.email_verification_token,
      email_verification_expires_at=excluded.email_verification_expires_at
  `),
  suggestions: database.prepare(`
    INSERT INTO coverage_area_suggestions(id, name, barangay, city, district, description, status, submitted_by,
      submitted_at, reviewed_by, reviewed_at, review_note, approved_area_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, barangay=excluded.barangay, city=excluded.city,
      district=excluded.district, description=excluded.description, status=excluded.status,
      submitted_by=excluded.submitted_by, submitted_at=excluded.submitted_at, reviewed_by=excluded.reviewed_by,
      reviewed_at=excluded.reviewed_at, review_note=excluded.review_note, approved_area_id=excluded.approved_area_id
  `),
  streets: database.prepare(`
    INSERT INTO streets(id, name, coverage_area_id, latitude, longitude, segment_count, highway_types_json,
      way_ids_json, address_json, attributes_json, osm_source, catalog_id, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, coverage_area_id=excluded.coverage_area_id,
      latitude=excluded.latitude, longitude=excluded.longitude, segment_count=excluded.segment_count,
      highway_types_json=excluded.highway_types_json, way_ids_json=excluded.way_ids_json,
      address_json=excluded.address_json, attributes_json=excluded.attributes_json,
      osm_source=excluded.osm_source, catalog_id=excluded.catalog_id, is_active=excluded.is_active,
      created_at=excluded.created_at
  `),
  reports: database.prepare(`
    INSERT INTO reports(id, street_id, reporter_id, severity, description, location_details, observed_at,
      expires_at, is_active, status, verified_by, verified_at, verification_reason, resolved_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET street_id=excluded.street_id, reporter_id=excluded.reporter_id,
      severity=excluded.severity, description=excluded.description, location_details=excluded.location_details,
      observed_at=excluded.observed_at, expires_at=excluded.expires_at, is_active=excluded.is_active,
      status=excluded.status, verified_by=excluded.verified_by, verified_at=excluded.verified_at,
      verification_reason=excluded.verification_reason, resolved_at=excluded.resolved_at,
      created_at=excluded.created_at, updated_at=excluded.updated_at
  `),
  advisories: database.prepare(`
    INSERT INTO advisories(id, title, message, advisory_type, level, coverage_area_id, created_by, starts_at,
      expires_at, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, message=excluded.message,
      advisory_type=excluded.advisory_type, level=excluded.level, coverage_area_id=excluded.coverage_area_id,
      created_by=excluded.created_by, starts_at=excluded.starts_at, expires_at=excluded.expires_at,
      is_active=excluded.is_active, created_at=excluded.created_at, updated_at=excluded.updated_at
  `),
  assistance: database.prepare(`
    INSERT INTO assistance_requests(id, requester_id, street_id, coverage_area_id, report_id, request_type,
      description, location_details, contact_number, number_of_people, status, status_note, handled_by,
      location_sharing_active, location_latitude, location_longitude, location_updated_at, created_at,
      updated_at, resolved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET requester_id=excluded.requester_id, street_id=excluded.street_id,
      coverage_area_id=excluded.coverage_area_id, report_id=excluded.report_id, request_type=excluded.request_type,
      description=excluded.description, location_details=excluded.location_details,
      contact_number=excluded.contact_number, number_of_people=excluded.number_of_people, status=excluded.status,
      status_note=excluded.status_note, handled_by=excluded.handled_by,
      location_sharing_active=excluded.location_sharing_active, location_latitude=excluded.location_latitude,
      location_longitude=excluded.location_longitude, location_updated_at=excluded.location_updated_at,
      created_at=excluded.created_at, updated_at=excluded.updated_at, resolved_at=excluded.resolved_at
  `),
  notifications: database.prepare(`
    INSERT INTO notifications(id, user_id, admin_only, type, title, description, page, entity_id, created_at, read_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, admin_only=excluded.admin_only,
      type=excluded.type, title=excluded.title, description=excluded.description, page=excluded.page,
      entity_id=excluded.entity_id, created_at=excluded.created_at, read_at=excluded.read_at
  `),
};

function writeState(state, includeStreets) {
  const timestamp = new Date().toISOString();
  const coverageAreas = state.coverageAreas || [];
  const coverageAreaSuggestions = state.coverageAreaSuggestions || [];
  const users = state.users || [];
  const streets = state.streets || [];
  const reports = state.reports || [];
  const advisories = state.advisories || [];
  const assistanceRequests = state.assistanceRequests || [];
  const notifications = state.notifications || [];
  const areaIds = new Set(coverageAreas.map((row) => Number(row.id)));
  const userIds = new Set(users.map((row) => Number(row.id)));
  const streetIds = new Set(streets.map((row) => Number(row.id)));
  const reportIds = new Set(reports.map((row) => Number(row.id)));

  const cleanupAreas = saveRows("coverage_areas", coverageAreas, statements.coverageAreas, (area) => [
    area.id, area.name, area.barangay, area.city, area.district, boolean(area.is_coastal_riverfront),
    area.description ?? null, boolean(area.is_active), area.created_at || timestamp,
  ]);
  const cleanupUsers = saveRows("users", users, statements.users, (user) => [
    user.id, user.name, user.email, user.password, user.role, nullableId(user.coverage_area_id, areaIds),
    boolean(user.profile_completed), user.age ?? null, user.sex ?? null, user.sex_other ?? null,
    user.barangay ?? null, user.city ?? null, user.address ?? null, user.prescribed_medications ?? null,
    user.profile_description ?? null, user.created_at || timestamp, user.email_verified === false ? 0 : 1,
    user.email_verification_token ?? null, user.email_verification_expires_at ?? null,
  ]);

  if (includeStreets) {
    const cleanupStreets = saveRows("streets", streets, statements.streets, (street) => [
      street.id, street.name, nullableId(street.coverage_area_id, areaIds), street.latitude ?? null,
      street.longitude ?? null, street.segment_count || 1, json(street.highway_types, []),
      json(street.way_ids, []), json(street.address), json(street.attributes), street.osm_source ?? null,
      street.catalog_id ?? null, boolean(street.is_active), street.created_at || timestamp,
    ]);
    database.exec("DELETE FROM street_locations; DELETE FROM street_connections;");
    const insertLocation = database.prepare("INSERT INTO street_locations(street_id, position, way_id, latitude, longitude) VALUES (?, ?, ?, ?, ?)");
    const insertConnection = database.prepare("INSERT OR IGNORE INTO street_connections(street_id, connected_street_id) VALUES (?, ?)");
    streets.forEach((street) => {
      (street.locations || []).forEach((location, position) => insertLocation.run(
        street.id, position, location.way_id, location.latitude, location.longitude,
      ));
      (street.connected_street_ids || []).forEach((connectedId) => {
        const id = Number(connectedId);
        if (id !== Number(street.id) && streetIds.has(id)) insertConnection.run(street.id, id);
      });
    });
    cleanupStreets();
  }

  const cleanupSuggestions = saveRows("coverage_area_suggestions", coverageAreaSuggestions, statements.suggestions, (suggestion) => [
    suggestion.id, suggestion.name, suggestion.barangay, suggestion.city, suggestion.district,
    suggestion.description ?? null, suggestion.status, nullableId(suggestion.submitted_by, userIds),
    suggestion.submitted_at || timestamp, nullableId(suggestion.reviewed_by, userIds), suggestion.reviewed_at ?? null,
    suggestion.review_note ?? null, nullableId(suggestion.approved_area_id, areaIds),
  ]);
  const cleanupReports = saveRows("reports", reports, statements.reports, (report) => [
    report.id, nullableId(report.street_id, streetIds), nullableId(report.reporter_id, userIds),
    report.severity, report.description ?? null, report.location_details ?? null, report.observed_at,
    report.expires_at, boolean(report.is_active), report.status, nullableId(report.verified_by, userIds),
    report.verified_at ?? null, report.verification_reason ?? null, report.resolved_at ?? null,
    report.created_at || timestamp, report.updated_at || timestamp,
  ]);
  const cleanupAdvisories = saveRows("advisories", advisories, statements.advisories, (advisory) => [
    advisory.id, advisory.title, advisory.message, advisory.advisory_type, advisory.level,
    nullableId(advisory.coverage_area_id, areaIds), nullableId(advisory.created_by, userIds),
    advisory.starts_at, advisory.expires_at, boolean(advisory.is_active),
    advisory.created_at || timestamp, advisory.updated_at || timestamp,
  ]);
  const cleanupAssistance = saveRows("assistance_requests", assistanceRequests, statements.assistance, (request) => [
    request.id, nullableId(request.requester_id, userIds), nullableId(request.street_id, streetIds),
    nullableId(request.coverage_area_id, areaIds), nullableId(request.report_id, reportIds),
    request.request_type, request.description, request.location_details ?? null, request.contact_number,
    request.number_of_people, request.status, request.status_note ?? null, nullableId(request.handled_by, userIds),
    boolean(request.location_sharing_active), request.location_latitude ?? null, request.location_longitude ?? null,
    request.location_updated_at ?? null, request.created_at || timestamp, request.updated_at || timestamp, request.resolved_at ?? null,
  ]);
  const cleanupNotifications = saveRows("notifications", notifications, statements.notifications, (notification) => [
    notification.id, nullableId(notification.user_id, userIds), boolean(notification.admin_only),
    notification.type, notification.title, notification.description, notification.page ?? null,
    notification.entity_id ?? null, notification.created_at || timestamp, notification.read_at ?? null,
  ]);

  cleanupNotifications();
  cleanupAssistance();
  cleanupReports();
  cleanupAdvisories();
  cleanupSuggestions();
  cleanupUsers();
  cleanupAreas();
  database.prepare("INSERT INTO app_metadata(key, value) VALUES ('next_id', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(String(state.nextId ?? 100));
  database.prepare("INSERT INTO app_metadata(key, value) VALUES ('state_initialized', '1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
}

function migrateLegacyState() {
  if (!tableExists("app_state") || database.prepare("SELECT 1 FROM app_metadata WHERE key = 'state_initialized'").get()) return;
  const row = database.prepare("SELECT state_json FROM app_state WHERE id = 1").get();
  if (!row) return;

  const state = JSON.parse(row.state_json);
  if (tableExists("street_state")) {
    const streetRow = database.prepare("SELECT streets_json FROM street_state WHERE id = 1").get();
    if (streetRow) state.streets = JSON.parse(streetRow.streets_json);
  }
  const completeState = {
    coverageAreas: state.coverageAreas || [],
    coverageAreaSuggestions: state.coverageAreaSuggestions || [],
    users: state.users || [],
    streets: state.streets?.length
      ? state.streets
      : defaultStreets(require(path.join(__dirname, "..", "..", "data", "cdo-streets.json"))),
    reports: state.reports || [],
    advisories: state.advisories || [],
    assistanceRequests: state.assistanceRequests || [],
    notifications: state.notifications || [],
    nextId: state.nextId ?? 100,
  };
  database.exec("BEGIN IMMEDIATE");
  try {
    writeState(completeState, true);
    database.exec("DROP TABLE app_state");
    if (tableExists("street_state")) database.exec("DROP TABLE street_state");
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

migrateLegacyState();

function hasPersistedState() {
  return Boolean(database.prepare("SELECT 1 FROM app_metadata WHERE key = 'state_initialized' AND value = '1'").get());
}

function loadPersistedState() {
  if (!hasPersistedState()) return null;
  const areas = database.prepare("SELECT * FROM coverage_areas ORDER BY id").all().map((row) => ({
    id: row.id, name: row.name, barangay: row.barangay, city: row.city, district: row.district,
    is_coastal_riverfront: Boolean(row.is_coastal_riverfront), description: row.description,
    is_active: Boolean(row.is_active), created_at: row.created_at,
  }));
  const users = database.prepare("SELECT * FROM users ORDER BY id").all().map((row) => ({
    id: row.id, name: row.name, email: row.email, password: row.password, role: row.role,
    coverage_area_id: row.coverage_area_id, profile_completed: Boolean(row.profile_completed),
    age: row.age, sex: row.sex, sex_other: row.sex_other, barangay: row.barangay, city: row.city,
    address: row.address, prescribed_medications: row.prescribed_medications,
    profile_description: row.profile_description, created_at: row.created_at,
    email_verified: row.email_verified == null ? true : Boolean(row.email_verified),
    email_verification_token: row.email_verification_token ?? null,
    email_verification_expires_at: row.email_verification_expires_at ?? null,
  }));
  const suggestions = database.prepare("SELECT * FROM coverage_area_suggestions ORDER BY id").all().map((row) => ({
    id: row.id, name: row.name, barangay: row.barangay, city: row.city, district: row.district,
    description: row.description, status: row.status, submitted_by: row.submitted_by,
    submitted_at: row.submitted_at, reviewed_by: row.reviewed_by, reviewed_at: row.reviewed_at,
    review_note: row.review_note, approved_area_id: row.approved_area_id,
  }));
  const locationsByStreet = new Map();
  for (const row of database.prepare("SELECT street_id, way_id, latitude, longitude FROM street_locations ORDER BY street_id, position").all()) {
    if (!locationsByStreet.has(row.street_id)) locationsByStreet.set(row.street_id, []);
    locationsByStreet.get(row.street_id).push({ way_id: row.way_id, latitude: row.latitude, longitude: row.longitude });
  }
  const connectionsByStreet = new Map();
  for (const row of database.prepare("SELECT street_id, connected_street_id FROM street_connections ORDER BY street_id, connected_street_id").all()) {
    if (!connectionsByStreet.has(row.street_id)) connectionsByStreet.set(row.street_id, []);
    connectionsByStreet.get(row.street_id).push(row.connected_street_id);
  }
  const streets = database.prepare("SELECT * FROM streets ORDER BY id").all().map((row) => ({
    id: row.id, name: row.name, coverage_area_id: row.coverage_area_id, latitude: row.latitude,
    longitude: row.longitude, segment_count: row.segment_count,
    highway_types: parseJson(row.highway_types_json, []), way_ids: parseJson(row.way_ids_json, []),
    locations: locationsByStreet.get(row.id) || [], connected_street_ids: connectionsByStreet.get(row.id) || [],
    address: parseJson(row.address_json, {}), attributes: parseJson(row.attributes_json, {}),
    osm_source: row.osm_source, catalog_id: row.catalog_id, is_active: Boolean(row.is_active),
    created_at: row.created_at, flood_status: null,
  }));
  const reports = database.prepare("SELECT * FROM reports ORDER BY id").all().map((row) => ({
    id: row.id, street_id: row.street_id, reporter_id: row.reporter_id, severity: row.severity,
    description: row.description, location_details: row.location_details, observed_at: row.observed_at,
    expires_at: row.expires_at, is_active: Boolean(row.is_active), status: row.status,
    verified_by: row.verified_by, verified_at: row.verified_at, verification_reason: row.verification_reason,
    resolved_at: row.resolved_at, created_at: row.created_at, updated_at: row.updated_at,
  }));
  const advisories = database.prepare("SELECT * FROM advisories ORDER BY id").all().map((row) => ({
    id: row.id, title: row.title, message: row.message, advisory_type: row.advisory_type, level: row.level,
    coverage_area_id: row.coverage_area_id, created_by: row.created_by, starts_at: row.starts_at,
    expires_at: row.expires_at, is_active: Boolean(row.is_active), created_at: row.created_at,
    updated_at: row.updated_at,
  }));
  const assistanceRequests = database.prepare("SELECT * FROM assistance_requests ORDER BY id").all().map((row) => ({
    id: row.id, requester_id: row.requester_id, street_id: row.street_id,
    coverage_area_id: row.coverage_area_id, report_id: row.report_id, request_type: row.request_type,
    description: row.description, location_details: row.location_details, contact_number: row.contact_number,
    number_of_people: row.number_of_people, status: row.status, status_note: row.status_note,
    handled_by: row.handled_by, location_sharing_active: Boolean(row.location_sharing_active),
    location_latitude: row.location_latitude, location_longitude: row.location_longitude,
    location_updated_at: row.location_updated_at, created_at: row.created_at,
    updated_at: row.updated_at, resolved_at: row.resolved_at,
  }));
  const notifications = database.prepare("SELECT * FROM notifications ORDER BY id").all().map((row) => ({
    id: row.id, user_id: row.user_id, admin_only: Boolean(row.admin_only), type: row.type, title: row.title,
    description: row.description, page: row.page, entity_id: row.entity_id, created_at: row.created_at,
    read_at: row.read_at,
  }));
  const nextId = Number(database.prepare("SELECT value FROM app_metadata WHERE key = 'next_id'").get()?.value || 100);
  return { coverageAreas: areas, coverageAreaSuggestions: suggestions, users, streets, reports, advisories, assistanceRequests, notifications, nextId };
}

function savePersistedState(state, includeStreets = false) {
  database.exec("BEGIN IMMEDIATE");
  try {
    writeState(state, includeStreets);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

module.exports = { database, hasPersistedState, loadPersistedState, savePersistedState };
