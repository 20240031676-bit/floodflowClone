"use strict";

const db = require("./db");
const { toIso } = require("./validate");

const RANK = { low: 1, moderate: 2, high: 3, severe: 4 };
const REPORT_TTL_MS = 6 * 60 * 60 * 1000; // a report stops counting 6 hours after observed_at

// A report is active when it is not rejected and has not expired.
function reportIsActive(report, now = Date.now()) {
  return report.status !== "rejected" && Date.parse(report.expires_at) > now;
}

const reportsWord = (n) => `${n} ${n === 1 ? "report" : "reports"}`;

// Street flood status, always computed from reports (never stored), as the
// StreetFloodStatus schema describes:
//  - level = highest severity among active pending/verified reports
//  - otherwise `clear` if at least one active resolved report exists
//  - otherwise `no_recent_reports` (unknown, never "safe")
function computeFloodStatus(streetId, now = Date.now()) {
  const active = db.state.reports.filter((r) => r.street_id === streetId && reportIsActive(r, now));
  const flooding = active.filter((r) => r.status === "pending" || r.status === "verified");

  let level = "no_recent_reports";
  if (flooding.length) {
    level = flooding.reduce((best, r) => (RANK[r.severity] > RANK[best] ? r.severity : best), flooding[0].severity);
  } else if (active.some((r) => r.status === "resolved")) {
    level = "clear";
  }

  let last = null;
  for (const r of active) {
    const t = Math.max(Date.parse(r.observed_at), r.resolved_at ? Date.parse(r.resolved_at) : 0);
    if (last === null || t > last) last = t;
  }

  let note;
  if (level === "no_recent_reports") {
    note = "No reports in the last 6 hours. This does not mean the street is safe.";
  } else if (level === "clear") {
    note = `Recent reports say flooding has cleared (${reportsWord(active.length)} from the last 6 hours). This is not a safety guarantee.`;
  } else {
    note = `Based on ${reportsWord(active.length)} from the last 6 hours. This is not a safety guarantee.`;
  }

  return {
    level,
    active_report_count: active.length,
    verified_report_count: active.filter((r) => r.status === "verified").length,
    last_updated: last === null ? null : toIso(last),
    computed_at: toIso(now),
    note,
  };
}

module.exports = { computeFloodStatus, reportIsActive, REPORT_TTL_MS, reportsWord };
