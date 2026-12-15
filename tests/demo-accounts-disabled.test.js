"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createMemoryMongo,
  stopMemoryMongo,
  seedPersistedState,
  loadApp,
  minimalSeedState,
  resetModules,
} = require("./helpers/mongo");

test("disabled demo accounts are removed from MongoDB storage and cannot sign in", async (t) => {
  const previousEnvironment = {
    MONGODB_URI: process.env.MONGODB_URI,
    DISABLE_DEMO_ACCOUNTS: process.env.DISABLE_DEMO_ACCOUNTS,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  };
  delete process.env.ADMIN_EMAIL;
  delete process.env.ADMIN_PASSWORD;
  process.env.DISABLE_DEMO_ACCOUNTS = "true";

  const { memoryServer } = await createMemoryMongo("demo_disabled");
  await seedPersistedState(minimalSeedState());
  const app = await loadApp();
  const server = app.listen(0);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await stopMemoryMongo(memoryServer);
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  for (const [email, password] of [
    ["admin@floodflow.local", "admin1234"],
    ["commuter@floodflow.local", "commuter1234"],
  ]) {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 401);
  }

  await resetModules();
  const database = require("../src/database");
  await database.connect();
  const savedUsers = await database.getDb().collection("users").find({}).sort({ _id: 1 }).project({ email: 1, _id: 0 }).toArray();
  const state = await database.getDb().collection("app_metadata").findOne({ _id: "state_initialized" });
  await database.close();
  assert.deepEqual(savedUsers, []);
  assert.equal(state?.value, "1");
});
