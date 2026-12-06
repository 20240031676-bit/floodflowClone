const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");

test("configured administrator is provisioned with a hashed password and recovery disabled", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "floodflow-"));
  const databasePath = path.join(temporaryDirectory, "test.sqlite");
  const previousEnvironment = {
    FLOODFLOW_DB_PATH: process.env.FLOODFLOW_DB_PATH,
    DISABLE_DEMO_ACCOUNTS: process.env.DISABLE_DEMO_ACCOUNTS,
    DISABLE_PASSWORD_RECOVERY: process.env.DISABLE_PASSWORD_RECOVERY,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  };
  process.env.FLOODFLOW_DB_PATH = databasePath;
  process.env.DISABLE_DEMO_ACCOUNTS = "true";
  process.env.DISABLE_PASSWORD_RECOVERY = "true";
  process.env.ADMIN_EMAIL = "admin@example.test";
  process.env.ADMIN_PASSWORD = "a-secure-test-password-2026";

  const app = require("../server");
  const server = app.listen(0);
  t.after(() => {
    server.close();
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).user.role, "admin");

  const reservedRegistration = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Other User", email: process.env.ADMIN_EMAIL, password: "another-test-password" }),
  });
  assert.equal(reservedRegistration.status, 409);

  const oldDemoLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@floodflow.local", password: "admin1234" }),
  });
  assert.equal(oldDemoLogin.status, 401);

  const passwordReset = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, new_password: "attacker-controlled-password" }),
  });
  assert.equal(passwordReset.status, 403);
  assert.deepEqual(await (await fetch(`${baseUrl}/api/auth/config`)).json(), { password_recovery_enabled: false });

  const database = new DatabaseSync(databasePath);
  const state = JSON.parse(database.prepare("SELECT state_json FROM app_state WHERE id = 1").get().state_json);
  database.close();
  assert.equal(state.users.length, 1);
  assert.match(state.users[0].password, /^scrypt\$/);
  assert.notEqual(state.users[0].password, process.env.ADMIN_PASSWORD);
});
