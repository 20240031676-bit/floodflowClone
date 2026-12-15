"use strict";

const { badRequest, notFound } = require("./errors");

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// ISO 8601 without milliseconds, e.g. 2026-11-03T09:30:00Z (the format used in the spec).
const toIso = (value) => new Date(value).toISOString().replace(/\.\d{3}Z$/, "Z");
const nowIso = () => toIso(Date.now());

// ------------------------------------------------------------------ body validation
// A rule looks like { type, required, nullable, min, max, enum, pattern, format, ... }.
// Fields that are not in the schema are rejected, which is how read-only fields such as
// `flood_status`, `street_id` (on report update) or `status` (on assistance update) are protected.
function checkValue(v, rule) {
  switch (rule.type) {
    case "string": {
      if (typeof v !== "string") return "must be a string";
      const s = rule.noTrim ? v : v.trim();
      if (rule.min !== undefined && s.length < rule.min) return `must be at least ${rule.min} characters`;
      if (rule.max !== undefined && s.length > rule.max) return `must be at most ${rule.max} characters`;
      if (rule.enum && !rule.enum.includes(s)) return `must be one of ${rule.enum.join(", ")}`;
      if (rule.pattern && !rule.pattern.test(s)) return rule.patternMessage || "has an invalid format";
      if (rule.format === "email" && !EMAIL_RE.test(s)) return "must be a valid email address";
      if (rule.format === "date-time" && !(DATETIME_RE.test(s) && !Number.isNaN(Date.parse(s)))) {
        return "must be an ISO 8601 date-time such as 2026-11-03T09:10:00Z";
      }
      return null;
    }
    case "integer":
    case "number": {
      if (typeof v !== "number" || !Number.isFinite(v)) return "must be a number";
      if (rule.type === "integer" && !Number.isInteger(v)) return "must be an integer";
      if (rule.min !== undefined && v < rule.min) return `must be at least ${rule.min}`;
      if (rule.max !== undefined && v > rule.max) return `must be at most ${rule.max}`;
      return null;
    }
    case "boolean":
      return typeof v === "boolean" ? null : "must be true or false";
    case "integerArray": {
      if (!Array.isArray(v)) return "must be an array of integers";
      if (!v.every((n) => Number.isInteger(n) && n >= (rule.min ?? 1))) {
        return `must only contain integers of at least ${rule.min ?? 1}`;
      }
      return null;
    }
    default:
      return null;
  }
}

function normalize(v, rule) {
  if (rule.type === "string") {
    if (rule.format === "date-time") return toIso(v);
    if (rule.format === "email") return v.trim().toLowerCase();
    return rule.noTrim ? v : v.trim();
  }
  if (rule.type === "integerArray") return [...new Set(v)];
  return v;
}

// partial = true is used for PATCH/PUT bodies with `minProperties: 1`: nothing is required,
// but at least one known property must be present.
function validateBody(body, schema, { partial = false } = {}) {
  if (body === undefined) body = {};
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Validation failed.", [{ field: "body", issue: "must be a JSON object" }]);
  }
  const details = [];
  const out = {};

  for (const key of Object.keys(body)) {
    if (!(key in schema)) details.push({ field: key, issue: "is not allowed here" });
  }
  for (const [field, rule] of Object.entries(schema)) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) {
      if (rule.required && !partial) details.push({ field, issue: "is required" });
      continue;
    }
    const value = body[field];
    if (value === null) {
      if (rule.nullable) out[field] = null;
      else details.push({ field, issue: "must not be null" });
      continue;
    }
    const issue = checkValue(value, rule);
    if (issue) details.push({ field, issue });
    else out[field] = normalize(value, rule);
  }
  if (partial && Object.keys(body).length === 0) {
    details.push({ field: "body", issue: "must contain at least one property" });
  }
  if (details.length) throw badRequest("Validation failed.", details);
  return out;
}

// ------------------------------------------------------------------ query validation
const PAGING = {
  page: { type: "integer", min: 1, default: 1 },
  limit: { type: "integer", min: 1, max: 100, default: 20 },
};

function parseQuery(query, rules) {
  const out = {};
  const details = [];
  for (const [name, rule] of Object.entries(rules)) {
    const raw = query[name];
    if (raw === undefined) {
      if ("default" in rule) out[name] = rule.default;
      continue;
    }
    if (typeof raw !== "string") {
      details.push({ field: name, issue: "must be a single value" });
      continue;
    }
    if (rule.type === "integer") {
      const n = Number(raw);
      if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(n)) details.push({ field: name, issue: "must be an integer" });
      else if (rule.min !== undefined && n < rule.min) details.push({ field: name, issue: `must be at least ${rule.min}` });
      else if (rule.max !== undefined && n > rule.max) details.push({ field: name, issue: `must be at most ${rule.max}` });
      else out[name] = n;
    } else if (rule.type === "boolean") {
      if (raw === "true") out[name] = true;
      else if (raw === "false") out[name] = false;
      else details.push({ field: name, issue: "must be true or false" });
    } else if (rule.type === "enum") {
      if (!rule.values.includes(raw)) details.push({ field: name, issue: `must be one of ${rule.values.join(", ")}` });
      else out[name] = raw;
    } else {
      if (rule.max !== undefined && raw.length > rule.max) details.push({ field: name, issue: `must be at most ${rule.max} characters` });
      else out[name] = raw;
    }
  }
  if (details.length) throw badRequest("Validation failed.", details);
  return out;
}

// The spec documents 404 (not 400) for the `{id}` routes, so an id that is not a positive
// integer is treated as "no such resource".
function parseId(raw) {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) throw notFound();
  return n;
}

// Returns one page of `items` and exposes the full count in the X-Total-Count header.
function paginate(items, q, res) {
  res.set("X-Total-Count", String(items.length));
  const start = (q.page - 1) * q.limit;
  return items.slice(start, start + q.limit);
}

module.exports = { validateBody, parseQuery, parseId, paginate, PAGING, toIso, nowIso };
