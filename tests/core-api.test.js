"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("core API workflows, permissions, persistence, and static endpoints", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "floodflow-core-"));
  const databasePath = path.join(temporaryDirectory, "core.sqlite");
  const previousEnvironment = {
    FLOODFLOW_DB_PATH: process.env.FLOODFLOW_DB_PATH,
    DISABLE_DEMO_ACCOUNTS: process.env.DISABLE_DEMO_ACCOUNTS,
    DISABLE_PASSWORD_RECOVERY: process.env.DISABLE_PASSWORD_RECOVERY,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  };
  process.env.FLOODFLOW_DB_PATH = databasePath;
  process.env.DISABLE_DEMO_ACCOUNTS = "false";
  delete process.env.DISABLE_PASSWORD_RECOVERY;
  delete process.env.ADMIN_EMAIL;
  delete process.env.ADMIN_PASSWORD;

  const app = require("../server");
  const database = require("../src/database").database;
  const server = app.listen(0);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (database.isOpen) database.close();
    delete require.cache[require.resolve("../server")];
    delete require.cache[require.resolve("../src/database")];
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const call = async (method, url, options = {}) => {
    const response = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: response.status, body, headers: response.headers };
  };

  const adminLogin = await call("POST", "/api/auth/login", { body: { email: "admin@floodflow.local", password: "admin1234" } });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.body.token;
  const commuterLogin = await call("POST", "/api/auth/login", { body: { email: "commuter@floodflow.local", password: "commuter1234" } });
  assert.equal(commuterLogin.status, 200);
  const commuterToken = commuterLogin.body.token;

  assert.equal((await call("GET", "/api/users/me")).status, 401);
  assert.equal((await call("GET", "/api/users/me", { token: "invalid" })).status, 401);
  assert.equal((await call("GET", "/api/users/me", { token: commuterToken })).status, 200);
  assert.equal((await call("GET", "/api/users", { token: commuterToken })).status, 403);
  assert.equal((await call("GET", "/api/users", { token: adminToken })).status, 200);

  const profileUpdate = await call("PUT", "/api/users/me", {
    token: commuterToken,
    body: { name: "Demo Resident", age: 28, sex: "female", barangay: "Carmen", city: "Cagayan de Oro", profile_completed: true },
  });
  assert.equal(profileUpdate.status, 200);
  assert.equal(profileUpdate.body.name, "Demo Resident");
  assert.equal((await call("PUT", "/api/users/me", { token: commuterToken, body: { age: 0 } })).status, 400);
  assert.equal((await call("PUT", "/api/users/me", { token: commuterToken, body: { sex: "other", sex_other: "" } })).status, 400);

  const options = await call("GET", "/api/coverage-areas/options");
  assert.equal(options.status, 200);
  assert.ok(options.body.length >= 1);
  assert.equal((await call("POST", "/api/coverage-areas", { token: commuterToken, body: { name: "Forbidden", barangay: "Carmen" } })).status, 403);

  const newArea = await call("POST", "/api/coverage-areas", {
    token: adminToken,
    body: { name: "Test Hub", barangay: "Test Barangay", city: "Cagayan de Oro", district: "first_district", is_active: true },
  });
  assert.equal(newArea.status, 201);
  const areaId = newArea.body.id;
  const duplicateArea = await call("POST", "/api/coverage-areas", { token: adminToken, body: { name: "Duplicate", barangay: "Test Barangay", city: "Cagayan de Oro", district: "second_district" } });
  assert.equal(duplicateArea.status, 409);

  const street = await call("POST", "/api/streets", {
    token: adminToken,
    body: { name: "Test Street", coverage_area_id: areaId, latitude: 8.48, longitude: 124.64, is_active: true },
  });
  assert.equal(street.status, 201);
  const streetId = street.body.id;
  assert.equal((await call("GET", `/api/streets/${streetId}`, { token: commuterToken })).status, 200);
  assert.equal((await call("PATCH", `/api/streets/${streetId}`, { token: commuterToken, body: { name: "Hacked" } })).status, 403);

  const report = await call("POST", "/api/reports", {
    token: commuterToken,
    body: { street_id: streetId, severity: "high", description: "Waist-deep flooding", location_details: "Near the corner" },
  });
  assert.equal(report.status, 201);
  assert.equal(report.body.status, "pending");
  assert.equal((await call("POST", "/api/reports", { token: commuterToken, body: { street_id: streetId, severity: "unknown" } })).status, 400);
  assert.equal((await call("PATCH", `/api/reports/${report.body.id}/verification`, { token: commuterToken, body: { decision: "verified" } })).status, 403);
  const verified = await call("PATCH", `/api/reports/${report.body.id}/verification`, {
    token: adminToken,
    body: { decision: "verified", reason: "Confirmed onsite" },
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.status, "verified");

  const advisory = await call("POST", "/api/advisories", {
    token: adminToken,
    body: { title: "Test Advisory", message: "Avoid low-lying roads.", advisory_type: "general", level: "warning", coverage_area_id: areaId, expires_at: new Date(Date.now() + 3600000).toISOString() },
  });
  assert.equal(advisory.status, 201);
  assert.equal((await call("POST", "/api/advisories", { token: adminToken, body: { title: "Bad", message: "Bad", advisory_type: "general", level: "warning", expires_at: new Date(Date.now() - 3600000).toISOString() } })).status, 400);

  const assistance = await call("POST", "/api/assistance-requests", {
    token: commuterToken,
    body: { street_id: streetId, report_id: report.body.id, request_type: "evacuation", description: "Three people need evacuation.", contact_number: "09170000000", number_of_people: 3, share_live_location: true },
  });
  assert.equal(assistance.status, 201);
  assert.equal(assistance.body.status, "open");
  const location = await call("PATCH", `/api/assistance-requests/${assistance.body.id}/location`, {
    token: commuterToken,
    body: { active: true, latitude: 8.48, longitude: 124.64 },
  });
  assert.equal(location.status, 200);
  assert.equal(location.body.location_sharing_active, true);
  assert.equal((await call("PATCH", `/api/assistance-requests/${assistance.body.id}/location`, { token: commuterToken, body: { active: true, latitude: 91, longitude: 124 } })).status, 400);
  assert.equal((await call("PATCH", `/api/assistance-requests/${assistance.body.id}/status`, { token: commuterToken, body: { status: "resolved" } })).status, 403);

  const invalidPhoto = await call("POST", `/api/reports/${report.body.id}/photos`, {
    token: commuterToken,
    body: { data: "not-base64!", mime_type: "image/png", filename: "bad.txt" },
  });
  assert.equal(invalidPhoto.status, 400);
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]).toString("base64");
  const photo = await call("POST", `/api/reports/${report.body.id}/photos`, {
    token: commuterToken,
    body: { data: png, mime_type: "image/png", filename: "evidence.png" },
  });
  assert.equal(photo.status, 201);
  assert.equal((await call("GET", `/api/reports/${report.body.id}/photos`, { token: commuterToken })).status, 200);

  const notifications = await call("GET", "/api/notifications", { token: commuterToken });
  assert.equal(notifications.status, 200);
  assert.ok(Array.isArray(notifications.body));
  assert.equal((await call("PATCH", "/api/notifications/read-all", { token: commuterToken })).status, 200);

  assert.equal((await call("GET", "/")).status, 200);
  assert.equal((await call("GET", "/api-docs")).status, 200);
  assert.equal((await call("GET", "/map-tiles/1/0/0.png")).status, 404);
  assert.equal((await call("GET", "/map-tiles/20/0/0.png")).status, 400);
  assert.equal((await call("GET", "/api/does-not-exist")).status, 404);

  const badJson = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{bad",
  });
  assert.equal(badJson.status, 400);

  assert.equal((await call("DELETE", `/api/coverage-areas/${areaId}`, { token: adminToken })).status, 409);
  assert.equal((await call("DELETE", `/api/streets/${streetId}`, { token: adminToken })).status, 409);
});
