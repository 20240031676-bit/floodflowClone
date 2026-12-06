"use strict";

// Streets, flood status and bypass suggestions. Owner: Andrei Nacaya.
const router = require("express").Router();
const db = require("../db");
const { authenticate, requireAdmin, isAdmin } = require("../auth");
const { validateBody, parseQuery, parseId, paginate, PAGING, nowIso, toIso } = require("../validate");
const { badRequest, notFound, conflict } = require("../errors");
const { streetView, find } = require("../views");
const { computeFloodStatus, reportsWord } = require("../floodStatus");

const FLOOD_LEVELS = ["no_recent_reports", "clear", "low", "moderate", "high", "severe"];

const STREET_FIELDS = {
  name: { type: "string", min: 2, max: 150 },
  coverage_area_id: { type: "integer", min: 1 },
  latitude: { type: "number", min: -90, max: 90 },
  longitude: { type: "number", min: -180, max: 180 },
  connected_street_ids: { type: "integerArray", min: 1 },
  is_active: { type: "boolean" },
};
const STREET_CREATE = {
  ...STREET_FIELDS,
  name: { ...STREET_FIELDS.name, required: true },
  coverage_area_id: { ...STREET_FIELDS.coverage_area_id, required: true },
};

// A street must belong to an existing (404), active (409) coverage area.
function requireActiveArea(id) {
  const area = find.area(id);
  if (!area) throw notFound("Coverage area not found.");
  if (!area.is_active) throw conflict("That coverage area is inactive.");
}

// Connected streets must exist and cannot include the street itself.
function checkConnections(ids, selfId) {
  if (selfId !== undefined && ids.includes(selfId)) {
    throw badRequest("Validation failed.", [{ field: "connected_street_ids", issue: "a street cannot connect to itself" }]);
  }
  const missing = ids.filter((id) => !find.street(id));
  if (missing.length) throw notFound(`Connected street(s) not found: ${missing.join(", ")}.`);
}

// Inactive streets are hidden from commuters.
const visible = (street, user) => street && (street.is_active || isAdmin(user));

router.get("/", authenticate, (req, res) => {
  const q = parseQuery(req.query, {
    ...PAGING,
    coverage_area_id: { type: "integer", min: 1 },
    q: { type: "string", max: 100 },
    flood_level: { type: "enum", values: FLOOD_LEVELS },
  });
  const now = Date.now();
  const needle = q.q ? q.q.toLowerCase() : null;
  const views = db.state.streets
    .filter(
      (s) =>
        visible(s, req.user) &&
        (!q.coverage_area_id || s.coverage_area_id === q.coverage_area_id) &&
        (!needle || s.name.toLowerCase().includes(needle))
    )
    .map((s) => streetView(s, now))
    .filter((v) => !q.flood_level || v.flood_status.level === q.flood_level);
  res.json(paginate(views, q, res));
});

router.post("/", authenticate, requireAdmin, (req, res) => {
  const b = validateBody(req.body, STREET_CREATE);
  requireActiveArea(b.coverage_area_id);
  if (b.connected_street_ids) checkConnections(b.connected_street_ids);
  const street = {
    id: db.nextId("streets"),
    name: b.name,
    coverage_area_id: b.coverage_area_id,
    latitude: b.latitude ?? null,
    longitude: b.longitude ?? null,
    connected_street_ids: b.connected_street_ids ?? [],
    is_active: b.is_active ?? true,
    created_at: nowIso(),
  };
  db.state.streets.push(street);
  db.save();
  res.status(201).json(streetView(street));
});

router.get("/:id", authenticate, (req, res) => {
  const street = find.street(parseId(req.params.id));
  if (!visible(street, req.user)) throw notFound("Street not found.");
  res.json(streetView(street));
});

router.patch("/:id", authenticate, requireAdmin, (req, res) => {
  const street = find.street(parseId(req.params.id));
  if (!street) throw notFound("Street not found.");
  // `flood_status` is not in the schema, so sending it is rejected with 400.
  const b = validateBody(req.body, STREET_FIELDS, { partial: true });
  if (b.coverage_area_id !== undefined && b.coverage_area_id !== street.coverage_area_id) {
    requireActiveArea(b.coverage_area_id);
  }
  if (b.connected_street_ids) checkConnections(b.connected_street_ids, street.id);
  Object.assign(street, b); // existing reports are not touched when a street moves areas
  db.save();
  res.json(streetView(street));
});

router.delete("/:id", authenticate, requireAdmin, (req, res) => {
  const street = find.street(parseId(req.params.id));
  if (!street) throw notFound("Street not found.");
  if (db.state.reports.some((r) => r.street_id === street.id) || db.state.assistanceRequests.some((r) => r.street_id === street.id)) {
    throw conflict("This street has flood reports or assistance requests. Set is_active to false with PATCH instead.");
  }
  for (const s of db.state.streets) {
    s.connected_street_ids = s.connected_street_ids.filter((id) => id !== street.id);
  }
  db.state.streets = db.state.streets.filter((s) => s.id !== street.id);
  db.save();
  res.status(204).end();
});

// Bypass suggestions: suggestions only, never "safe". Candidates are the active streets in
// connected_street_ids. high/severe are excluded; the rest are ordered clear, low, moderate,
// then no_recent_reports (unknown).
const BYPASS_ORDER = ["clear", "low", "moderate", "no_recent_reports"];

router.get("/:id/bypasses", authenticate, (req, res) => {
  const street = find.street(parseId(req.params.id));
  if (!visible(street, req.user)) throw notFound("Street not found.");
  const now = Date.now();

  const suggestions = street.connected_street_ids
    .map((id) => find.street(id))
    .filter((s) => s && s.is_active)
    .map((s) => ({ street: s, status: computeFloodStatus(s.id, now) }))
    .filter(({ status }) => BYPASS_ORDER.includes(status.level))
    .sort((a, b) => BYPASS_ORDER.indexOf(a.status.level) - BYPASS_ORDER.indexOf(b.status.level) || a.street.id - b.street.id)
    .map(({ street: s, status }) => ({
      street_id: s.id,
      name: s.name,
      level: status.level,
      active_report_count: status.active_report_count,
      last_updated: status.last_updated,
      note:
        status.level === "no_recent_reports"
          ? "No recent reports for this street. That means unknown, not safe."
          : status.level === "clear"
            ? "Recent reports say flooding has cleared."
            : `Based on ${reportsWord(status.active_report_count)} from the last 6 hours.`,
    }));

  res.json({
    street_id: street.id,
    computed_at: toIso(now),
    disclaimer:
      "Suggestions are based on recent community reports and may be outdated. Check conditions yourself before travelling.",
    suggestions,
  });
});

module.exports = router;
