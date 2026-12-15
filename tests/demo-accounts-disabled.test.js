const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");

test("disabled demo accounts are removed from normalized storage and cannot sign in", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "floodflow-"));
  const databasePath = path.join(temporaryDirectory, "test.sqlite");
  const seededState = {
    coverageAreas: [],
    coverageAreaSuggestions: [],
    users: [
      { id: 1, name: "FloodFlow Admin", email: "admin@floodflow.local", password: "admin1234", role: "admin" },
      { id: 2, name: "Demo Commuter", email: "commuter@floodflow.local", password: "commuter1234", role: "civilian" },
    ],
    streets: [],
    reports: [],
    advisories: [],
    assistanceRequests: [],
    notifications: [],
    nextId: 100,
  };
  const seedDatabase = new DatabaseSync(databasePath);
  seedDatabase.exec("CREATE TABLE app_state (id INTEGER PRIMARY KEY CHECK (id = 1), state_json TEXT NOT NULL)");
  seedDatabase.prepare("INSERT INTO app_state (id, state_json) VALUES (1, ?)").run(JSON.stringify(seededState));
  seedDatabase.close();

  process.env.FLOODFLOW_DB_PATH = databasePath;
  process.env.DISABLE_DEMO_ACCOUNTS = "true";
  const app = require("../server");
  const server = app.listen(0);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    const databaseModule = require("../src/database");
    if (databaseModule.database.isOpen) databaseModule.database.close();
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../src/database")];
    delete process.env.FLOODFLOW_DB_PATH;
    delete process.env.DISABLE_DEMO_ACCOUNTS;
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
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

  const persistedDatabase = new DatabaseSync(databasePath);
  const savedUsers = persistedDatabase.prepare("SELECT email FROM users ORDER BY id").all();
  assert.equal(persistedDatabase.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_state'").get(), undefined);
  persistedDatabase.close();
  assert.deepEqual(savedUsers, []);
});
