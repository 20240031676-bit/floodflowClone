"use strict";

// Functions that turn stored records into the response shapes defined in the OpenAPI schemas.
const db = require("./db");
const { computeFloodStatus, reportIsActive } = require("./floodStatus");

const userView = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.role,
  coverage_area_id: u.coverage_area_id ?? null,
  created_at: u.created_at,
});

const areaView = (a) => ({
  id: a.id,
  name: a.name,
  barangay: a.barangay,
  city: a.city,
  district: a.district,
  is_coastal_riverfront: a.is_coastal_riverfront,
  description: a.description ?? null,
  is_active: a.is_active,
  created_at: a.created_at,
});

const streetView = (s, now = Date.now()) => ({
  id: s.id,
  name: s.name,
  coverage_area_id: s.coverage_area_id,
  latitude: s.latitude ?? null,
  longitude: s.longitude ?? null,
  connected_street_ids: s.connected_street_ids,
  is_active: s.is_active,
  flood_status: computeFloodStatus(s.id, now),
  created_at: s.created_at,
});

const reportView = (r, now = Date.now()) => ({
  id: r.id,
  street_id: r.street_id,
  reporter_id: r.reporter_id ?? null,
  severity: r.severity,
  description: r.description ?? null,
  observed_at: r.observed_at,
  expires_at: r.expires_at,
  is_active: reportIsActive(r, now),
  status: r.status,
  verified_by: r.verified_by ?? null,
  verified_at: r.verified_at ?? null,
  verification_reason: r.verification_reason ?? null,
  resolved_at: r.resolved_at ?? null,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

const advisoryIsActive = (a, now = Date.now()) => Date.parse(a.starts_at) <= now && now < Date.parse(a.expires_at);

const advisoryView = (a, now = Date.now()) => ({
  id: a.id,
  title: a.title,
  message: a.message,
  advisory_type: a.advisory_type,
  level: a.level,
  coverage_area_id: a.coverage_area_id ?? null,
  created_by: a.created_by ?? null,
  starts_at: a.starts_at,
  expires_at: a.expires_at,
  is_active: advisoryIsActive(a, now),
  created_at: a.created_at,
  updated_at: a.updated_at,
});

const assistanceView = (r) => ({
  id: r.id,
  requester_id: r.requester_id ?? null,
  street_id: r.street_id,
  coverage_area_id: r.coverage_area_id,
  report_id: r.report_id ?? null,
  request_type: r.request_type,
  description: r.description,
  contact_number: r.contact_number,
  number_of_people: r.number_of_people,
  status: r.status,
  status_note: r.status_note ?? null,
  handled_by: r.handled_by ?? null,
  created_at: r.created_at,
  updated_at: r.updated_at,
  resolved_at: r.resolved_at ?? null,
});

// Lookups used by several routes.
const find = {
  user: (id) => db.state.users.find((x) => x.id === id),
  area: (id) => db.state.coverageAreas.find((x) => x.id === id),
  street: (id) => db.state.streets.find((x) => x.id === id),
  report: (id) => db.state.reports.find((x) => x.id === id),
  advisory: (id) => db.state.advisories.find((x) => x.id === id),
  assistance: (id) => db.state.assistanceRequests.find((x) => x.id === id),
};

module.exports = {
  userView,
  areaView,
  streetView,
  reportView,
  advisoryView,
  advisoryIsActive,
  assistanceView,
  find,
};
