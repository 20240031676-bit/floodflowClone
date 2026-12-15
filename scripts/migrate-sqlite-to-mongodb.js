#!/usr/bin/env node
/**
 * One-time FloodFlow SQLite → MongoDB migration.
 *
 * Usage:
 *   node scripts/migrate-sqlite-to-mongodb.js --dry-run
 *   node scripts/migrate-sqlite-to-mongodb.js
 *   node scripts/migrate-sqlite-to-mongodb.js --verify-only
 *   node scripts/migrate-sqlite-to-mongodb.js --drop   (dev: drop target collections first)
 *
 * Requires MONGODB_URI (except --dry-run). Optional FLOODFLOW_DB_PATH.
 * Stop the app (or copy the DB) before a final production migrate so WAL is quiet.
 */

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { MongoClient, Binary } = require("mongodb");

const ROOT = path.join(__dirname, "..");
const DEFAULT_DB_PATH = path.join(ROOT, "data", "floodflow.sqlite");
const BATCH_SIZE = 500;
const ENTITY_COLLECTIONS = [
  "coverage_areas",
  "users",
  "coverage_area_suggestions",
  "streets",
  "reports",
  "advisories",
  "assistance_requests",
  "notifications",
  "photos",
];

function loadEnvFile() {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function parseArgs(argv) {
  const flags = new Set(argv.filter((arg) => arg.startsWith("--")));
  const unknown = [...flags].filter((flag) => !["--dry-run", "--verify-only", "--drop", "--help", "-h"].includes(flag));
  if (unknown.length) {
    throw new Error(`Unknown flag(s): ${unknown.join(", ")}. Use --help.`);
  }
  return {
    dryRun: flags.has("--dry-run"),
    verifyOnly: flags.has("--verify-only"),
    drop: flags.has("--drop"),
    help: flags.has("--help") || flags.has("-h"),
  };
}

function usage() {
  console.log(`Usage: node scripts/migrate-sqlite-to-mongodb.js [options]

Options:
  --dry-run       Print SQLite counts and planned work; write nothing
  --verify-only   Compare existing MongoDB data to SQLite; write nothing
  --drop          Drop target Mongo collections before import (dev only)
  --help, -h      Show this help

Env:
  MONGODB_URI         MongoDB connection string (required except --dry-run)
  FLOODFLOW_DB_PATH   SQLite file (default: data/floodflow.sqlite)
`);
}

function bool(value) {
  return Boolean(value);
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  return JSON.parse(value);
}

function tableExists(database, name) {
  return Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function openSqlite(databasePath) {
  if (!fs.existsSync(databasePath)) {
    throw new Error(`SQLite database not found: ${databasePath}`);
  }
  return new DatabaseSync(databasePath, { readOnly: true });
}

function databaseNameFromUri(uri) {
  try {
    const parsed = new URL(uri);
    const name = parsed.pathname.replace(/^\//, "").split("/")[0];
    return name || "floodflow";
  } catch {
    return "floodflow";
  }
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function bulkUpsert(collection, docs) {
  if (!docs.length) return { upserted: 0, modified: 0 };
  let upserted = 0;
  let modified = 0;
  for (const batch of chunk(docs, BATCH_SIZE)) {
    const result = await collection.bulkWrite(
      batch.map((doc) => ({
        replaceOne: {
          filter: { _id: doc._id },
          replacement: doc,
          upsert: true,
        },
      })),
      { ordered: false },
    );
    upserted += result.upsertedCount || 0;
    modified += result.modifiedCount || 0;
  }
  return { upserted, modified };
}

function toBinary(data) {
  if (data == null) return null;
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return new Binary(buffer);
}

function binaryByteLength(value) {
  if (value == null) return 0;
  if (Buffer.isBuffer(value)) return value.length;
  if (value instanceof Binary) return value.length();
  if (value.buffer) return Buffer.from(value.buffer).length;
  return Buffer.from(value).length;
}

function readSqliteSnapshot(database) {
  const missing = [];
  for (const name of [
    "coverage_areas",
    "users",
    "coverage_area_suggestions",
    "streets",
    "street_locations",
    "street_connections",
    "reports",
    "advisories",
    "assistance_requests",
    "notifications",
    "photos",
    "app_metadata",
  ]) {
    if (!tableExists(database, name)) missing.push(name);
  }
  if (missing.length) {
    throw new Error(`SQLite is missing required table(s): ${missing.join(", ")}`);
  }

  const coverageAreas = database.prepare("SELECT * FROM coverage_areas ORDER BY id").all().map((row) => ({
    _id: Number(row.id),
    id: Number(row.id),
    name: row.name,
    barangay: row.barangay,
    city: row.city,
    district: row.district,
    is_coastal_riverfront: bool(row.is_coastal_riverfront),
    description: row.description ?? null,
    is_active: bool(row.is_active),
    created_at: row.created_at,
  }));

  const users = database.prepare("SELECT * FROM users ORDER BY id").all().map((row) => ({
    _id: Number(row.id),
    id: Number(row.id),
    name: row.name,
    email: row.email,
    password: row.password,
    role: row.role,
    coverage_area_id: row.coverage_area_id == null ? null : Number(row.coverage_area_id),
    profile_completed: bool(row.profile_completed),
    age: row.age ?? null,
    sex: row.sex ?? null,
    sex_other: row.sex_other ?? null,
    barangay: row.barangay ?? null,
    city: row.city ?? null,
    address: row.address ?? null,
    prescribed_medications: row.prescribed_medications ?? null,
    profile_description: row.profile_description ?? null,
    created_at: row.created_at,
    email_verified: row.email_verified == null ? true : bool(row.email_verified),
    email_verification_token: row.email_verification_token ?? null,
    email_verification_expires_at: row.email_verification_expires_at ?? null,
  }));

  const suggestions = database.prepare("SELECT * FROM coverage_area_suggestions ORDER BY id").all().map((row) => ({
    _id: Number(row.id),
    id: Number(row.id),
    name: row.name,
    barangay: row.barangay,
    city: row.city,
    district: row.district,
    description: row.description ?? null,
    status: row.status,
    submitted_by: row.submitted_by == null ? null : Number(row.submitted_by),
    submitted_at: row.submitted_at,
    reviewed_by: row.reviewed_by == null ? null : Number(row.reviewed_by),
    reviewed_at: row.reviewed_at ?? null,
    review_note: row.review_note ?? null,
    approved_area_id: row.approved_area_id == null ? null : Number(row.approved_area_id),
  }));

  const locationsByStreet = new Map();
  for (const row of database.prepare(
    "SELECT street_id, way_id, latitude, longitude FROM street_locations ORDER BY street_id, position",
  ).all()) {
    const streetId = Number(row.street_id);
    if (!locationsByStreet.has(streetId)) locationsByStreet.set(streetId, []);
    locationsByStreet.get(streetId).push({
      way_id: row.way_id,
      latitude: row.latitude,
      longitude: row.longitude,
    });
  }

  const connectionsByStreet = new Map();
  for (const row of database.prepare(
    "SELECT street_id, connected_street_id FROM street_connections ORDER BY street_id, connected_street_id",
  ).all()) {
    const streetId = Number(row.street_id);
    if (!connectionsByStreet.has(streetId)) connectionsByStreet.set(streetId, []);
    connectionsByStreet.get(streetId).push(Number(row.connected_street_id));
  }

  const streets = database.prepare("SELECT * FROM streets ORDER BY id").all().map((row) => {
    const id = Number(row.id);
    return {
      _id: id,
      id,
      name: row.name,
      coverage_area_id: row.coverage_area_id == null ? null : Number(row.coverage_area_id),
      latitude: row.latitude ?? null,
      longitude: row.longitude ?? null,
      segment_count: row.segment_count || 1,
      highway_types: parseJson(row.highway_types_json, []),
      way_ids: parseJson(row.way_ids_json, []),
      locations: locationsByStreet.get(id) || [],
      connected_street_ids: connectionsByStreet.get(id) || [],
      address: parseJson(row.address_json, {}),
      attributes: parseJson(row.attributes_json, {}),
      osm_source: row.osm_source ?? null,
      catalog_id: row.catalog_id == null ? null : Number(row.catalog_id),
      is_active: bool(row.is_active),
      created_at: row.created_at,
    };
  });

  const reports = database.prepare("SELECT * FROM reports ORDER BY id").all().map((row) => ({
    _id: Number(row.id),
    id: Number(row.id),
    street_id: Number(row.street_id),
    reporter_id: row.reporter_id == null ? null : Number(row.reporter_id),
    severity: row.severity,
    description: row.description ?? null,
    location_details: row.location_details ?? null,
    observed_at: row.observed_at,
    expires_at: row.expires_at,
    is_active: bool(row.is_active),
    status: row.status,
    verified_by: row.verified_by == null ? null : Number(row.verified_by),
    verified_at: row.verified_at ?? null,
    verification_reason: row.verification_reason ?? null,
    resolved_at: row.resolved_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));

  const advisories = database.prepare("SELECT * FROM advisories ORDER BY id").all().map((row) => ({
    _id: Number(row.id),
    id: Number(row.id),
    title: row.title,
    message: row.message,
    advisory_type: row.advisory_type,
    level: row.level,
    coverage_area_id: row.coverage_area_id == null ? null : Number(row.coverage_area_id),
    created_by: row.created_by == null ? null : Number(row.created_by),
    starts_at: row.starts_at,
    expires_at: row.expires_at,
    is_active: bool(row.is_active),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));

  const assistanceRequests = database.prepare("SELECT * FROM assistance_requests ORDER BY id").all().map((row) => ({
    _id: Number(row.id),
    id: Number(row.id),
    requester_id: row.requester_id == null ? null : Number(row.requester_id),
    street_id: Number(row.street_id),
    coverage_area_id: row.coverage_area_id == null ? null : Number(row.coverage_area_id),
    report_id: row.report_id == null ? null : Number(row.report_id),
    request_type: row.request_type,
    description: row.description,
    location_details: row.location_details ?? null,
    contact_number: row.contact_number,
    number_of_people: row.number_of_people,
    status: row.status,
    status_note: row.status_note ?? null,
    handled_by: row.handled_by == null ? null : Number(row.handled_by),
    location_sharing_active: bool(row.location_sharing_active),
    location_latitude: row.location_latitude ?? null,
    location_longitude: row.location_longitude ?? null,
    location_updated_at: row.location_updated_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    resolved_at: row.resolved_at ?? null,
  }));

  const notifications = database.prepare("SELECT * FROM notifications ORDER BY id").all().map((row) => ({
    _id: Number(row.id),
    id: Number(row.id),
    user_id: row.user_id == null ? null : Number(row.user_id),
    admin_only: bool(row.admin_only),
    type: row.type,
    title: row.title,
    description: row.description,
    page: row.page ?? null,
    entity_id: row.entity_id == null ? null : Number(row.entity_id),
    created_at: row.created_at,
    read_at: row.read_at ?? null,
  }));

  const photos = database.prepare("SELECT * FROM photos ORDER BY id").all().map((row) => {
    const id = Number(row.id);
    const data = toBinary(row.data);
    return {
      _id: id,
      id,
      entity_type: row.entity_type,
      entity_id: Number(row.entity_id),
      owner_id: row.owner_id == null ? null : Number(row.owner_id),
      filename: row.filename,
      mime_type: row.mime_type,
      data,
      created_at: row.created_at,
    };
  });

  const metadataRows = database.prepare("SELECT key, value FROM app_metadata").all();
  const metadata = Object.fromEntries(metadataRows.map((row) => [row.key, String(row.value)]));
  const maxPhotoId = photos.reduce((max, photo) => Math.max(max, photo.id), 0);

  const sqliteLocationCount = database.prepare("SELECT COUNT(*) AS c FROM street_locations").get().c;
  const sqliteConnectionCount = database.prepare("SELECT COUNT(*) AS c FROM street_connections").get().c;
  const sqlitePhotoBytes = database.prepare("SELECT COALESCE(SUM(length(data)), 0) AS b FROM photos").get().b;

  return {
    coverage_areas: coverageAreas,
    users,
    coverage_area_suggestions: suggestions,
    streets,
    reports,
    advisories,
    assistance_requests: assistanceRequests,
    notifications,
    photos,
    app_metadata: [
      { _id: "next_id", value: String(metadata.next_id ?? "100") },
      { _id: "state_initialized", value: String(metadata.state_initialized ?? "1") },
      { _id: "photo_id", value: String(maxPhotoId) },
    ],
    stats: {
      locationCount: Number(sqliteLocationCount),
      connectionCount: Number(sqliteConnectionCount),
      photoBytes: Number(sqlitePhotoBytes),
      nextId: String(metadata.next_id ?? ""),
      maxPhotoId,
    },
  };
}

function idRange(docs) {
  if (!docs.length) return { min: null, max: null };
  let min = Number(docs[0].id ?? docs[0]._id);
  let max = min;
  for (const doc of docs) {
    const id = Number(doc.id ?? doc._id);
    if (id < min) min = id;
    if (id > max) max = id;
  }
  return { min, max };
}

function printPlan(snapshot, databasePath) {
  console.log(`SQLite source: ${databasePath}`);
  console.log("");
  console.log("Planned documents:");
  console.log("Collection                      Count    Min ID    Max ID");
  console.log("-".repeat(62));
  for (const name of ENTITY_COLLECTIONS) {
    const docs = snapshot[name];
    const range = idRange(docs);
    console.log(
      `${name.padEnd(30)} ${String(docs.length).padStart(6)}  ${String(range.min ?? "-").padStart(7)}  ${String(range.max ?? "-").padStart(7)}`,
    );
  }
  console.log(
    `${"app_metadata".padEnd(30)} ${String(snapshot.app_metadata.length).padStart(6)}  ${"-".padStart(7)}  ${"-".padStart(7)}`,
  );
  console.log("-".repeat(62));
  console.log(`Embedded street_locations rows: ${snapshot.stats.locationCount}`);
  console.log(`Embedded street_connections rows: ${snapshot.stats.connectionCount}`);
  console.log(`Photo payload bytes: ${snapshot.stats.photoBytes}`);
  console.log(`next_id: ${snapshot.stats.nextId || "(missing)"}`);
  console.log(`photo_id counter seed: ${snapshot.stats.maxPhotoId}`);
}

function pickSamples(items, count) {
  if (!items.length) return [];
  const step = Math.max(1, Math.floor(items.length / count));
  const samples = [];
  for (let i = 0; i < items.length && samples.length < count; i += step) samples.push(items[i]);
  return samples;
}

async function readMongoStats(db) {
  const stats = {};
  for (const name of ENTITY_COLLECTIONS) {
    const docs = await db.collection(name).find({}, { projection: name === "photos" ? { data: 0 } : undefined }).toArray();
    const range = idRange(docs);
    stats[name] = { count: docs.length, min: range.min, max: range.max, docs };
  }

  const streetAgg = await db.collection("streets").aggregate([
    {
      $group: {
        _id: null,
        locations: { $sum: { $size: { $ifNull: ["$locations", []] } } },
        connections: { $sum: { $size: { $ifNull: ["$connected_street_ids", []] } } },
      },
    },
  ]).toArray();

  const photoByteAgg = await db.collection("photos").aggregate([
    {
      $project: {
        bytes: {
          $cond: [
            { $eq: [{ $type: "$data" }, "binData"] },
            { $binarySize: "$data" },
            0,
          ],
        },
      },
    },
    { $group: { _id: null, total: { $sum: "$bytes" } } },
  ]).toArray();

  const metadata = Object.fromEntries(
    (await db.collection("app_metadata").find({}).toArray()).map((row) => [row._id, String(row.value)]),
  );

  return {
    collections: stats,
    locationCount: streetAgg[0]?.locations || 0,
    connectionCount: streetAgg[0]?.connections || 0,
    photoBytes: photoByteAgg[0]?.total || 0,
    nextId: metadata.next_id ?? "",
    photoId: metadata.photo_id ?? "",
    stateInitialized: metadata.state_initialized ?? "",
  };
}

function compare(label, expected, actual, mismatches) {
  const ok = expected === actual;
  const mark = ok ? "OK" : "MISMATCH";
  console.log(`${mark.padEnd(10)} ${label.padEnd(40)} expected=${expected} actual=${actual}`);
  if (!ok) mismatches.push({ label, expected, actual });
}

async function verify(snapshot, db) {
  console.log("\nVerification report");
  console.log("=".repeat(72));
  const mongo = await readMongoStats(db);
  const mismatches = [];

  for (const name of ENTITY_COLLECTIONS) {
    const expected = snapshot[name];
    const actual = mongo.collections[name];
    const expectedRange = idRange(expected);
    compare(`${name}.count`, expected.length, actual.count, mismatches);
    compare(`${name}.min_id`, expectedRange.min, actual.min, mismatches);
    compare(`${name}.max_id`, expectedRange.max, actual.max, mismatches);
  }

  compare("streets.embedded_locations", snapshot.stats.locationCount, mongo.locationCount, mismatches);
  compare("streets.embedded_connections", snapshot.stats.connectionCount, mongo.connectionCount, mismatches);
  compare("photos.total_bytes", snapshot.stats.photoBytes, mongo.photoBytes, mismatches);
  compare("app_metadata.next_id", snapshot.stats.nextId, mongo.nextId, mismatches);
  compare("app_metadata.photo_id", String(snapshot.stats.maxPhotoId), mongo.photoId, mismatches);
  compare("app_metadata.state_initialized", "1", mongo.stateInitialized || "1", mismatches);

  console.log("\nSpot samples");
  console.log("-".repeat(72));
  for (const user of pickSamples(snapshot.users, 3)) {
    const found = await db.collection("users").findOne({ _id: user._id }, { projection: { email: 1, password: 1 } });
    compare(`user[${user._id}].email`, user.email, found?.email ?? null, mismatches);
    compare(`user[${user._id}].password`, user.password, found?.password ?? null, mismatches);
  }
  for (const street of pickSamples(snapshot.streets, 3)) {
    const found = await db.collection("streets").findOne(
      { _id: street._id },
      { projection: { name: 1, locations: 1, connected_street_ids: 1 } },
    );
    compare(`street[${street._id}].name`, street.name, found?.name ?? null, mismatches);
    compare(
      `street[${street._id}].locations`,
      street.locations.length,
      found?.locations?.length ?? null,
      mismatches,
    );
  }
  if (snapshot.photos.length) {
    const photo = snapshot.photos[0];
    const found = await db.collection("photos").findOne({ _id: photo._id });
    compare(`photo[${photo._id}].mime_type`, photo.mime_type, found?.mime_type ?? null, mismatches);
    compare(
      `photo[${photo._id}].bytes`,
      binaryByteLength(photo.data),
      binaryByteLength(found?.data),
      mismatches,
    );
  } else {
    console.log("(no photos to spot-check)");
  }

  console.log("=".repeat(72));
  if (mismatches.length) {
    console.error(`\nFAILED: ${mismatches.length} mismatch(es). Do not cut over.`);
    return false;
  }
  console.log("\nPASSED: SQLite and MongoDB match.");
  return true;
}

async function dropCollections(db) {
  for (const name of [...ENTITY_COLLECTIONS, "app_metadata"]) {
    await db.collection(name).drop().catch((error) => {
      if (error?.codeName !== "NamespaceNotFound") throw error;
    });
  }
}

async function importSnapshot(snapshot, db) {
  const writes = {
    coverage_areas: snapshot.coverage_areas,
    users: snapshot.users,
    coverage_area_suggestions: snapshot.coverage_area_suggestions,
    streets: snapshot.streets,
    reports: snapshot.reports,
    advisories: snapshot.advisories,
    assistance_requests: snapshot.assistance_requests,
    notifications: snapshot.notifications,
    photos: snapshot.photos,
    app_metadata: snapshot.app_metadata,
  };

  for (const [name, docs] of Object.entries(writes)) {
    process.stdout.write(`Writing ${name} (${docs.length})... `);
    const result = await bulkUpsert(db.collection(name), docs);
    console.log(`upserted=${result.upserted} modified=${result.modified}`);
  }
}

async function main() {
  loadEnvFile();
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  if (options.dryRun && options.verifyOnly) {
    throw new Error("Use only one of --dry-run or --verify-only.");
  }
  if (options.drop && (options.dryRun || options.verifyOnly)) {
    throw new Error("--drop cannot be combined with --dry-run or --verify-only.");
  }

  const databasePath = path.resolve(process.env.FLOODFLOW_DB_PATH || DEFAULT_DB_PATH);
  const mongoUri = String(process.env.MONGODB_URI || "").trim();

  console.log("FloodFlow SQLite → MongoDB migration");
  console.log(`Mode: ${options.dryRun ? "dry-run" : options.verifyOnly ? "verify-only" : options.drop ? "import (--drop)" : "import (upsert)"}`);

  const sqlite = openSqlite(databasePath);
  let snapshot;
  try {
    snapshot = readSqliteSnapshot(sqlite);
  } finally {
    sqlite.close();
  }

  printPlan(snapshot, databasePath);

  if (options.dryRun) {
    console.log("\nDry run complete. No MongoDB writes performed.");
    return;
  }

  if (!mongoUri) {
    throw new Error("MONGODB_URI is required for import and --verify-only. Set it in .env or the environment.");
  }
  if (!/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
    throw new Error("MONGODB_URI must start with mongodb:// or mongodb+srv://");
  }

  const client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 15000,
    connectTimeoutMS: 15000,
  });
  await client.connect();
  const dbName = databaseNameFromUri(mongoUri);
  const db = client.db(dbName);
  console.log(`\nMongoDB database: ${dbName}`);

  try {
    if (options.verifyOnly) {
      const ok = await verify(snapshot, db);
      if (!ok) process.exitCode = 1;
      return;
    }

    if (options.drop) {
      console.log("Dropping target collections...");
      await dropCollections(db);
    }

    await importSnapshot(snapshot, db);
    const ok = await verify(snapshot, db);
    if (!ok) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(`\nMigration failed: ${error.message}`);
  process.exitCode = 1;
});
