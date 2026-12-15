"use strict";

// Advisories. Owner: Denz Macasero.
const router = require("express").Router();
const db = require("../db");
const { authenticate, requireAdmin, isAdmin } = require("../auth");
const { validateBody, parseQuery, parseId, paginate, PAGING, nowIso } = require("../validate");
const { badRequest, notFound } = require("../errors");
const { advisoryView, advisoryIsActive, find } = require("../views");

const TYPES = ["rain", "flood_warning", "evacuation", "general"];
const LEVELS = ["info", "watch", "warning", "critical"];

const FIELDS = {
  title: { type: "string", min: 3, max: 150 },
  message: { type: "string", min: 3, max: 1000 },
  advisory_type: { type: "string", enum: TYPES },
  level: { type: "string", enum: LEVELS },
  coverage_area_id: { type: "integer", min: 1, nullable: true }, // null = city-wide
  starts_at: { type: "string", format: "date-time" },
  expires_at: { type: "string", format: "date-time" },
};
const CREATE = {
  ...FIELDS,
  title: { ...FIELDS.title, required: true },
  message: { ...FIELDS.message, required: true },
  advisory_type: { ...FIELDS.advisory_type, required: true },
  level: { ...FIELDS.level, required: true },
  expires_at: { ...FIELDS.expires_at, required: true },
};

function checkArea(id) {
  if (id != null && !find.area(id)) throw notFound("Coverage area not found.");
}

function checkWindow(startsAt, expiresAt) {
  if (Date.parse(expiresAt) <= Date.parse(startsAt)) {
    throw badRequest("Validation failed.", [{ field: "expires_at", issue: "must be later than starts_at" }]);
  }
}

router.get("/", authenticate, (req, res) => {
  const q = parseQuery(req.query, {
    ...PAGING,
    coverage_area_id: { type: "integer", min: 1 },
    advisory_type: { type: "enum", values: TYPES },
    include_expired: { type: "boolean", default: false },
  });
  const now = Date.now();
  const showAll = q.include_expired && isAdmin(req.user); // ignored for commuters
  const list = db.state.advisories
    .filter(
      (a) =>
        (showAll || advisoryIsActive(a, now)) &&
        (!q.coverage_area_id || a.coverage_area_id === q.coverage_area_id || a.coverage_area_id == null) &&
        (!q.advisory_type || a.advisory_type === q.advisory_type)
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
  res.json(paginate(list, q, res).map((a) => advisoryView(a, now)));
});

router.post("/", authenticate, requireAdmin, (req, res) => {
  const b = validateBody(req.body, CREATE);
  checkArea(b.coverage_area_id);
  const now = nowIso();
  const startsAt = b.starts_at ?? now;
  checkWindow(startsAt, b.expires_at);
  const advisory = {
    id: db.nextId("advisories"),
    title: b.title,
    message: b.message,
    advisory_type: b.advisory_type,
    level: b.level,
    coverage_area_id: b.coverage_area_id ?? null,
    created_by: req.user.id,
    starts_at: startsAt,
    expires_at: b.expires_at,
    created_at: now,
    updated_at: now,
  };
  db.state.advisories.push(advisory);
  db.save();
  res.status(201).json(advisoryView(advisory));
});

router.get("/:id", authenticate, (req, res) => {
  const advisory = find.advisory(parseId(req.params.id));
  // Commuters can only read advisories that are currently active.
  if (!advisory || (!isAdmin(req.user) && !advisoryIsActive(advisory))) throw notFound("Advisory not found.");
  res.json(advisoryView(advisory));
});

router.patch("/:id", authenticate, requireAdmin, (req, res) => {
  const advisory = find.advisory(parseId(req.params.id));
  if (!advisory) throw notFound("Advisory not found.");
  const b = validateBody(req.body, FIELDS, { partial: true });
  checkArea(b.coverage_area_id);
  checkWindow(b.starts_at ?? advisory.starts_at, b.expires_at ?? advisory.expires_at);
  Object.assign(advisory, b);
  advisory.updated_at = nowIso();
  db.save();
  res.json(advisoryView(advisory));
});

router.delete("/:id", authenticate, requireAdmin, (req, res) => {
  const advisory = find.advisory(parseId(req.params.id));
  if (!advisory) throw notFound("Advisory not found.");
  db.state.advisories = db.state.advisories.filter((a) => a.id !== advisory.id);
  db.save();
  res.status(204).end();
});

module.exports = router;
