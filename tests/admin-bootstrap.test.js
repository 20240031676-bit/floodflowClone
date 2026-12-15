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

test("configured administrator is provisioned with a hashed password and recovery disabled", async (t) => {
  const previousEnvironment = {
    MONGODB_URI: process.env.MONGODB_URI,
    DISABLE_DEMO_ACCOUNTS: process.env.DISABLE_DEMO_ACCOUNTS,
    DISABLE_PASSWORD_RECOVERY: process.env.DISABLE_PASSWORD_RECOVERY,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  };
  const { memoryServer } = await createMemoryMongo("admin_bootstrap");
  process.env.DISABLE_DEMO_ACCOUNTS = "true";
  process.env.DISABLE_PASSWORD_RECOVERY = "true";
  process.env.ADMIN_EMAIL = "admin@example.test";
  process.env.ADMIN_PASSWORD = "a-secure-test-password-2026";
  await seedPersistedState(minimalSeedState({
    users: [],
    reports: [],
    advisories: [],
    assistanceRequests: [],
    notifications: [],
  }));

  const servers = [];
  const startServer = async () => {
    const app = await loadApp();
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once("listening", resolve));
    return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
  };
  t.after(async () => {
    await Promise.all(servers.filter((server) => server.listening).map((server) => new Promise((resolve) => server.close(resolve))));
    await stopMemoryMongo(memoryServer);
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  let { server, baseUrl } = await startServer();

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const adminSession = await login.json();
  assert.equal(adminSession.user.role, "admin");

  const profilePasswordChange = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminSession.token}` },
    body: JSON.stringify({ current_password: process.env.ADMIN_PASSWORD, new_password: "another-secure-test-password-2026" }),
  });
  assert.equal(profilePasswordChange.status, 403);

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

  await new Promise((resolve) => server.close(resolve));
  process.env.ADMIN_PASSWORD = "rotated-secure-test-password-2026";
  ({ server, baseUrl } = await startServer());

  const oldPasswordLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: "a-secure-test-password-2026" }),
  });
  assert.equal(oldPasswordLogin.status, 401);
  const rotatedPasswordLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  assert.equal(rotatedPasswordLogin.status, 200);

  await resetModules();
  const database = require("../src/database");
  await database.connect();
  const users = await database.getDb().collection("users").find({}).sort({ _id: 1 }).toArray();
  await database.close();
  assert.equal(users.length, 1);
  assert.equal(users[0].email, process.env.ADMIN_EMAIL);
  assert.equal(users[0].role, "admin");
  assert.match(users[0].password, /^scrypt\$/);
  assert.notEqual(users[0].password, process.env.ADMIN_PASSWORD);
});
