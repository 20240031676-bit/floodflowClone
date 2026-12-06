"use strict";

// Coverage Areas. Owner: Dann Roa.
const router = require("express").Router();
const db = require("../db");
const { authenticate, requireAdmin, isAdmin } = require("../auth");
const { validateBody, parseQuery, parseId, paginate, PAGING, nowIso } = require("../validate");
const { notFound, conflict } = require("../errors");
const { areaView, find } = require("../views");

const DISTRICTS = ["first_district", "second_district"];

const AREA_INPUT = {
  name: { type: "string", required: true, min: 2, max: 100 },
  barangay: { type: "string", required: true, min: 2, max: 100 },
  city: { type: "string", required: true, min: 2, max: 100 },
  district: { type: "string", required: true, enum: DISTRICTS },
  is_coastal_riverfront: { type: "boolean" },
  description: { type: "string", max: 500, nullable: true },
  is_active: { type: "boolean" },
};

const sameBarangay = (a, b) =>
  a.barangay.toLowerCase() === b.barangay.toLowerCase() && a.city.toLowerCase() === b.city.toLowerCase();

router.get("/", authenticate, (req, res) => {
  const q = parseQuery(req.query, {
    ...PAGING,
    district: { type: "enum", values: DISTRICTS },
    is_coastal_riverfront: { type: "boolean" },
    include_inactive: { type: "boolean", default: false },
  });
  const showInactive = q.include_inactive && isAdmin(req.user); // ignored for commuters
  const areas = db.state.coverageAreas.filter(
    (a) =>
      (showInactive || a.is_active) &&
      (!q.district || a.district === q.district) &&
      (q.is_coastal_riverfront === undefined || a.is_coastal_riverfront === q.is_coastal_riverfront)
  );
  res.json(paginate(areas, q, res).map(areaView));
});

router.post("/", authenticate, requireAdmin, (req, res) => {
  const b = validateBody(req.body, AREA_INPUT);
  if (db.state.coverageAreas.some((a) => sameBarangay(a, b))) {
    throw conflict("That barangay is already a coverage area.");
  }
  const area = {
    id: db.nextId("coverageAreas"),
    name: b.name,
    barangay: b.barangay,
    city: b.city,
    district: b.district,
    is_coastal_riverfront: b.is_coastal_riverfront ?? false,
    description: b.description ?? null,
    is_active: b.is_active ?? true,
    created_at: nowIso(),
  };
  db.state.coverageAreas.push(area);
  db.save();
  res.status(201).json(areaView(area));
});

router.get("/:id", authenticate, (req, res) => {
  const area = find.area(parseId(req.params.id));
  // Inactive areas are hidden from commuters.
  if (!area || (!area.is_active && !isAdmin(req.user))) throw notFound("Coverage area not found.");
  res.json(areaView(area));
});

router.put("/:id", authenticate, requireAdmin, (req, res) => {
  const area = find.area(parseId(req.params.id));
  if (!area) throw notFound("Coverage area not found.");
  const b = validateBody(req.body, AREA_INPUT);
  if (db.state.coverageAreas.some((a) => a.id !== area.id && sameBarangay(a, b))) {
    throw conflict("That barangay is already a coverage area.");
  }
  // Full replacement: anything not sent goes back to its default.
  Object.assign(area, {
    name: b.name,
    barangay: b.barangay,
    city: b.city,
    district: b.district,
    is_coastal_riverfront: b.is_coastal_riverfront ?? false,
    description: b.description ?? null,
    is_active: b.is_active ?? true,
  });
  db.save();
  res.json(areaView(area));
});

router.delete("/:id", authenticate, requireAdmin, (req, res) => {
  const area = find.area(parseId(req.params.id));
  if (!area) throw notFound("Coverage area not found.");
  if (db.state.streets.some((s) => s.coverage_area_id === area.id)) {
    throw conflict("This coverage area still has streets. Deactivate it with PUT instead.");
  }
  for (const u of db.state.users) if (u.coverage_area_id === area.id) u.coverage_area_id = null;
  for (const a of db.state.advisories) if (a.coverage_area_id === area.id) a.coverage_area_id = null; // becomes city-wide
  db.state.coverageAreas = db.state.coverageAreas.filter((a) => a.id !== area.id);
  db.save();
  res.status(204).end();
});

module.exports = router;
