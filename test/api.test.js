"use strict";

// Run with: npm test   (uses Node's built-in test runner, no extra packages)
process.env.DB_FILE = ""; // keep the database in memory
process.env.SEED_SAMPLE = "false"; // tests create their own data
process.env.ADMIN_EMAIL = "root@test.example";
process.env.ADMIN_PASSWORD = "RootPass123!";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const app = require("../app");
const { conformanceErrors } = require("./spec-check");

let server;
let base;
before(() => {
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// ---------------------------------------------------------------- helpers
async function call(method, url, { token, body, raw } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined || raw ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* html etc. */ }
  return { status: res.status, body: json, headers: res.headers };
}

// Asserts the status code AND that the body matches the OpenAPI response for `${method} ${template}`.
function expectSpec(res, status, method, template) {
  assert.equal(res.status, status, `expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  const problems = conformanceErrors(template, method, status, res.body);
  assert.deepEqual(problems, [], `response does not match the spec for ${method.toUpperCase()} ${template}`);
  return res.body;
}

const ago = (ms) => new Date(Date.now() - ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const HOUR = 3600 * 1000;
let counter = 0;
async function register(name) {
  const email = `${name.toLowerCase()}${++counter}@test.example`;
  const res = await call("POST", "/api/auth/register", { body: { name, email, password: "password123" } });
  const out = expectSpec(res, 201, "post", "/auth/register");
  return { token: out.token, id: out.user.id, email };
}
const streetStatus = async (token, id) => (await call("GET", `/api/streets/${id}`, { token })).body.flood_status;

// Shared state for the sequential tests below.
const S = {};

// ---------------------------------------------------------------- auth + users
test("login as the seeded admin", async () => {
  const res = await call("POST", "/api/auth/login", { body: { email: "root@test.example", password: "RootPass123!" } });
  const out = expectSpec(res, 200, "post", "/auth/login");
  assert.equal(out.user.role, "admin");
  assert.ok(!("password_hash" in out.user) && !("password" in out.user), "password data must never be returned");
  S.admin = { token: out.token, id: out.user.id };
});

test("register, duplicate email, validation and bad login", async () => {
  S.alice = await register("Alice");
  S.bob = await register("Bob");
  const dup = await call("POST", "/api/auth/register", { body: { name: "Alice Again", email: S.alice.email, password: "password123" } });
  expectSpec(dup, 409, "post", "/auth/register");
  const weak = await call("POST", "/api/auth/register", { body: { name: "A", email: "nope", password: "short" } });
  expectSpec(weak, 400, "post", "/auth/register");
  assert.deepEqual(weak.body.details.map((d) => d.field).sort(), ["email", "name", "password"]);
  const badArea = await call("POST", "/api/auth/register", { body: { name: "Zed Zed", email: "zed@test.example", password: "password123", coverage_area_id: 999 } });
  expectSpec(badArea, 400, "post", "/auth/register");
  const wrong = await call("POST", "/api/auth/login", { body: { email: S.alice.email, password: "wrong-password" } });
  expectSpec(wrong, 401, "post", "/auth/login");
  const missing = await call("POST", "/api/auth/login", { body: { email: S.alice.email } });
  expectSpec(missing, 400, "post", "/auth/login");
});

test("registration always creates a commuter, even if a role is sent", async () => {
  const res = await call("POST", "/api/auth/register", { body: { name: "Sneaky", email: "sneaky@test.example", password: "password123", role: "admin" } });
  expectSpec(res, 400, "post", "/auth/register"); // `role` is not an accepted field
});

test("authentication and role checks", async () => {
  expectSpec(await call("GET", "/api/users/me"), 401, "get", "/users/me");
  expectSpec(await call("GET", "/api/users/me", { token: "not.a.token" }), 401, "get", "/users/me");
  expectSpec(await call("GET", "/api/users", { token: S.alice.token }), 403, "get", "/users");
  const list = expectSpec(await call("GET", "/api/users", { token: S.admin.token }), 200, "get", "/users");
  assert.ok(list.length >= 3);
  const admins = expectSpec(await call("GET", "/api/users?role=admin", { token: S.admin.token }), 200, "get", "/users");
  assert.ok(admins.every((u) => u.role === "admin"));
  expectSpec(await call("GET", "/api/users?role=boss", { token: S.admin.token }), 400, "get", "/users");
});

test("own profile: read, update, and cannot change role", async () => {
  const me = expectSpec(await call("GET", "/api/users/me", { token: S.alice.token }), 200, "get", "/users/me");
  assert.equal(me.role, "commuter");
  const upd = expectSpec(await call("PUT", "/api/users/me", { token: S.alice.token, body: { name: "Alice A." } }), 200, "put", "/users/me");
  assert.equal(upd.name, "Alice A.");
  expectSpec(await call("PUT", "/api/users/me", { token: S.alice.token, body: {} }), 400, "put", "/users/me");
  expectSpec(await call("PUT", "/api/users/me", { token: S.alice.token, body: { role: "admin" } }), 400, "put", "/users/me");
  expectSpec(await call("PUT", "/api/users/me", { token: S.alice.token, body: { email: S.bob.email } }), 409, "put", "/users/me");
  expectSpec(await call("PUT", "/api/users/me", { token: S.alice.token, body: { coverage_area_id: 999 } }), 404, "put", "/users/me");
});

test("admin user management: get, promote, self-protection", async () => {
  const bob = expectSpec(await call("GET", `/api/users/${S.bob.id}`, { token: S.admin.token }), 200, "get", "/users/{id}");
  assert.equal(bob.id, S.bob.id);
  expectSpec(await call("GET", `/api/users/${S.bob.id}`, { token: S.alice.token }), 403, "get", "/users/{id}");
  expectSpec(await call("GET", "/api/users/9999", { token: S.admin.token }), 404, "get", "/users/{id}");
  expectSpec(await call("GET", "/api/users/abc", { token: S.admin.token }), 404, "get", "/users/{id}"); // malformed id = not found (the spec documents no 400 here)

  S.carol = await register("Carol");
  const promoted = expectSpec(await call("PUT", `/api/users/${S.carol.id}`, { token: S.admin.token, body: { role: "admin" } }), 200, "put", "/users/{id}");
  assert.equal(promoted.role, "admin");
  // Promotion takes effect on the existing token straight away.
  expectSpec(await call("GET", "/api/users", { token: S.carol.token }), 200, "get", "/users");
  expectSpec(await call("PUT", `/api/users/${S.admin.id}`, { token: S.admin.token, body: { role: "commuter" } }), 409, "put", "/users/{id}");
  expectSpec(await call("DELETE", `/api/users/${S.admin.id}`, { token: S.admin.token }), 409, "delete", "/users/{id}");
});

// ---------------------------------------------------------------- coverage areas
test("coverage areas: create, duplicate, validation, permissions", async () => {
  const input = { name: "Carmen", barangay: "Carmen", city: "Cagayan de Oro", district: "first_district", is_coastal_riverfront: true, description: "Low-lying area." };
  expectSpec(await call("POST", "/api/coverage-areas", { token: S.alice.token, body: input }), 403, "post", "/coverage-areas");
  S.area = expectSpec(await call("POST", "/api/coverage-areas", { token: S.admin.token, body: input }), 201, "post", "/coverage-areas");
  assert.equal(S.area.is_active, true);
  expectSpec(await call("POST", "/api/coverage-areas", { token: S.admin.token, body: { ...input, name: "Carmen 2" } }), 409, "post", "/coverage-areas");
  expectSpec(await call("POST", "/api/coverage-areas", { token: S.admin.token, body: { ...input, barangay: "Other", district: "third" } }), 400, "post", "/coverage-areas");

  S.inactiveArea = expectSpec(
    await call("POST", "/api/coverage-areas", { token: S.admin.token, body: { name: "Kauswagan", barangay: "Kauswagan", city: "Cagayan de Oro", district: "first_district", is_active: false } }),
    201, "post", "/coverage-areas"
  );
});

test("coverage areas: inactive areas are hidden from commuters", async () => {
  const commuter = expectSpec(await call("GET", "/api/coverage-areas?include_inactive=true", { token: S.alice.token }), 200, "get", "/coverage-areas");
  assert.ok(commuter.every((a) => a.is_active), "include_inactive is ignored for commuters");
  const admin = expectSpec(await call("GET", "/api/coverage-areas?include_inactive=true", { token: S.admin.token }), 200, "get", "/coverage-areas");
  assert.ok(admin.some((a) => !a.is_active));
  expectSpec(await call("GET", `/api/coverage-areas/${S.inactiveArea.id}`, { token: S.alice.token }), 404, "get", "/coverage-areas/{id}");
  expectSpec(await call("GET", `/api/coverage-areas/${S.inactiveArea.id}`, { token: S.admin.token }), 200, "get", "/coverage-areas/{id}");
  const coastal = expectSpec(await call("GET", "/api/coverage-areas?is_coastal_riverfront=true&district=first_district", { token: S.alice.token }), 200, "get", "/coverage-areas");
  assert.equal(coastal.length, 1);
  expectSpec(await call("GET", "/api/coverage-areas?district=nowhere", { token: S.alice.token }), 400, "get", "/coverage-areas");
});

test("coverage areas: full replace with PUT", async () => {
  const body = { name: "Carmen", barangay: "Carmen", city: "Cagayan de Oro", district: "first_district", is_coastal_riverfront: true, description: "Updated description." };
  const out = expectSpec(await call("PUT", `/api/coverage-areas/${S.area.id}`, { token: S.admin.token, body }), 200, "put", "/coverage-areas/{id}");
  assert.equal(out.description, "Updated description.");
  expectSpec(await call("PUT", `/api/coverage-areas/${S.area.id}`, { token: S.admin.token, body: { name: "Only name" } }), 400, "put", "/coverage-areas/{id}");
  expectSpec(await call("PUT", "/api/coverage-areas/9999", { token: S.admin.token, body }), 404, "put", "/coverage-areas/{id}");
});

// ---------------------------------------------------------------- streets
test("streets: create, validation and area rules", async () => {
  const mk = (name, extra = {}) => call("POST", "/api/streets", { token: S.admin.token, body: { name, coverage_area_id: S.area.id, ...extra } });
  expectSpec(await call("POST", "/api/streets", { token: S.alice.token, body: { name: "Nope Street", coverage_area_id: S.area.id } }), 403, "post", "/streets");
  S.A = expectSpec(await mk("Villarin Street", { latitude: 8.4906, longitude: 124.6445 }), 201, "post", "/streets");
  assert.equal(S.A.flood_status.level, "no_recent_reports");
  assert.equal(S.A.is_active, true);
  S.B = expectSpec(await mk("Max Suniel Street"), 201, "post", "/streets");
  S.C = expectSpec(await mk("Street C"), 201, "post", "/streets");
  S.D = expectSpec(await mk("Street D"), 201, "post", "/streets");
  expectSpec(await call("POST", "/api/streets", { token: S.admin.token, body: { name: "X Street", coverage_area_id: 9999 } }), 404, "post", "/streets");
  expectSpec(await call("POST", "/api/streets", { token: S.admin.token, body: { name: "X Street", coverage_area_id: S.inactiveArea.id } }), 409, "post", "/streets");
  expectSpec(await call("POST", "/api/streets", { token: S.admin.token, body: { name: "X Street", coverage_area_id: S.area.id, latitude: 123 } }), 400, "post", "/streets");
  expectSpec(await call("POST", "/api/streets", { token: S.admin.token, body: { name: "X Street", coverage_area_id: S.area.id, connected_street_ids: [9999] } }), 404, "post", "/streets");
});

test("streets: update rules, search and filters", async () => {
  const patched = expectSpec(await call("PATCH", `/api/streets/${S.A.id}`, { token: S.admin.token, body: { connected_street_ids: [S.B.id, S.C.id, S.D.id] } }), 200, "patch", "/streets/{id}");
  assert.deepEqual(patched.connected_street_ids, [S.B.id, S.C.id, S.D.id]);
  expectSpec(await call("PATCH", `/api/streets/${S.A.id}`, { token: S.admin.token, body: { flood_status: { level: "severe" } } }), 400, "patch", "/streets/{id}");
  expectSpec(await call("PATCH", `/api/streets/${S.A.id}`, { token: S.admin.token, body: { connected_street_ids: [S.A.id] } }), 400, "patch", "/streets/{id}");
  expectSpec(await call("PATCH", `/api/streets/${S.A.id}`, { token: S.alice.token, body: { name: "Hacked" } }), 403, "patch", "/streets/{id}");
  expectSpec(await call("PATCH", `/api/streets/${S.A.id}`, { token: S.admin.token, body: {} }), 400, "patch", "/streets/{id}");
  expectSpec(await call("PATCH", `/api/streets/${S.A.id}`, { token: S.admin.token, body: { coverage_area_id: S.inactiveArea.id } }), 409, "patch", "/streets/{id}");

  const search = expectSpec(await call("GET", "/api/streets?q=villarin", { token: S.alice.token }), 200, "get", "/streets");
  assert.deepEqual(search.map((s) => s.id), [S.A.id]);
  const byLevel = expectSpec(await call("GET", "/api/streets?flood_level=severe", { token: S.alice.token }), 200, "get", "/streets");
  assert.equal(byLevel.length, 0);
  expectSpec(await call("GET", "/api/streets?flood_level=wet", { token: S.alice.token }), 400, "get", "/streets");
  const page = await call("GET", "/api/streets?limit=2&page=2", { token: S.alice.token });
  expectSpec(page, 200, "get", "/streets");
  assert.equal(page.body.length, 2);
  assert.equal(page.headers.get("x-total-count"), "4");
  expectSpec(await call("GET", "/api/streets?limit=500", { token: S.alice.token }), 400, "get", "/streets");
  expectSpec(await call("GET", "/api/streets/9999", { token: S.alice.token }), 404, "get", "/streets/{id}");
});

test("inactive streets are hidden from commuters", async () => {
  const hidden = expectSpec(await call("POST", "/api/streets", { token: S.admin.token, body: { name: "Hidden Street", coverage_area_id: S.area.id, is_active: false } }), 201, "post", "/streets");
  expectSpec(await call("GET", `/api/streets/${hidden.id}`, { token: S.alice.token }), 404, "get", "/streets/{id}");
  expectSpec(await call("GET", `/api/streets/${hidden.id}`, { token: S.admin.token }), 200, "get", "/streets/{id}");
  const list = expectSpec(await call("GET", "/api/streets", { token: S.alice.token }), 200, "get", "/streets");
  assert.ok(!list.some((s) => s.id === hidden.id));
  expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: hidden.id, severity: "low" } }), 404, "post", "/reports");
  expectSpec(await call("DELETE", `/api/streets/${hidden.id}`, { token: S.admin.token }), 204, "delete", "/streets/{id}");
});

// ---------------------------------------------------------------- reports
test("reports: create and validation", async () => {
  S.r1 = expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: S.A.id, severity: "moderate", description: "Knee-deep." } }), 201, "post", "/reports");
  assert.equal(S.r1.status, "pending");
  assert.equal(S.r1.reporter_id, S.alice.id);
  assert.equal(S.r1.is_active, true);
  assert.equal(Date.parse(S.r1.expires_at) - Date.parse(S.r1.observed_at), 6 * HOUR, "expires 6 hours after observed_at");

  const bad = (body) => call("POST", "/api/reports", { token: S.alice.token, body: { street_id: S.A.id, severity: "low", ...body } });
  expectSpec(await bad({ severity: "flooded" }), 400, "post", "/reports");
  expectSpec(await bad({ observed_at: new Date(Date.now() + HOUR).toISOString() }), 400, "post", "/reports");
  expectSpec(await bad({ observed_at: ago(25 * HOUR) }), 400, "post", "/reports");
  expectSpec(await bad({ observed_at: "yesterday" }), 400, "post", "/reports");
  expectSpec(await bad({ reporter_id: 1 }), 400, "post", "/reports");
  expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: 9999, severity: "low" } }), 404, "post", "/reports");
  expectSpec(await call("POST", "/api/reports", { body: { street_id: S.A.id, severity: "low" } }), 401, "post", "/reports");
});

test("street flood status is computed from reports (highest severity wins)", async () => {
  let status = await streetStatus(S.alice.token, S.A.id);
  assert.equal(status.level, "moderate");
  assert.equal(status.active_report_count, 1);
  S.r2 = expectSpec(await call("POST", "/api/reports", { token: S.bob.token, body: { street_id: S.A.id, severity: "high" } }), 201, "post", "/reports");
  status = await streetStatus(S.alice.token, S.A.id);
  assert.equal(status.level, "high");
  assert.equal(status.active_report_count, 2);
  assert.ok(!/\bis safe\b/.test(status.note.replace("does not mean the street is safe", "")), "never claims a street is safe");
});

test("reports: verification rules", async () => {
  expectSpec(await call("PATCH", `/api/reports/${S.r2.id}/verification`, { token: S.alice.token, body: { decision: "verified" } }), 403, "patch", "/reports/{id}/verification");
  const verified = expectSpec(await call("PATCH", `/api/reports/${S.r2.id}/verification`, { token: S.admin.token, body: { decision: "verified", reason: "Confirmed by tanod." } }), 200, "patch", "/reports/{id}/verification");
  assert.equal(verified.status, "verified");
  assert.equal(verified.verified_by, S.admin.id);
  assert.ok(verified.verified_at);
  assert.equal((await streetStatus(S.alice.token, S.A.id)).verified_report_count, 1);

  expectSpec(await call("PATCH", `/api/reports/${S.r1.id}/verification`, { token: S.admin.token, body: { decision: "rejected" } }), 400, "patch", "/reports/{id}/verification"); // reason required
  expectSpec(await call("PATCH", `/api/reports/${S.r2.id}/verification`, { token: S.admin.token, body: { decision: "verified" } }), 409, "patch", "/reports/{id}/verification"); // same status
  const rejected = expectSpec(await call("PATCH", `/api/reports/${S.r1.id}/verification`, { token: S.admin.token, body: { decision: "rejected", reason: "Photo shows a different street." } }), 200, "patch", "/reports/{id}/verification");
  assert.equal(rejected.is_active, false);
  const status = await streetStatus(S.alice.token, S.A.id);
  assert.equal(status.active_report_count, 1, "a rejected report stops counting");
  assert.equal(status.level, "high");
  expectSpec(await call("PATCH", "/api/reports/9999/verification", { token: S.admin.token, body: { decision: "verified" } }), 404, "patch", "/reports/{id}/verification");
});

test("reports: rejected reports are only visible to their owner and admins", async () => {
  expectSpec(await call("GET", `/api/reports/${S.r1.id}`, { token: S.alice.token }), 200, "get", "/reports/{id}");
  expectSpec(await call("GET", `/api/reports/${S.r1.id}`, { token: S.admin.token }), 200, "get", "/reports/{id}");
  expectSpec(await call("GET", `/api/reports/${S.r1.id}`, { token: S.bob.token }), 404, "get", "/reports/{id}");
  const bobList = expectSpec(await call("GET", "/api/reports?status=rejected", { token: S.bob.token }), 200, "get", "/reports");
  assert.equal(bobList.length, 0);
  const aliceDefault = expectSpec(await call("GET", "/api/reports", { token: S.alice.token }), 200, "get", "/reports");
  assert.ok(aliceDefault.some((r) => r.id === S.r1.id), "owner still sees their rejected report");
  const adminDefault = expectSpec(await call("GET", "/api/reports", { token: S.admin.token }), 200, "get", "/reports");
  assert.ok(!adminDefault.some((r) => r.id === S.r1.id), "rejected reports are not active");
  const adminRejected = expectSpec(await call("GET", "/api/reports?status=rejected", { token: S.admin.token }), 200, "get", "/reports");
  assert.deepEqual(adminRejected.map((r) => r.id), [S.r1.id]);
  // corrections are allowed: rejected -> verified
  expectSpec(await call("PATCH", `/api/reports/${S.r1.id}/verification`, { token: S.admin.token, body: { decision: "verified" } }), 200, "patch", "/reports/{id}/verification");
});

test("reports: who can edit", async () => {
  // alice's r1 is verified now: she cannot change the content, and bob cannot touch it at all
  expectSpec(await call("PATCH", `/api/reports/${S.r1.id}`, { token: S.alice.token, body: { severity: "low" } }), 403, "patch", "/reports/{id}");
  expectSpec(await call("PATCH", `/api/reports/${S.r1.id}`, { token: S.bob.token, body: { status: "resolved" } }), 403, "patch", "/reports/{id}");
  const adminEdit = expectSpec(await call("PATCH", `/api/reports/${S.r1.id}`, { token: S.admin.token, body: { severity: "high", description: "Waist-deep." } }), 200, "patch", "/reports/{id}");
  assert.equal(adminEdit.severity, "high");

  S.r3 = expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: S.B.id, severity: "low" } }), 201, "post", "/reports");
  const own = expectSpec(await call("PATCH", `/api/reports/${S.r3.id}`, { token: S.alice.token, body: { severity: "moderate", description: "Rising." } }), 200, "patch", "/reports/{id}");
  assert.equal(own.severity, "moderate");
  expectSpec(await call("PATCH", `/api/reports/${S.r3.id}`, { token: S.alice.token, body: { street_id: S.C.id } }), 400, "patch", "/reports/{id}"); // street is immutable
  expectSpec(await call("PATCH", `/api/reports/${S.r3.id}`, { token: S.alice.token, body: { status: "verified" } }), 400, "patch", "/reports/{id}"); // only `resolved` here
  expectSpec(await call("PATCH", `/api/reports/${S.r3.id}`, { token: S.alice.token, body: {} }), 400, "patch", "/reports/{id}");
  const moved = expectSpec(await call("PATCH", `/api/reports/${S.r3.id}`, { token: S.alice.token, body: { observed_at: ago(2 * HOUR) } }), 200, "patch", "/reports/{id}");
  assert.equal(Date.parse(moved.expires_at) - Date.parse(moved.observed_at), 6 * HOUR);
});

test("reports: resolving a report makes the street `clear`", async () => {
  assert.equal((await streetStatus(S.alice.token, S.B.id)).level, "moderate");
  const resolved = expectSpec(await call("PATCH", `/api/reports/${S.r3.id}`, { token: S.alice.token, body: { status: "resolved" } }), 200, "patch", "/reports/{id}");
  assert.equal(resolved.status, "resolved");
  assert.ok(resolved.resolved_at);
  const status = await streetStatus(S.alice.token, S.B.id);
  assert.equal(status.level, "clear");
  assert.ok(status.last_updated);
  expectSpec(await call("PATCH", `/api/reports/${S.r3.id}`, { token: S.alice.token, body: { status: "resolved" } }), 409, "patch", "/reports/{id}");
  expectSpec(await call("PATCH", `/api/reports/${S.r3.id}/verification`, { token: S.admin.token, body: { decision: "rejected", reason: "late" } }), 409, "patch", "/reports/{id}/verification");
});

test("reports: expired reports no longer count", async () => {
  const old = expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: S.D.id, severity: "severe", observed_at: ago(7 * HOUR) } }), 201, "post", "/reports");
  assert.equal(old.is_active, false);
  assert.equal((await streetStatus(S.alice.token, S.D.id)).level, "no_recent_reports");
  const active = expectSpec(await call("GET", `/api/reports?street_id=${S.D.id}`, { token: S.alice.token }), 200, "get", "/reports");
  assert.equal(active.length, 0);
  const all = expectSpec(await call("GET", `/api/reports?street_id=${S.D.id}&active=false`, { token: S.alice.token }), 200, "get", "/reports");
  assert.equal(all.length, 1);
  S.expiredReport = old;
});

test("reports: list filters, ordering and pagination", async () => {
  const mine = expectSpec(await call("GET", "/api/reports?mine=true&active=false", { token: S.alice.token }), 200, "get", "/reports");
  assert.ok(mine.length >= 3 && mine.every((r) => r.reporter_id === S.alice.id));
  const sorted = [...mine].sort((a, b) => Date.parse(b.observed_at) - Date.parse(a.observed_at));
  assert.deepEqual(mine.map((r) => r.id), sorted.map((r) => r.id), "newest observed_at first");
  const high = expectSpec(await call("GET", "/api/reports?severity=high", { token: S.alice.token }), 200, "get", "/reports");
  assert.ok(high.length >= 1 && high.every((r) => r.severity === "high"));
  const byArea = expectSpec(await call("GET", `/api/reports?coverage_area_id=${S.area.id}`, { token: S.alice.token }), 200, "get", "/reports");
  assert.ok(byArea.length >= 2);
  const page = await call("GET", "/api/reports?limit=1&active=false", { token: S.alice.token });
  expectSpec(page, 200, "get", "/reports");
  assert.equal(page.body.length, 1);
  assert.ok(Number(page.headers.get("x-total-count")) > 1);
  expectSpec(await call("GET", "/api/reports?mine=maybe", { token: S.alice.token }), 400, "get", "/reports");
});

test("reports: delete rules", async () => {
  const pending = expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: S.C.id, severity: "low" } }), 201, "post", "/reports");
  expectSpec(await call("DELETE", `/api/reports/${pending.id}`, { token: S.bob.token }), 403, "delete", "/reports/{id}");
  expectSpec(await call("DELETE", `/api/reports/${S.r3.id}`, { token: S.alice.token }), 403, "delete", "/reports/{id}"); // resolved, not pending
  expectSpec(await call("DELETE", `/api/reports/${pending.id}`, { token: S.alice.token }), 204, "delete", "/reports/{id}");
  expectSpec(await call("GET", `/api/reports/${pending.id}`, { token: S.alice.token }), 404, "get", "/reports/{id}");
  expectSpec(await call("DELETE", `/api/reports/${S.r3.id}`, { token: S.admin.token }), 204, "delete", "/reports/{id}");
  assert.equal((await streetStatus(S.alice.token, S.B.id)).level, "no_recent_reports", "status is recalculated after delete");
});

// ---------------------------------------------------------------- bypasses
test("bypass suggestions: ordering, exclusions and wording", async () => {
  const mk = async (name) => expectSpec(await call("POST", "/api/streets", { token: S.admin.token, body: { name, coverage_area_id: S.area.id } }), 201, "post", "/streets");
  const [origin, severe, moderate, low, clear, unknown, inactive] = [
    await mk("Origin"), await mk("Severe St"), await mk("Moderate St"), await mk("Low St"), await mk("Clear St"), await mk("Unknown St"), await mk("Inactive St"),
  ];
  expectSpec(await call("PATCH", `/api/streets/${origin.id}`, { token: S.admin.token, body: { connected_street_ids: [severe.id, moderate.id, low.id, clear.id, unknown.id, inactive.id] } }), 200, "patch", "/streets/{id}");
  const report = async (street, severity) => expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: street.id, severity } }), 201, "post", "/reports");
  await report(severe, "severe");
  await report(moderate, "moderate");
  await report(low, "low");
  const toClear = await report(clear, "high");
  expectSpec(await call("PATCH", `/api/reports/${toClear.id}`, { token: S.alice.token, body: { status: "resolved" } }), 200, "patch", "/reports/{id}");
  expectSpec(await call("PATCH", `/api/streets/${inactive.id}`, { token: S.admin.token, body: { is_active: false } }), 200, "patch", "/streets/{id}");

  const out = expectSpec(await call("GET", `/api/streets/${origin.id}/bypasses`, { token: S.alice.token }), 200, "get", "/streets/{id}/bypasses");
  assert.deepEqual(out.suggestions.map((s) => s.level), ["clear", "low", "moderate", "no_recent_reports"]);
  assert.deepEqual(out.suggestions.map((s) => s.street_id), [clear.id, low.id, moderate.id, unknown.id]);
  assert.ok(!out.suggestions.some((s) => s.street_id === severe.id || s.street_id === inactive.id));
  assert.match(out.disclaimer, /outdated/);
  assert.ok(out.suggestions.every((s) => !/\b(is|are) safe\b/i.test(s.note)));

  const empty = expectSpec(await call("GET", `/api/streets/${S.D.id}/bypasses`, { token: S.alice.token }), 200, "get", "/streets/{id}/bypasses");
  assert.deepEqual(empty.suggestions, []);
  expectSpec(await call("GET", "/api/streets/9999/bypasses", { token: S.alice.token }), 404, "get", "/streets/{id}/bypasses");
});

test("streets: delete rules", async () => {
  expectSpec(await call("DELETE", `/api/streets/${S.A.id}`, { token: S.admin.token }), 409, "delete", "/streets/{id}"); // has reports
  const spare = expectSpec(await call("POST", "/api/streets", { token: S.admin.token, body: { name: "Spare Street", coverage_area_id: S.area.id } }), 201, "post", "/streets");
  expectSpec(await call("PATCH", `/api/streets/${S.C.id}`, { token: S.admin.token, body: { connected_street_ids: [spare.id] } }), 200, "patch", "/streets/{id}");
  expectSpec(await call("DELETE", `/api/streets/${spare.id}`, { token: S.alice.token }), 403, "delete", "/streets/{id}");
  expectSpec(await call("DELETE", `/api/streets/${spare.id}`, { token: S.admin.token }), 204, "delete", "/streets/{id}");
  const c = expectSpec(await call("GET", `/api/streets/${S.C.id}`, { token: S.admin.token }), 200, "get", "/streets/{id}");
  assert.deepEqual(c.connected_street_ids, [], "deleted street is removed from other streets' connections");
  expectSpec(await call("DELETE", `/api/streets/${spare.id}`, { token: S.admin.token }), 404, "delete", "/streets/{id}");
});

// ---------------------------------------------------------------- advisories
test("advisories: create and validate", async () => {
  const body = { title: "Heavy rain tonight", message: "Prepare to move valuables.", advisory_type: "rain", level: "warning", coverage_area_id: S.area.id, expires_at: new Date(Date.now() + 2 * HOUR).toISOString() };
  expectSpec(await call("POST", "/api/advisories", { token: S.alice.token, body }), 403, "post", "/advisories");
  S.adv = expectSpec(await call("POST", "/api/advisories", { token: S.admin.token, body }), 201, "post", "/advisories");
  assert.equal(S.adv.is_active, true);
  assert.equal(S.adv.created_by, S.admin.id);
  expectSpec(await call("POST", "/api/advisories", { token: S.admin.token, body: { ...body, expires_at: ago(HOUR) } }), 400, "post", "/advisories");
  expectSpec(await call("POST", "/api/advisories", { token: S.admin.token, body: { ...body, level: "panic" } }), 400, "post", "/advisories");
  expectSpec(await call("POST", "/api/advisories", { token: S.admin.token, body: { ...body, coverage_area_id: 9999 } }), 404, "post", "/advisories");
  S.cityWide = expectSpec(await call("POST", "/api/advisories", { token: S.admin.token, body: { ...body, title: "City-wide notice", coverage_area_id: null } }), 201, "post", "/advisories");
  assert.equal(S.cityWide.coverage_area_id, null);
  S.scheduled = expectSpec(await call("POST", "/api/advisories", { token: S.admin.token, body: { ...body, title: "Scheduled", starts_at: new Date(Date.now() + HOUR).toISOString(), expires_at: new Date(Date.now() + 3 * HOUR).toISOString() } }), 201, "post", "/advisories");
  assert.equal(S.scheduled.is_active, false);
});

test("advisories: visibility, filters and updates", async () => {
  const commuter = expectSpec(await call("GET", "/api/advisories?include_expired=true", { token: S.alice.token }), 200, "get", "/advisories");
  assert.ok(commuter.every((a) => a.is_active) && !commuter.some((a) => a.id === S.scheduled.id));
  const admin = expectSpec(await call("GET", "/api/advisories?include_expired=true", { token: S.admin.token }), 200, "get", "/advisories");
  assert.ok(admin.some((a) => a.id === S.scheduled.id));
  const forArea = expectSpec(await call("GET", `/api/advisories?coverage_area_id=${S.area.id}`, { token: S.alice.token }), 200, "get", "/advisories");
  assert.ok(forArea.some((a) => a.id === S.cityWide.id), "city-wide advisories are included for any area");
  const typed = expectSpec(await call("GET", "/api/advisories?advisory_type=evacuation", { token: S.alice.token }), 200, "get", "/advisories");
  assert.equal(typed.length, 0);
  expectSpec(await call("GET", `/api/advisories/${S.adv.id}`, { token: S.alice.token }), 200, "get", "/advisories/{id}");
  expectSpec(await call("GET", `/api/advisories/${S.scheduled.id}`, { token: S.alice.token }), 404, "get", "/advisories/{id}");
  expectSpec(await call("GET", `/api/advisories/${S.scheduled.id}`, { token: S.admin.token }), 200, "get", "/advisories/{id}");

  const upd = expectSpec(await call("PATCH", `/api/advisories/${S.adv.id}`, { token: S.admin.token, body: { level: "critical", message: "Evacuate low-lying houses." } }), 200, "patch", "/advisories/{id}");
  assert.equal(upd.level, "critical");
  expectSpec(await call("PATCH", `/api/advisories/${S.adv.id}`, { token: S.admin.token, body: { expires_at: ago(5 * HOUR) } }), 400, "patch", "/advisories/{id}");
  expectSpec(await call("PATCH", `/api/advisories/${S.adv.id}`, { token: S.alice.token, body: { level: "info" } }), 403, "patch", "/advisories/{id}");
});

test("advisories: end early and delete", async () => {
  await new Promise((r) => setTimeout(r, 1100)); // let starts_at fall behind "now"
  const ended = expectSpec(await call("PATCH", `/api/advisories/${S.cityWide.id}`, { token: S.admin.token, body: { expires_at: new Date().toISOString() } }), 200, "patch", "/advisories/{id}");
  assert.equal(ended.is_active, false);
  expectSpec(await call("DELETE", `/api/advisories/${S.scheduled.id}`, { token: S.alice.token }), 403, "delete", "/advisories/{id}");
  expectSpec(await call("DELETE", `/api/advisories/${S.scheduled.id}`, { token: S.admin.token }), 204, "delete", "/advisories/{id}");
  expectSpec(await call("DELETE", `/api/advisories/${S.scheduled.id}`, { token: S.admin.token }), 404, "delete", "/advisories/{id}");
});

// ---------------------------------------------------------------- assistance requests
const AR = { request_type: "evacuation", description: "Elderly resident cannot leave the house.", contact_number: "09170000000", number_of_people: 2 };

test("assistance requests: create and validate", async () => {
  S.ar = expectSpec(await call("POST", "/api/assistance-requests", { token: S.alice.token, body: { ...AR, street_id: S.A.id, report_id: S.r1.id } }), 201, "post", "/assistance-requests");
  assert.equal(S.ar.status, "open");
  assert.equal(S.ar.coverage_area_id, S.area.id, "coverage area is copied from the street");
  assert.equal(S.ar.requester_id, S.alice.id);
  const bad = (body) => call("POST", "/api/assistance-requests", { token: S.alice.token, body: { ...AR, street_id: S.A.id, ...body } });
  expectSpec(await bad({ contact_number: "abc" }), 400, "post", "/assistance-requests");
  expectSpec(await bad({ number_of_people: 0 }), 400, "post", "/assistance-requests");
  expectSpec(await bad({ description: "no" }), 400, "post", "/assistance-requests");
  expectSpec(await bad({ report_id: S.expiredReport.id }), 400, "post", "/assistance-requests"); // report is on another street
  expectSpec(await bad({ report_id: 9999 }), 404, "post", "/assistance-requests");
  expectSpec(await bad({ street_id: 9999 }), 404, "post", "/assistance-requests");
});

test("assistance requests: only the owner (and admins) can see them", async () => {
  expectSpec(await call("GET", `/api/assistance-requests/${S.ar.id}`, { token: S.alice.token }), 200, "get", "/assistance-requests/{id}");
  expectSpec(await call("GET", `/api/assistance-requests/${S.ar.id}`, { token: S.bob.token }), 404, "get", "/assistance-requests/{id}");
  expectSpec(await call("GET", `/api/assistance-requests/${S.ar.id}`, { token: S.admin.token }), 200, "get", "/assistance-requests/{id}");
  const bob = expectSpec(await call("GET", "/api/assistance-requests", { token: S.bob.token }), 200, "get", "/assistance-requests");
  assert.equal(bob.length, 0);
  const admin = expectSpec(await call("GET", `/api/assistance-requests?status=open&request_type=evacuation&coverage_area_id=${S.area.id}`, { token: S.admin.token }), 200, "get", "/assistance-requests");
  assert.ok(admin.some((r) => r.id === S.ar.id));
  expectSpec(await call("GET", "/api/assistance-requests?status=done", { token: S.admin.token }), 400, "get", "/assistance-requests");
});

test("assistance requests: edit details", async () => {
  const upd = expectSpec(await call("PATCH", `/api/assistance-requests/${S.ar.id}`, { token: S.alice.token, body: { number_of_people: 3 } }), 200, "patch", "/assistance-requests/{id}");
  assert.equal(upd.number_of_people, 3);
  expectSpec(await call("PATCH", `/api/assistance-requests/${S.ar.id}`, { token: S.alice.token, body: { status: "resolved" } }), 400, "patch", "/assistance-requests/{id}");
  expectSpec(await call("PATCH", `/api/assistance-requests/${S.ar.id}`, { token: S.alice.token, body: { street_id: S.B.id } }), 400, "patch", "/assistance-requests/{id}");
  expectSpec(await call("PATCH", `/api/assistance-requests/${S.ar.id}`, { token: S.bob.token, body: { number_of_people: 9 } }), 404, "patch", "/assistance-requests/{id}");
});

test("assistance requests: status transitions", async () => {
  const url = `/api/assistance-requests/${S.ar.id}/status`;
  expectSpec(await call("PATCH", url, { token: S.alice.token, body: { status: "acknowledged" } }), 403, "patch", "/assistance-requests/{id}/status"); // owners may only cancel
  expectSpec(await call("PATCH", url, { token: S.admin.token, body: { status: "resolved" } }), 409, "patch", "/assistance-requests/{id}/status"); // cannot skip steps
  expectSpec(await call("PATCH", url, { token: S.admin.token, body: { status: "pending" } }), 400, "patch", "/assistance-requests/{id}/status");
  const ack = expectSpec(await call("PATCH", url, { token: S.admin.token, body: { status: "acknowledged", status_note: "Rescue team dispatched." } }), 200, "patch", "/assistance-requests/{id}/status");
  assert.equal(ack.handled_by, S.admin.id);
  assert.equal(ack.status_note, "Rescue team dispatched.");
  expectSpec(await call("PATCH", `/api/assistance-requests/${S.ar.id}`, { token: S.alice.token, body: { number_of_people: 4 } }), 409, "patch", "/assistance-requests/{id}"); // owner: only while open
  expectSpec(await call("PATCH", url, { token: S.admin.token, body: { status: "acknowledged" } }), 409, "patch", "/assistance-requests/{id}/status"); // no repeat
  expectSpec(await call("PATCH", url, { token: S.admin.token, body: { status: "in_progress" } }), 200, "patch", "/assistance-requests/{id}/status");
  const done = expectSpec(await call("PATCH", url, { token: S.admin.token, body: { status: "resolved" } }), 200, "patch", "/assistance-requests/{id}/status");
  assert.ok(done.resolved_at);
  expectSpec(await call("PATCH", url, { token: S.admin.token, body: { status: "cancelled" } }), 409, "patch", "/assistance-requests/{id}/status"); // resolved is final
  expectSpec(await call("PATCH", `/api/assistance-requests/${S.ar.id}`, { token: S.admin.token, body: { number_of_people: 1 } }), 409, "patch", "/assistance-requests/{id}");
});

test("assistance requests: owner cancel and delete rules", async () => {
  const mk = async () => expectSpec(await call("POST", "/api/assistance-requests", { token: S.alice.token, body: { ...AR, street_id: S.A.id } }), 201, "post", "/assistance-requests");
  const one = await mk();
  const cancelled = expectSpec(await call("PATCH", `/api/assistance-requests/${one.id}/status`, { token: S.alice.token, body: { status: "cancelled" } }), 200, "patch", "/assistance-requests/{id}/status");
  assert.equal(cancelled.status, "cancelled");
  expectSpec(await call("DELETE", `/api/assistance-requests/${one.id}`, { token: S.alice.token }), 204, "delete", "/assistance-requests/{id}");

  const two = await mk();
  expectSpec(await call("PATCH", `/api/assistance-requests/${two.id}/status`, { token: S.admin.token, body: { status: "acknowledged" } }), 200, "patch", "/assistance-requests/{id}/status");
  expectSpec(await call("DELETE", `/api/assistance-requests/${two.id}`, { token: S.alice.token }), 409, "delete", "/assistance-requests/{id}");
  expectSpec(await call("DELETE", `/api/assistance-requests/${two.id}`, { token: S.bob.token }), 404, "delete", "/assistance-requests/{id}");
  expectSpec(await call("DELETE", `/api/assistance-requests/${two.id}`, { token: S.admin.token }), 204, "delete", "/assistance-requests/{id}");
});

test("deleting a report clears report_id on assistance requests", async () => {
  const report = expectSpec(await call("POST", "/api/reports", { token: S.alice.token, body: { street_id: S.C.id, severity: "low" } }), 201, "post", "/reports");
  const req = expectSpec(await call("POST", "/api/assistance-requests", { token: S.alice.token, body: { ...AR, street_id: S.C.id, report_id: report.id } }), 201, "post", "/assistance-requests");
  expectSpec(await call("DELETE", `/api/reports/${report.id}`, { token: S.alice.token }), 204, "delete", "/reports/{id}");
  const after = expectSpec(await call("GET", `/api/assistance-requests/${req.id}`, { token: S.alice.token }), 200, "get", "/assistance-requests/{id}");
  assert.equal(after.report_id, null);
  expectSpec(await call("DELETE", `/api/streets/${S.C.id}`, { token: S.admin.token }), 409, "delete", "/streets/{id}"); // street has an assistance request
});

// ---------------------------------------------------------------- cascades
test("deleting a coverage area", async () => {
  expectSpec(await call("DELETE", `/api/coverage-areas/${S.area.id}`, { token: S.admin.token }), 409, "delete", "/coverage-areas/{id}"); // has streets
  const x = expectSpec(await call("POST", "/api/coverage-areas", { token: S.admin.token, body: { name: "Temp", barangay: "Temp Barangay", city: "Cagayan de Oro", district: "second_district" } }), 201, "post", "/coverage-areas");
  expectSpec(await call("PUT", "/api/users/me", { token: S.bob.token, body: { coverage_area_id: x.id } }), 200, "put", "/users/me");
  const adv = expectSpec(await call("POST", "/api/advisories", { token: S.admin.token, body: { title: "Temp advisory", message: "Temp message", advisory_type: "general", level: "info", coverage_area_id: x.id, expires_at: new Date(Date.now() + HOUR).toISOString() } }), 201, "post", "/advisories");
  expectSpec(await call("DELETE", `/api/coverage-areas/${x.id}`, { token: S.alice.token }), 403, "delete", "/coverage-areas/{id}");
  expectSpec(await call("DELETE", `/api/coverage-areas/${x.id}`, { token: S.admin.token }), 204, "delete", "/coverage-areas/{id}");
  assert.equal(expectSpec(await call("GET", "/api/users/me", { token: S.bob.token }), 200, "get", "/users/me").coverage_area_id, null);
  assert.equal(expectSpec(await call("GET", `/api/advisories/${adv.id}`, { token: S.admin.token }), 200, "get", "/advisories/{id}").coverage_area_id, null);
});

test("deleting a user keeps their records", async () => {
  const dave = await register("Dave");
  const report = expectSpec(await call("POST", "/api/reports", { token: dave.token, body: { street_id: S.A.id, severity: "low" } }), 201, "post", "/reports");
  const req = expectSpec(await call("POST", "/api/assistance-requests", { token: dave.token, body: { ...AR, street_id: S.A.id } }), 201, "post", "/assistance-requests");
  const adv = expectSpec(await call("POST", "/api/advisories", { token: S.carol.token, body: { title: "By carol", message: "From admin carol", advisory_type: "general", level: "info", expires_at: new Date(Date.now() + HOUR).toISOString() } }), 201, "post", "/advisories");

  expectSpec(await call("DELETE", `/api/users/${dave.id}`, { token: S.alice.token }), 403, "delete", "/users/{id}");
  expectSpec(await call("DELETE", `/api/users/${dave.id}`, { token: S.admin.token }), 204, "delete", "/users/{id}");
  expectSpec(await call("DELETE", `/api/users/${dave.id}`, { token: S.admin.token }), 404, "delete", "/users/{id}");
  expectSpec(await call("GET", "/api/users/me", { token: dave.token }), 401, "get", "/users/me"); // old token stops working

  assert.equal(expectSpec(await call("GET", `/api/reports/${report.id}`, { token: S.admin.token }), 200, "get", "/reports/{id}").reporter_id, null);
  const after = expectSpec(await call("GET", `/api/assistance-requests/${req.id}`, { token: S.admin.token }), 200, "get", "/assistance-requests/{id}");
  assert.equal(after.requester_id, null);
  assert.equal(after.status, "cancelled", "open requests of a deleted user are cancelled");

  expectSpec(await call("DELETE", `/api/users/${S.carol.id}`, { token: S.admin.token }), 204, "delete", "/users/{id}");
  assert.equal(expectSpec(await call("GET", `/api/advisories/${adv.id}`, { token: S.admin.token }), 200, "get", "/advisories/{id}").created_by, null);
});

// ---------------------------------------------------------------- plumbing
test("plumbing: JSON errors, CORS and the Swagger UI", async () => {
  const badJson = await call("POST", "/api/auth/login", { raw: "{not json" });
  assert.equal(badJson.status, 400);
  assert.deepEqual(Object.keys(badJson.body).sort(), ["details", "error", "message", "status"]);
  const unknown = await call("GET", "/api/does-not-exist", { token: S.alice.token });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, "Not Found");
  const preflight = await fetch(`${base}/api/reports`, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  const ui = await fetch(`${base}/api/`);
  assert.equal(ui.status, 200);
  assert.match(await ui.text(), /swagger/i);
});
