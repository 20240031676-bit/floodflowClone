"use strict";

// Flood reports (main resource) and their verification. Owner: Andrei Nacaya.
const router = require("express").Router();
const db = require("../db");
const { authenticate, requireAdmin, isAdmin } = require("../auth");
const { validateBody, parseQuery, parseId, paginate, PAGING, nowIso, toIso } = require("../validate");
const { badRequest, forbidden, notFound, conflict } = require("../errors");
const { reportView, find } = require("../views");
const { REPORT_TTL_MS } = require("../floodStatus");

const SEVERITIES = ["low", "moderate", "high", "severe"];
const STATUSES = ["pending", "verified", "rejected", "resolved"];

const CREATE = {
  street_id: { type: "integer", required: true, min: 1 },
  severity: { type: "string", required: true, enum: SEVERITIES },
  description: { type: "string", max: 500 },
  observed_at: { type: "string", format: "date-time" },
};
// street_id, reporter_id and the verification fields are not here, so they cannot be changed.
const UPDATE = {
  severity: { type: "string", enum: SEVERITIES },
  description: { type: "string", max: 500 },
  observed_at: { type: "string", format: "date-time" },
  status: { type: "string", enum: ["resolved"] },
};
const VERIFY = {
  decision: { type: "string", required: true, enum: ["verified", "rejected"] },
  reason: { type: "string", max: 300 },
};

// observed_at must not be in the future (60 s clock tolerance) or older than 24 hours.
function checkObservedAt(iso) {
  const t = Date.parse(iso);
  const now = Date.now();
  if (t > now + 60 * 1000) return "must not be in the future";
  if (t < now - 24 * 60 * 60 * 1000) return "must not be older than 24 hours";
  return null;
}

const expiresFrom = (observedIso) => toIso(Date.parse(observedIso) + REPORT_TTL_MS);

// Commuters can read any non-rejected report and their own rejected reports. Admins can read all.
const canRead = (report, user) => isAdmin(user) || report.status !== "rejected" || report.reporter_id === user.id;

function loadReport(req) {
  const report = find.report(parseId(req.params.id));
  if (!report || !canRead(report, req.user)) throw notFound("Report not found.");
  return report;
}

router.get("/", authenticate, (req, res) => {
  const q = parseQuery(req.query, {
    ...PAGING,
    street_id: { type: "integer", min: 1 },
    coverage_area_id: { type: "integer", min: 1 },
    status: { type: "enum", values: STATUSES },
    severity: { type: "enum", values: SEVERITIES },
    active: { type: "boolean", default: true },
    mine: { type: "boolean", default: false },
  });
  const me = req.user;
  const now = Date.now();
  // Filtering by status without saying `active` lets admins list e.g. rejected reports.
  const applyActive = q.active && !(q.status && req.query.active === undefined);

  const reports = db.state.reports
    .filter((r) => {
      if (!canRead(r, me)) return false;
      if (q.street_id && r.street_id !== q.street_id) return false;
      if (q.coverage_area_id) {
        const street = find.street(r.street_id);
        if (!street || street.coverage_area_id !== q.coverage_area_id) return false;
      }
      if (q.status && r.status !== q.status) return false;
      if (q.severity && r.severity !== q.severity) return false;
      if (q.mine && r.reporter_id !== me.id) return false;
      if (applyActive) {
        if (Date.parse(r.expires_at) <= now) return false;
        // Rejected reports are not "active"; only their owner still sees them in the default list.
        if (r.status === "rejected" && (isAdmin(me) || r.reporter_id !== me.id)) return false;
      }
      return true;
    })
    .sort((a, b) => Date.parse(b.observed_at) - Date.parse(a.observed_at) || b.id - a.id);

  res.json(paginate(reports, q, res).map((r) => reportView(r, now)));
});

router.post("/", authenticate, (req, res) => {
  const b = validateBody(req.body, CREATE);
  const street = find.street(b.street_id);
  if (!street || !street.is_active) throw notFound("Street not found or not active.");
  const observedAt = b.observed_at ?? nowIso();
  if (b.observed_at) {
    const issue = checkObservedAt(observedAt);
    if (issue) throw badRequest("Validation failed.", [{ field: "observed_at", issue }]);
  }
  const now = nowIso();
  const report = {
    id: db.nextId("reports"),
    street_id: street.id,
    reporter_id: req.user.id,
    severity: b.severity,
    description: b.description ?? null,
    observed_at: observedAt,
    expires_at: expiresFrom(observedAt),
    status: "pending",
    verified_by: null,
    verified_at: null,
    verification_reason: null,
    resolved_at: null,
    created_at: now,
    updated_at: now,
  };
  db.state.reports.push(report);
  db.save();
  res.status(201).json(reportView(report)); // street flood_status is computed from reports, so it is already current
});

router.get("/:id", authenticate, (req, res) => {
  res.json(reportView(loadReport(req)));
});

router.patch("/:id/verification", authenticate, requireAdmin, (req, res) => {
  const report = find.report(parseId(req.params.id));
  if (!report) throw notFound("Report not found.");
  const b = validateBody(req.body, VERIFY);
  if (b.decision === "rejected" && !b.reason) {
    throw badRequest("Validation failed.", [{ field: "reason", issue: "is required when decision is rejected" }]);
  }
  if (report.status === "resolved") throw conflict("A resolved report cannot be verified or rejected.");
  if (report.status === b.decision) throw conflict(`The report is already ${b.decision}.`);
  // Remaining transitions: pending -> verified/rejected, verified -> rejected, rejected -> verified.
  const now = nowIso();
  report.status = b.decision;
  report.verified_by = req.user.id;
  report.verified_at = now;
  report.verification_reason = b.reason ?? null;
  report.updated_at = now;
  db.save();
  res.json(reportView(report));
});

router.patch("/:id", authenticate, (req, res) => {
  const report = loadReport(req);
  const admin = isAdmin(req.user);
  if (!admin && report.reporter_id !== req.user.id) throw forbidden("Only the owner or an admin can edit this report.");
  const b = validateBody(req.body, UPDATE, { partial: true });

  const editsContent = ["severity", "description", "observed_at"].some((f) => f in b);
  if (!admin && editsContent && report.status !== "pending") {
    throw forbidden("Owners can only edit a report while it is pending.");
  }
  if (b.status === "resolved" && (report.status === "rejected" || report.status === "resolved")) {
    throw conflict(`A ${report.status} report cannot be marked resolved.`);
  }
  if (b.observed_at) {
    const issue = checkObservedAt(b.observed_at);
    if (issue) throw badRequest("Validation failed.", [{ field: "observed_at", issue }]);
  }

  const now = nowIso();
  for (const field of ["severity", "description", "observed_at"]) {
    if (field in b) report[field] = b[field];
  }
  if (b.observed_at) report.expires_at = expiresFrom(b.observed_at);
  if (b.status === "resolved") {
    report.status = "resolved";
    report.resolved_at = now;
  }
  report.updated_at = now;
  db.save();
  res.json(reportView(report));
});

router.delete("/:id", authenticate, (req, res) => {
  const report = loadReport(req);
  if (!isAdmin(req.user)) {
    if (report.reporter_id !== req.user.id || report.status !== "pending") {
      throw forbidden("You can only delete your own pending reports.");
    }
  }
  for (const ar of db.state.assistanceRequests) {
    if (ar.report_id === report.id) ar.report_id = null;
  }
  db.state.reports = db.state.reports.filter((r) => r.id !== report.id);
  db.save();
  res.status(204).end();
});

module.exports = router;
