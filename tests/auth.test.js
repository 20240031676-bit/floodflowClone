"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

process.env.DB_FILE = "";
process.env.SEED_SAMPLE = "false";
process.env.JWT_SECRET = "test-secret-for-auth";

const auth = require("../src/auth");

test("password hashes are salted, verifiable, and reject wrong passwords", () => {
  const first = auth.hashPassword("StrongPass!1");
  const second = auth.hashPassword("StrongPass!1");
  assert.match(first, /^scrypt\$/);
  assert.notEqual(first, second);
  assert.equal(auth.verifyPassword("StrongPass!1", first), true);
  assert.equal(auth.verifyPassword("WrongPass!1", first), false);
  assert.equal(auth.verifyPassword("StrongPass!1", "plain-text"), false);
});

test("JWT signing, verification, tampering, malformed tokens, and role helpers work", () => {
  const token = auth.signToken({ id: 7, role: "civilian" });
  assert.equal(auth.verifyToken(token).sub, 7);
  assert.equal(auth.verifyToken(token).role, "civilian");
  assert.equal(auth.verifyToken(`${token}x`), null);
  assert.equal(auth.verifyToken("not.a.token"), null);
  assert.equal(auth.verifyToken(""), null);
  assert.equal(auth.isAdmin({ role: "admin" }), true);
  assert.equal(auth.isAdmin({ role: "civilian" }), false);

  const claims = auth.verifyToken(token);
  assert.equal(typeof claims.iat, "number");
  assert.equal(typeof claims.exp, "number");
  assert.ok(claims.exp > claims.iat);
});

test("authenticate middleware rejects missing, invalid, and deleted users", () => {
  const db = require("../src/db");
  db.state.users = [{ id: 7, name: "User", email: "user@example.test", password_hash: "unused", role: "civilian" }];
  const token = auth.signToken(db.state.users[0]);

  const missing = { get: () => undefined };
  assert.throws(() => auth.authenticate(missing, {}, () => {}), (error) => error.status === 401);

  const invalid = { get: () => "Bearer invalid-token" };
  assert.throws(() => auth.authenticate(invalid, {}, () => {}), (error) => error.status === 401);

  let nextCalled = false;
  const valid = { get: () => `Bearer ${token}` };
  auth.authenticate(valid, {}, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(valid.user.id, 7);

  db.state.users = [];
  const deleted = { get: () => `Bearer ${token}` };
  assert.throws(() => auth.authenticate(deleted, {}, () => {}), (error) => error.status === 401);
});
