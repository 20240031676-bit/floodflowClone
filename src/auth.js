"use strict";

const crypto = require("crypto");
const db = require("./db");
const { unauthorized, forbidden } = require("./errors");

// JWT (HS256) and password hashing are built on Node's own `crypto` module, so the
// project needs no extra packages. Set JWT_SECRET in the environment for real use.
const SECRET = process.env.JWT_SECRET || "floodflow-dev-secret-change-me";
const TOKEN_TTL_SECONDS = 24 * 60 * 60;

const b64 = (value) => Buffer.from(value).toString("base64url");

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split("$");
  if (alg !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function sign(data) {
  return crypto.createHmac("sha256", SECRET).update(data).digest("base64url");
}

function signToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(JSON.stringify({ sub: user.id, role: user.role, iat: now, exp: now + TOKEN_TTL_SECONDS }));
  return `${header}.${payload}.${sign(`${header}.${payload}`)}`;
}

function verifyToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expected = sign(`${header}.${payload}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    if (JSON.parse(Buffer.from(header, "base64url").toString()).alg !== "HS256") return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (typeof claims.exp !== "number" || claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

// Express middleware. The user is looked up on every request, so a role change
// or a deleted account takes effect immediately.
function authenticate(req, res, next) {
  const match = /^Bearer (.+)$/i.exec(req.get("authorization") || "");
  if (!match) throw unauthorized();
  const claims = verifyToken(match[1]);
  if (!claims) throw unauthorized();
  const user = db.state.users.find((u) => u.id === claims.sub);
  if (!user) throw unauthorized();
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user.role !== "admin") throw forbidden();
  next();
}

const isAdmin = (user) => user.role === "admin";

module.exports = { hashPassword, verifyPassword, signToken, verifyToken, authenticate, requireAdmin, isAdmin };
