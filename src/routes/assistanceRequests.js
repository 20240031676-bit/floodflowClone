"use strict";

// Assistance requests. Owner: Denz Macasero.
const router = require("express").Router();
const db = require("../db");
const { authenticate, isAdmin } = require("../auth");
const { validateBody, parseQuery, parseId, paginate, PAGING, nowIso } = require("../validate");
const { badRequest, forbidden, notFound, conflict } = require("../errors");
const { assistanceView, find } = require("../views");

const TYPES = ["rescue", "evacuation", "medical", "supplies", "other"];
const STATUSES = ["open", "acknowledged", "in_progress", "resolved", "cancelled"];

const PHONE = { pattern: /^[0-9+() -]{7,20}$/, patternMessage: "must be 7 to 20 characters: digits, +, (, ), spaces or -" };
const DETAILS = {
  request_type: { type: "string", enum: TYPES },
  description: { type: "string", min: 5, max: 500 },
  contact_number: { type: "string", ...PHONE },
  number_of_people: { type: "integer", min: 1, max: 100 },
};
const CREATE = {
  street_id: { type: "integer", required: true, min: 1 },
  report_id: { type: "integer", min: 1, nullable: true },
  request_type: { ...DETAILS.request_type, required: true },
  description: { ...DETAILS.description, required: true },
  contact_number: { ...DETAILS.contact_number, required: true },
  number_of_people: { ...DETAILS.number_of_people, required: true },
};
// Status, street_id and ownership are not here, so they cannot be changed by PATCH /{id}.
const STATUS_CHANGE = {
  status: { type: "string", required: true, enum: ["acknowledged", "in_progress", "resolved", "cancelled"] },
  status_note: { type: "string", max: 300 },
};

const FINAL = ["resolved", "cancelled"];
// open -> acknowledged -> in_progress -> resolved, and any non-final status -> cancelled. Never backwards.
const NEXT = { open: "acknowledged", acknowledged: "in_progress", in_progress: "resolved" };
const canMove = (from, to) => !FINAL.includes(from) && (to === "cancelled" || NEXT[from] === to);

// Commuters only ever see their own requests; for anyone else's it behaves as "not found".
function loadRequest(req) {
  const request = find.assistance(parseId(req.params.id));
  if (!request || (!isAdmin(req.user) && request.requester_id !== req.user.id)) {
    throw notFound("Assistance request not found.");
  }
  return request;
}

router.get("/", authenticate, (req, res) => {
  const q = parseQuery(req.query, {
    ...PAGING,
    status: { type: "enum", values: STATUSES },
    request_type: { type: "enum", values: TYPES },
    coverage_area_id: { type: "integer", min: 1 },
  });
  const admin = isAdmin(req.user);
  const list = db.state.assistanceRequests
    .filter(
      (r) =>
        (admin || r.requester_id === req.user.id) &&
        (!q.status || r.status === q.status) &&
        (!q.request_type || r.request_type === q.request_type) &&
        (!admin || !q.coverage_area_id || r.coverage_area_id === q.coverage_area_id) // area filter ignored for commuters
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
  res.json(paginate(list, q, res).map(assistanceView));
});

router.post("/", authenticate, (req, res) => {
  const b = validateBody(req.body, CREATE);
  const street = find.street(b.street_id);
  if (!street) throw notFound("Street not found.");
  if (b.report_id != null) {
    const report = find.report(b.report_id);
    const hidden = report && !isAdmin(req.user) && report.status === "rejected" && report.reporter_id !== req.user.id;
    if (!report || hidden) throw notFound("Report not found.");
    if (report.street_id !== street.id) {
      throw badRequest("Validation failed.", [{ field: "report_id", issue: "must be a report on the same street" }]);
    }
  }
  const now = nowIso();
  const request = {
    id: db.nextId("assistanceRequests"),
    requester_id: req.user.id,
    street_id: street.id,
    coverage_area_id: street.coverage_area_id, // copied from the street
    report_id: b.report_id ?? null,
    request_type: b.request_type,
    description: b.description,
    contact_number: b.contact_number,
    number_of_people: b.number_of_people,
    status: "open",
    status_note: null,
    handled_by: null,
    created_at: now,
    updated_at: now,
    resolved_at: null,
  };
  db.state.assistanceRequests.push(request);
  db.save();
  res.status(201).json(assistanceView(request));
});

router.get("/:id", authenticate, (req, res) => {
  res.json(assistanceView(loadRequest(req)));
});

router.patch("/:id/status", authenticate, (req, res) => {
  const request = loadRequest(req);
  const b = validateBody(req.body, STATUS_CHANGE);
  const admin = isAdmin(req.user);
  if (!admin && b.status !== "cancelled") throw forbidden("You can only cancel your own request.");
  if (FINAL.includes(request.status)) throw conflict(`A ${request.status} request cannot be changed.`);
  if (!canMove(request.status, b.status)) {
    throw conflict(`A request cannot go from ${request.status} to ${b.status}.`);
  }
  const now = nowIso();
  request.status = b.status;
  if (b.status_note !== undefined) request.status_note = b.status_note;
  if (admin) request.handled_by = req.user.id;
  if (b.status === "resolved") request.resolved_at = now;
  request.updated_at = now;
  db.save();
  res.json(assistanceView(request));
});

router.patch("/:id", authenticate, (req, res) => {
  const request = loadRequest(req);
  const admin = isAdmin(req.user);
  const b = validateBody(req.body, DETAILS, { partial: true });
  if (admin ? FINAL.includes(request.status) : request.status !== "open") {
    throw conflict(admin ? `A ${request.status} request can no longer be edited.` : "You can only edit a request while it is open.");
  }
  Object.assign(request, b);
  request.updated_at = nowIso();
  db.save();
  res.json(assistanceView(request));
});

router.delete("/:id", authenticate, (req, res) => {
  const request = loadRequest(req);
  if (!isAdmin(req.user) && !["open", "cancelled"].includes(request.status)) {
    throw conflict("You can only delete a request that is open or cancelled.");
  }
  db.state.assistanceRequests = db.state.assistanceRequests.filter((r) => r.id !== request.id);
  db.save();
  res.status(204).end();
});

module.exports = router;
