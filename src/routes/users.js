"use strict";

// Users. Owner: Mark Dichos.
const router = require("express").Router();
const db = require("../db");
const { authenticate, requireAdmin } = require("../auth");
const { validateBody, parseQuery, parseId, paginate, PAGING, nowIso } = require("../validate");
const { notFound, conflict } = require("../errors");
const { userView, find } = require("../views");

const ROLES = ["commuter", "admin"];

const SELF_UPDATE = {
  name: { type: "string", min: 2, max: 100 },
  email: { type: "string", format: "email" },
  coverage_area_id: { type: "integer", min: 1, nullable: true },
};
const ADMIN_UPDATE = { ...SELF_UPDATE, role: { type: "string", enum: ROLES } };

// Checks shared by PUT /users/me and PUT /users/{id}; throws before anything is changed.
function checkUserChanges(user, b) {
  if (b.email !== undefined && db.state.users.some((u) => u.id !== user.id && u.email === b.email)) {
    throw conflict("That email is already registered.");
  }
  if (b.coverage_area_id != null && !find.area(b.coverage_area_id)) throw notFound("Coverage area not found.");
}

router.get("/", authenticate, requireAdmin, (req, res) => {
  const q = parseQuery(req.query, {
    ...PAGING,
    role: { type: "enum", values: ROLES },
    coverage_area_id: { type: "integer", min: 1 },
  });
  const users = db.state.users.filter(
    (u) => (!q.role || u.role === q.role) && (!q.coverage_area_id || u.coverage_area_id === q.coverage_area_id)
  );
  res.json(paginate(users, q, res).map(userView));
});

// /me must be declared before /:id
router.get("/me", authenticate, (req, res) => {
  res.json(userView(req.user));
});

router.put("/me", authenticate, (req, res) => {
  const b = validateBody(req.body, SELF_UPDATE, { partial: true });
  checkUserChanges(req.user, b);
  Object.assign(req.user, b);
  db.save();
  res.json(userView(req.user));
});

router.get("/:id", authenticate, requireAdmin, (req, res) => {
  const user = find.user(parseId(req.params.id));
  if (!user) throw notFound("User not found.");
  res.json(userView(user));
});

router.put("/:id", authenticate, requireAdmin, (req, res) => {
  const user = find.user(parseId(req.params.id));
  if (!user) throw notFound("User not found.");
  const b = validateBody(req.body, ADMIN_UPDATE, { partial: true });
  if (user.id === req.user.id && b.role === "commuter" && user.role === "admin") {
    throw conflict("Admins cannot remove their own admin role.");
  }
  checkUserChanges(user, b);
  Object.assign(user, b);
  db.save();
  res.json(userView(user));
});

router.delete("/:id", authenticate, requireAdmin, (req, res) => {
  const user = find.user(parseId(req.params.id));
  if (!user) throw notFound("User not found.");
  if (user.id === req.user.id) throw conflict("Admins cannot delete their own account.");

  const now = nowIso();
  // Keep their records but detach them from the deleted account.
  for (const r of db.state.reports) {
    if (r.reporter_id === user.id) r.reporter_id = null;
    if (r.verified_by === user.id) r.verified_by = null;
  }
  for (const a of db.state.advisories) {
    if (a.created_by === user.id) a.created_by = null;
  }
  for (const ar of db.state.assistanceRequests) {
    if (ar.requester_id === user.id) {
      if (ar.status === "open") {
        ar.status = "cancelled";
        ar.updated_at = now;
      }
      ar.requester_id = null;
    }
    if (ar.handled_by === user.id) ar.handled_by = null;
  }
  db.state.users = db.state.users.filter((u) => u.id !== user.id);
  db.save();
  res.status(204).end();
});

module.exports = router;
