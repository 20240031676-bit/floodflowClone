"use strict";

// Auth. Owner: Mark Dichos.
const router = require("express").Router();
const db = require("../db");
const { hashPassword, verifyPassword, signToken } = require("../auth");
const { validateBody, nowIso } = require("../validate");
const { badRequest, unauthorized, conflict } = require("../errors");
const { userView } = require("../views");

const REGISTER = {
  name: { type: "string", required: true, min: 2, max: 100 },
  email: { type: "string", required: true, format: "email" },
  password: { type: "string", required: true, min: 8, max: 72, noTrim: true },
  coverage_area_id: { type: "integer", min: 1, nullable: true },
};

const LOGIN = {
  email: { type: "string", required: true, format: "email" },
  password: { type: "string", required: true, noTrim: true },
};

router.post("/register", (req, res) => {
  const b = validateBody(req.body, REGISTER);
  if (db.state.users.some((u) => u.email === b.email)) throw conflict("That email is already registered.");
  if (b.coverage_area_id != null && !db.state.coverageAreas.some((a) => a.id === b.coverage_area_id)) {
    throw badRequest("Validation failed.", [{ field: "coverage_area_id", issue: "does not match an existing coverage area" }]);
  }
  const user = {
    id: db.nextId("users"),
    name: b.name,
    email: b.email,
    password_hash: hashPassword(b.password),
    role: "commuter", // admins are created by promoting a user with PUT /users/{id}
    coverage_area_id: b.coverage_area_id ?? null,
    created_at: nowIso(),
  };
  db.state.users.push(user);
  db.save();
  res.status(201).json({ token: signToken(user), user: userView(user) });
});

router.post("/login", (req, res) => {
  const b = validateBody(req.body, LOGIN);
  const user = db.state.users.find((u) => u.email === b.email);
  if (!user || !verifyPassword(b.password, user.password_hash)) throw unauthorized("Invalid email or password.");
  res.json({ token: signToken(user), user: userView(user) });
});

module.exports = router;
