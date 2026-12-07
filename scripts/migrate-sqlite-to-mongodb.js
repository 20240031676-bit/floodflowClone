/* eslint-disable no-console */
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { MongoClient } = require("mongodb");

const sourcePath = path.resolve(process.env.FLOODFLOW_DB_PATH || path.join(__dirname, "..", "data", "floodflow.sqlite"));
const uri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DATABASE || "floodflow";
const collections = ["coverage_areas", "users", "coverage_area_suggestions", "streets", "street_locations", "street_connections", "reports", "advisories", "assistance_requests", "notifications", "photos"];

function rows(database, table) {
  return database.prepare(`SELECT * FROM ${table}`).all().map((row) => ({
    ...row,
    _legacy_id: row.id,
    ...(table === "photos" && row.data && !Buffer.isBuffer(row.data) ? { data: Buffer.from(row.data) } : {}),
  }));
}

async function main() {
  if (!uri) throw new Error("MONGODB_URI is required. Set it to the target MongoDB connection string.");
  if (!fs.existsSync(sourcePath)) throw new Error(`SQLite source database was not found: ${sourcePath}`);
  const sqlite = new DatabaseSync(sourcePath, { readOnly: true });
  const source = Object.fromEntries(collections.map((table) => [table, rows(sqlite, table)]));
  const metadata = sqlite.prepare("SELECT key, value FROM app_metadata").all();
  sqlite.close();
  const client = new MongoClient(uri, { appName: "FloodFlow SQLite migration" });
  await client.connect();
  try {
    const database = client.db(databaseName);
    const targetCounts = {};
    for (const name of collections) {
      const collection = database.collection(name);
      const operations = source[name].map((document) => ({ replaceOne: { filter: { _legacy_id: document._legacy_id }, replacement: document, upsert: true } }));
      if (operations.length) await collection.bulkWrite(operations, { ordered: true });
      targetCounts[name] = await collection.countDocuments();
    }
    if (metadata.length) await database.collection("app_metadata").bulkWrite(metadata.map((document) => ({ replaceOne: { filter: { key: document.key }, replacement: document, upsert: true } })), { ordered: true });
    await Promise.all([
      database.collection("users").createIndex({ email: 1 }, { unique: true }),
      database.collection("streets").createIndex({ coverage_area_id: 1 }),
      database.collection("reports").createIndex({ street_id: 1, observed_at: -1 }),
      database.collection("assistance_requests").createIndex({ requester_id: 1, created_at: -1 }),
      database.collection("notifications").createIndex({ user_id: 1, created_at: -1 }),
      database.collection("photos").createIndex({ entity_type: 1, entity_id: 1 }),
    ]);
    console.log(JSON.stringify({ source: sourcePath, database: databaseName, sourceCounts: Object.fromEntries(collections.map((name) => [name, source[name].length])), targetCounts }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error) => { console.error(`MongoDB migration failed: ${error.message}`); process.exitCode = 1; });
