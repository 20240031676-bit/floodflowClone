"use strict";

const path = require("node:path");
const { MongoMemoryServer } = require("mongodb-memory-server");

const SERVER_PATH = path.resolve(__dirname, "../../server.js");
const DATABASE_PATH = path.resolve(__dirname, "../../src/database/index.js");

async function closeDatabaseModule() {
  const cached = require.cache[DATABASE_PATH];
  if (cached?.exports?.close) {
    await cached.exports.close().catch(() => {});
  }
}

async function resetModules() {
  await closeDatabaseModule();
  delete require.cache[SERVER_PATH];
  delete require.cache[DATABASE_PATH];
}

function isolateTestEnv() {
  // Prevent local .env secrets/admin settings from leaking into tests.
  // loadEnvFile only fills keys that are still undefined.
  process.env.ADMIN_EMAIL = "";
  process.env.ADMIN_PASSWORD = "";
  process.env.APP_BASE_URL = "";
  process.env.BREVO_API_KEY = "";
  process.env.BREVO_SENDER_EMAIL = "";
  delete process.env.FLOODFLOW_DB_PATH;
}

async function createMemoryMongo(dbName = `floodflow_test_${process.pid}_${Date.now()}`) {
  isolateTestEnv();
  const memoryServer = await MongoMemoryServer.create({
    instance: {
      dbName,
      launchTimeout: 120000,
    },
  });
  const uri = `${memoryServer.getUri().replace(/\/$/, "")}/${dbName}`;
  process.env.MONGODB_URI = uri;
  return { memoryServer, uri };
}

async function stopMemoryMongo(memoryServer) {
  await closeDatabaseModule();
  if (memoryServer) await memoryServer.stop();
}

function minimalSeedState(overrides = {}) {
  const timestamp = new Date().toISOString();
  return {
    coverageAreas: [
      {
        id: 1,
        name: "Carmen Hub",
        barangay: "Carmen",
        city: "Cagayan de Oro",
        district: "first_district",
        is_coastal_riverfront: false,
        description: "Test coverage area.",
        is_active: true,
        created_at: timestamp,
      },
    ],
    coverageAreaSuggestions: [],
    users: [
      {
        id: 1,
        name: "FloodFlow Admin",
        email: "admin@floodflow.local",
        password: "admin1234",
        role: "admin",
        coverage_area_id: 1,
        profile_completed: false,
        created_at: timestamp,
        email_verified: true,
      },
      {
        id: 2,
        name: "Demo Commuter",
        email: "commuter@floodflow.local",
        password: "commuter1234",
        role: "civilian",
        coverage_area_id: 1,
        profile_completed: false,
        created_at: timestamp,
        email_verified: true,
      },
    ],
    streets: [
      {
        id: 1,
        name: "Villarin Street",
        coverage_area_id: 1,
        latitude: 8.485,
        longitude: 124.651,
        segment_count: 1,
        highway_types: ["residential"],
        way_ids: [1],
        locations: [{ way_id: 1, latitude: 8.485, longitude: 124.651 }],
        connected_street_ids: [],
        address: {},
        attributes: {},
        osm_source: "OpenStreetMap",
        catalog_id: null,
        is_active: true,
        created_at: timestamp,
      },
      {
        id: 2,
        name: "Test Road",
        coverage_area_id: 1,
        latitude: 8.48,
        longitude: 124.64,
        segment_count: 1,
        highway_types: ["residential"],
        way_ids: [2],
        locations: [],
        connected_street_ids: [],
        address: {},
        attributes: {},
        osm_source: null,
        catalog_id: null,
        is_active: true,
        created_at: timestamp,
      },
    ],
    reports: [],
    advisories: [],
    assistanceRequests: [],
    notifications: [],
    nextId: 100,
    ...overrides,
  };
}

async function seedPersistedState(state, includeStreets = true) {
  await resetModules();
  const database = require("../../src/database");
  await database.connect();
  await database.savePersistedState(state, includeStreets);
  await database.close();
  await resetModules();
}

async function loadApp() {
  await resetModules();
  const app = require("../../server");
  await app.ready;
  return app;
}

module.exports = {
  createMemoryMongo,
  stopMemoryMongo,
  resetModules,
  seedPersistedState,
  loadApp,
  minimalSeedState,
};
