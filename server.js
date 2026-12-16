const express = require("express");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yamljs");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function loadEnvFile() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
loadEnvFile();
const {
  connect: connectDatabase,
  hasPersistedState,
  loadPersistedState,
  savePersistedState,
  savePhoto: persistPhoto,
  listPhotos: loadPhotos,
  countPhotos,
  deletePhoto: removePhoto,
  deletePhotosForEntity,
} = require("./src/database");
const defaultStreets = require("./src/database/default-streets");

// Server, database, and static asset setup
const app = express();
app.set("trust proxy", 1);
const port = process.env.PORT || 3000;
app.use(express.json({ limit: "12mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/vendor/leaflet", express.static(path.join(__dirname, "node_modules", "leaflet", "dist")));

const swaggerDocument = YAML.load(path.join(__dirname, "docs", "ITCC14API_MojoGojo_Final.yaml"));
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument));
const osmStreetCatalog = require(path.join(__dirname, "data", "cdo-streets.json"));

// Map tile proxy and in-memory tile cache
const mapTileCache = new Map();
app.get("/map-tiles/:z/:x/:y.png", async (req, res) => {
  const { z, x, y } = req.params;
  const zoom = Number(z), tileX = Number(x), tileY = Number(y);
  if (![zoom, tileX, tileY].every(Number.isInteger) || zoom < 0 || zoom > 19 || tileX < 0 || tileY < 0 || tileX >= 2 ** zoom || tileY >= 2 ** zoom) {
    return res.status(400).json({ error: "Invalid map tile coordinates." });
  }
  const tileCount = 2 ** zoom;
  const longitudeWest = (tileX / tileCount) * 360 - 180;
  const longitudeEast = ((tileX + 1) / tileCount) * 360 - 180;
  const latitudeAtTileY = (tileY) => Math.atan(Math.sinh(Math.PI * (1 - 2 * tileY / tileCount))) * (180 / Math.PI);
  const latitudeNorth = latitudeAtTileY(tileY);
  const latitudeSouth = latitudeAtTileY(tileY + 1);
  if (longitudeEast < 124.2 || longitudeWest > 125.1 || latitudeNorth < 8.1 || latitudeSouth > 8.8) {
    return res.status(404).json({ error: "Map tiles are only available for the Cagayan de Oro area." });
  }
  const key = `${zoom}/${tileX}/${tileY}`;
  if (mapTileCache.has(key)) {
    res.set("Content-Type", "image/png").set("Cache-Control", "public, max-age=86400").send(mapTileCache.get(key));
    return;
  }
  try {
    const tileResponse = await fetch(`https://tile.openstreetmap.org/${key}.png`, {
      headers: { "User-Agent": "FloodFlowCDO/1.0 (community flood map)" },
      signal: AbortSignal.timeout(10000),
    });
    if (!tileResponse.ok) {
      console.error(`OpenStreetMap tile request failed (${tileResponse.status}) for ${key}`);
      return res.status(502).json({ error: "The map tile provider is temporarily unavailable." });
    }
    const tile = Buffer.from(await tileResponse.arrayBuffer());
    mapTileCache.set(key, tile);
    if (mapTileCache.size > 256) mapTileCache.delete(mapTileCache.keys().next().value);
    res.set("Content-Type", "image/png").set("Cache-Control", "public, max-age=86400").send(tile);
  } catch (error) {
    console.error(`OpenStreetMap tile request failed for ${key}:`, error.message);
    res.status(502).json({ error: "The map tile provider is temporarily unavailable." });
  }
});

// Seed data and persistence restoration
const now = () => new Date().toISOString();
const isoHours = (hours) => new Date(Date.now() + hours * 3600000).toISOString();
let nextId = 100;
const newId = () => nextId++;
const passwordHashPrefix = "scrypt$";
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${passwordHashPrefix}${salt}$${hash}`;
}
function isHashedPassword(password) {
  return typeof password === "string" && /^scrypt\$[a-f\d]{32}\$[a-f\d]{128}$/i.test(password);
}
function capitalizePersonName(name) {
  return String(name).replace(/(^|\s)(\p{L})/gu, (_, boundary, letter) => boundary + letter.toLocaleUpperCase("en"));
}
function isSignupPassword(password) {
  return typeof password === "string" && password.length >= 8 && /\d/.test(password) && /[^A-Za-z0-9]/.test(password);
}
function generateTemporaryPassword() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const specials = "!@#$%&*?";
  const alphabet = letters + digits + specials;
  const characters = [
    letters[crypto.randomInt(letters.length)],
    digits[crypto.randomInt(digits.length)],
    specials[crypto.randomInt(specials.length)],
  ];
  while (characters.length < 12) characters.push(alphabet[crypto.randomInt(alphabet.length)]);
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = crypto.randomInt(index + 1);
    [characters[index], characters[swapIndex]] = [characters[swapIndex], characters[index]];
  }
  return characters.join("");
}
function appBaseUrl(req) {
  const configured = String(process.env.APP_BASE_URL || "").trim().replace(/\/$/, "");
  if (configured) return configured;
  const protocol = req.get("x-forwarded-proto") || req.protocol;
  return `${protocol}://${req.get("host")}`;
}
function verificationTokenHash(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}
function normalizeEmail(value) {
  return String(value || "").trim().toLocaleLowerCase("en");
}
function issueEmailVerification(user) {
  const token = crypto.randomBytes(32).toString("hex");
  user.email_verified = false;
  user.email_verification_token = verificationTokenHash(token);
  user.email_verification_expires_at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  return token;
}
function escapeEmailHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function floodflowEmail({ title, intro, actionLabel, actionUrl, detailLabel, detailValue, footnote }) {
  const action = actionUrl
    ? `<tr><td align="center" style="padding:8px 0 18px"><a href="${escapeEmailHtml(actionUrl)}" style="display:inline-block;padding:12px 22px;border-radius:11px;background:#327da7;color:#ffffff;font-weight:800;text-decoration:none">${escapeEmailHtml(actionLabel)}</a></td></tr>`
    : "";
  const detail = detailValue
    ? `<tr><td style="padding:0 0 18px"><p style="margin:0 0 8px;color:#71899b;font-size:12px;font-weight:800;text-align:center">${escapeEmailHtml(detailLabel)}</p><div style="padding:14px 16px;border-radius:12px;background:#dbecef;color:#15324a;font-family:Consolas,Courier New,monospace;font-size:18px;font-weight:700;letter-spacing:.4px;text-align:center">${escapeEmailHtml(detailValue)}</div></td></tr>`
    : "";
  return `<!doctype html><html><body style="margin:0;padding:0;background:#d8eff2;font-family:Segoe UI,Inter,sans-serif;color:#15324a"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#d8eff2;padding:32px 16px"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:460px;background:#ffffff;border-radius:24px;padding:32px 28px"><tr><td style="padding-bottom:22px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="42" height="42" align="center" style="width:42px;height:42px;border-radius:14px;background:#277da1;color:#ffffff;font-size:20px;font-weight:800">≋</td><td style="padding-left:11px;font-size:16px;font-weight:800;letter-spacing:-.4px">FloodFlow CDO</td></tr></table></td></tr><tr><td style="padding-bottom:8px;font-size:26px;font-weight:800;letter-spacing:-.7px">${escapeEmailHtml(title)}</td></tr><tr><td style="padding-bottom:18px;color:#71899b;font-size:15px;line-height:1.6">${escapeEmailHtml(intro)}</td></tr>${detail}${action}<tr><td style="color:#71899b;font-size:13px;line-height:1.5">${escapeEmailHtml(footnote)}</td></tr></table></td></tr></table></body></html>`;
}
async function sendBrevoEmail({ to, subject, textContent, htmlContent }) {
  const apiKey = String(process.env.BREVO_API_KEY || "").trim();
  const senderEmail = String(process.env.BREVO_SENDER_EMAIL || "").trim();
  const senderName = String(process.env.BREVO_SENDER_NAME || "FloodFlow CDO").trim();
  if (!apiKey || !senderEmail) {
    const error = new Error("Brevo email is not configured.");
    error.status = 503;
    throw error;
  }
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "api-key": apiKey },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: [{ email: to }],
      subject,
      textContent,
      htmlContent,
    }),
  });
  if (!response.ok) {
    const error = new Error(`Brevo rejected the email (${response.status}).`);
    error.status = 502;
    throw error;
  }
}
async function sendTemporaryPasswordEmail(recipientEmail, temporaryPassword, signInUrl) {
  await sendBrevoEmail({
    to: recipientEmail,
    subject: "Your FloodFlow temporary password",
    textContent: `A temporary password was created for your FloodFlow CDO account.\n\nTemporary password: ${temporaryPassword}\n\nSign in with this password, then change it from your profile. If you did not ask for a reset, contact the FloodFlow administrator.`,
    htmlContent: floodflowEmail({
      title: "Your temporary password",
      intro: "A temporary password was created for your FloodFlow CDO account. Sign in with it, then change it from your profile.",
      detailLabel: "Temporary password",
      detailValue: temporaryPassword,
      actionLabel: "Sign in",
      actionUrl: signInUrl,
      footnote: "If you did not ask for a reset, contact the FloodFlow administrator.",
    }),
  });
}
async function sendVerificationEmail(recipientEmail, verifyUrl) {
  await sendBrevoEmail({
    to: recipientEmail,
    subject: "Verify your FloodFlow email",
    textContent: `Confirm your email to finish creating your FloodFlow CDO account.\n\nOpen this link:\n${verifyUrl}\n\nThis link expires in 24 hours. If you did not sign up, you can ignore this message.`,
    htmlContent: floodflowEmail({
      title: "Verify your email",
      intro: "Confirm your email to finish creating your FloodFlow CDO account. This link expires in 24 hours.",
      actionLabel: "Verify email",
      actionUrl: verifyUrl,
      footnote: "If you did not sign up, you can ignore this message.",
    }),
  });
}
function verifyPassword(storedPassword, candidatePassword) {
  if (typeof storedPassword !== "string" || typeof candidatePassword !== "string") return false;
  if (!isHashedPassword(storedPassword)) return storedPassword === candidatePassword;
  const [, salt, hash] = storedPassword.split("$");
  const expected = Buffer.from(hash, "hex");
  const actual = crypto.scryptSync(candidatePassword, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

let coverageAreas = [
  { id: 1, name: "Carmen Hub", barangay: "Carmen", city: "Cagayan de Oro", district: "first_district", is_coastal_riverfront: false, description: "Low-lying residential and school areas.", is_active: true, created_at: now() },
  { id: 2, name: "Macasandig Zone", barangay: "Macasandig", city: "Cagayan de Oro", district: "second_district", is_coastal_riverfront: false, description: "River-adjacent evacuation route.", is_active: true, created_at: now() },
  { id: 3, name: "Bulua Corridor", barangay: "Bulua", city: "Cagayan de Oro", district: "first_district", is_coastal_riverfront: true, description: "Coastal and riverfront zone.", is_active: true, created_at: now() },
];
let coverageAreaSuggestions = [];

let users = [
  { id: 1, name: "FloodFlow Admin", email: "admin@floodflow.local", password: "admin1234", role: "admin", coverage_area_id: 1, profile_completed: false, created_at: now() },
  { id: 2, name: "Demo Commuter", email: "commuter@floodflow.local", password: "commuter1234", role: "civilian", coverage_area_id: 1, profile_completed: false, created_at: now() },
];

let streets = defaultStreets(osmStreetCatalog);

let reports = [
  { id: 101, street_id: 1, reporter_id: 2, severity: "moderate", description: "Knee-deep water near the school gate.", observed_at: isoHours(-1), expires_at: "", is_active: true, status: "verified", verified_by: 1, verified_at: now(), verification_reason: "Confirmed by the barangay team.", resolved_at: null, created_at: isoHours(-1), updated_at: isoHours(-1) },
  { id: 102, street_id: 2, reporter_id: 2, severity: "low", description: "Ankle-deep water along the shoulder.", observed_at: isoHours(-0.5), expires_at: "", is_active: true, status: "pending", verified_by: null, verified_at: null, verification_reason: null, resolved_at: null, created_at: isoHours(-0.5), updated_at: isoHours(-0.5) },
];
reports.forEach((r) => { r.expires_at = new Date(new Date(r.observed_at).getTime() + 6 * 3600000).toISOString(); });

let advisories = [
  { id: 201, title: "Heavy Rain Watch", message: "Expect scattered thunderstorms and possible water accumulation.", advisory_type: "rain", level: "watch", coverage_area_id: null, created_by: 1, starts_at: isoHours(-2), expires_at: isoHours(18), is_active: true, created_at: isoHours(-2), updated_at: isoHours(-2) },
];
let assistanceRequests = [
  { id: 301, requester_id: 2, street_id: 1, coverage_area_id: 1, report_id: 101, request_type: "evacuation", description: "Three family members need transportation to a safe shelter.", contact_number: "+63 917 555 0101", number_of_people: 3, status: "open", status_note: null, handled_by: null, created_at: isoHours(-1), updated_at: isoHours(-1), resolved_at: null },
];
let notifications = [];

const configuredAdminEmail = String(process.env.ADMIN_EMAIL || "").trim();
const configuredAdminPassword = process.env.ADMIN_PASSWORD || "";
let seedStreetsInDatabase = false;

function saveAppState(saveStreets = false) {
  return savePersistedState({
    coverageAreas, coverageAreaSuggestions, users, streets, reports, advisories, assistanceRequests, notifications, nextId,
  }, saveStreets);
}

async function initializePersistence() {
  await connectDatabase();
  const hadPersistedState = await hasPersistedState();
  const persistedState = await loadPersistedState();
  seedStreetsInDatabase = !hadPersistedState || !persistedState?.streets.length;
  if (persistedState) {
    coverageAreas = persistedState.coverageAreas;
    coverageAreaSuggestions = persistedState.coverageAreaSuggestions;
    users = persistedState.users;
    if (persistedState.streets.length) streets = persistedState.streets;
    reports = persistedState.reports;
    advisories = persistedState.advisories;
    assistanceRequests = persistedState.assistanceRequests;
    notifications = persistedState.notifications;
    nextId = persistedState.nextId;
  }
  // Ensure default coverage areas exist if database is initialized but empty
  let startupStateChanged = false;
  if (!coverageAreas.length) {
    coverageAreas = [
      { id: 1, name: "Carmen Hub", barangay: "Carmen", city: "Cagayan de Oro", district: "first_district", is_coastal_riverfront: false, description: "Low-lying residential and school areas.", is_active: true, created_at: now() },
      { id: 2, name: "Macasandig Zone", barangay: "Macasandig", city: "Cagayan de Oro", district: "second_district", is_coastal_riverfront: false, description: "River-adjacent evacuation route.", is_active: true, created_at: now() },
      { id: 3, name: "Bulua Corridor", barangay: "Bulua", city: "Cagayan de Oro", district: "first_district", is_coastal_riverfront: true, description: "Coastal and riverfront zone.", is_active: true, created_at: now() },
    ];
    startupStateChanged = true;
  }
  users.forEach((user) => {
    if (user.role === "commuter") user.role = "civilian";
    if (user.profile_completed === undefined) user.profile_completed = false;
    if (user.email_verified === undefined) user.email_verified = true;
  });
  users.forEach((user) => {
    if (typeof user.password === "string" && !isHashedPassword(user.password)) {
      user.password = hashPassword(user.password);
      startupStateChanged = true;
    }
  });
  const removedDemoAccountIds = [];
  if (process.env.DISABLE_DEMO_ACCOUNTS === "true") {
    const demoAccountEmails = new Set(["admin@floodflow.local", "commuter@floodflow.local"]);
    const demoAccounts = users.filter((user) => demoAccountEmails.has(user.email.toLocaleLowerCase("en")));
    removedDemoAccountIds.push(...demoAccounts.map((user) => user.id));
    users = users.filter((user) => !demoAccountEmails.has(user.email.toLocaleLowerCase("en")));
  }
  if (removedDemoAccountIds.length) startupStateChanged = true;
  {
    const highestId = Math.max(0, ...[coverageAreas, coverageAreaSuggestions, users, reports, advisories, assistanceRequests, notifications]
      .flat().map((item) => Number(item.id)).filter((id) => Number.isFinite(id) && id < 100000000));
    if (nextId <= highestId) {
      nextId = highestId + 1;
      startupStateChanged = true;
    }
  }

  if (configuredAdminEmail && configuredAdminPassword) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configuredAdminEmail)) throw new Error("ADMIN_EMAIL must be a valid email address.");
    if (configuredAdminPassword.length < 16 || configuredAdminPassword.length > 72) throw new Error("ADMIN_PASSWORD must contain 16 to 72 characters.");
    const existingAdmin = users.find((user) => user.email.toLowerCase() === configuredAdminEmail.toLowerCase());
    if (existingAdmin && existingAdmin.role !== "admin") {
      throw new Error("ADMIN_EMAIL already belongs to a non-admin account. Configure a different admin email.");
    }
    if (existingAdmin && !verifyPassword(existingAdmin.password, configuredAdminPassword)) {
      existingAdmin.password = hashPassword(configuredAdminPassword);
      startupStateChanged = true;
    } else if (!existingAdmin) {
      users.push({
        id: newId(),
        name: "FloodFlow Admin",
        email: configuredAdminEmail,
        password: hashPassword(configuredAdminPassword),
        role: "admin",
        coverage_area_id: coverageAreas[0]?.id ?? null,
        profile_completed: true,
        created_at: now(),
      });
      startupStateChanged = true;
    }
  } else if (configuredAdminEmail || configuredAdminPassword) {
    console.error("Set both ADMIN_EMAIL and ADMIN_PASSWORD to provision the administrator account.");
  }

  if (removedDemoAccountIds.length) {
    for (const id of removedDemoAccountIds) await deletePhotosForEntity("profile", id);
  }
  if (startupStateChanged || !hadPersistedState || seedStreetsInDatabase) {
    await saveAppState(seedStreetsInDatabase);
    seedStreetsInDatabase = false;
  }
}

app.use((req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.path.startsWith("/api/")) {
    res.on("finish", () => {
      if (res.statusCode >= 400) return;
      saveAppState(req.path.startsWith("/api/streets")).catch((error) => {
        console.error("Could not save to the database:", error.message);
      });
    });
  }
  next();
});

// Authentication and access-control helpers
const tokens = new Map();
const pendingRegistrations = new Set();
const emailActionRateLimits = new Map();
function allowEmailAction(req, email) {
  const timestamp = Date.now();
  const windowMs = 15 * 60 * 1000;
  const keys = [
    { key: `ip:${req.ip || req.socket.remoteAddress || "unknown"}`, limit: 20 },
    { key: `email:${email.toLocaleLowerCase("en")}`, limit: 3 },
  ];
  const buckets = keys.map(({ key, limit }) => {
    const bucket = emailActionRateLimits.get(key);
    return { key, limit, bucket: bucket && timestamp < bucket.expiresAt ? bucket : null };
  });
  if (buckets.some(({ bucket, limit }) => bucket && bucket.count >= limit)) return false;
  buckets.forEach(({ key, bucket }) => {
    const current = bucket || { count: 0, expiresAt: timestamp + windowMs };
    current.count += 1;
    emailActionRateLimits.set(key, current);
  });
  if (emailActionRateLimits.size > 10000) {
    for (const [key, bucket] of emailActionRateLimits) {
      if (timestamp >= bucket.expiresAt) emailActionRateLimits.delete(key);
    }
  }
  return true;
}
function publicUser(u) {
  if (!u) return null;
  const { password, email_verification_token, email_verification_expires_at, ...safe } = u;
  return safe;
}
function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const user = token && tokens.get(token);
  if (!user) return res.status(401).json({ status: 401, error: "Unauthorized", message: "Authentication token is missing or invalid." });
  req.user = user;
  next();
}
function admin(req, res, next) {
  if (req.user.role !== "admin") return res.status(403).json({ status: 403, error: "Forbidden", message: "You do not have permission to perform this action." });
  next();
}

// Domain lookups, response shaping, and flood-status calculations
function findUser(id) { return users.find((u) => u.id === Number(id)); }
function findCoverage(id) { return coverageAreas.find((a) => a.id === Number(id)); }
function findCoverageSuggestion(id) { return coverageAreaSuggestions.find((suggestion) => suggestion.id === Number(id)); }
function findStreet(id) { return streets.find((s) => s.id === Number(id)); }
function findReport(id) { return reports.find((r) => r.id === Number(id)); }
function findAdvisory(id) { return advisories.find((a) => a.id === Number(id)); }
function findAssistance(id) { return assistanceRequests.find((a) => a.id === Number(id)); }
function addNotification({ userId = null, adminOnly = false, type, title, description, page = null, entityId = null }) {
  notifications.push({ id: newId(), user_id: userId, admin_only: adminOnly, type, title, description, page, entity_id: entityId, created_at: now(), read_at: null });
  if (notifications.length > 2000) notifications.splice(0, notifications.length - 2000);
}
function streetAddress(street) {
  const area = findCoverage(street.coverage_area_id);
  const address = street.address || {};
  const barangay = address.barangay || area?.barangay || null;
  const city = address.city || area?.city || "Cagayan de Oro";
  const region = address.region || "Northern Mindanao";
  const country = address.country || "Philippines";
  return {
    house_number: address.house_number || null,
    street: street.name,
    barangay,
    coverage_area: area?.name || null,
    city,
    region,
    country,
    tags: address.tags || {},
    formatted: [address.house_number, street.name, barangay, city, region, country].filter(Boolean).join(", "),
  };
}
function streetSummary(street) {
  if (!street) return null;
  return {
    id: street.id,
    name: street.name,
    address: streetAddress(street),
    latitude: street.latitude,
    longitude: street.longitude,
    segment_count: street.segment_count || 1,
    highway_types: street.highway_types || [],
    attributes: street.attributes || {},
    osm_source: street.osm_source || null,
  };
}
function withReportStreet(report) {
  return { ...report, street_details: streetSummary(findStreet(report.street_id)) };
}
function withAssistanceStreet(request) {
  return { ...request, street_details: streetSummary(findStreet(request.street_id)) };
}

function computeStreetStatus(street) {
  const nowMs = Date.now();
  reports.forEach((r) => {
    r.is_active = r.status !== "rejected" && new Date(r.expires_at).getTime() > nowMs;
  });
  const active = reports.filter((r) => r.street_id === street.id && r.is_active);
  const floodReports = active.filter((r) => r.status === "pending" || r.status === "verified");
  const resolved = active.filter((r) => r.status === "resolved");
  let level = "no_recent_reports";
  const rank = { low: 1, moderate: 2, high: 3, severe: 4 };
  if (floodReports.length) {
    level = floodReports.reduce((highest, r) => rank[r.severity] > rank[highest] ? r.severity : highest, "low");
  } else if (resolved.length) level = "clear";
  const contributing = floodReports.length ? floodReports : resolved;
  const last = contributing.length ? contributing.reduce((latest, r) => new Date(r.resolved_at || r.observed_at) > new Date(latest.resolved_at || latest.observed_at) ? r : latest).resolved_at || contributing.reduce((latest, r) => new Date(r.resolved_at || r.observed_at) > new Date(latest.resolved_at || latest.observed_at) ? r : latest).observed_at : null;
  return {
    level,
    active_report_count: active.length,
    verified_report_count: active.filter((r) => r.status === "verified").length,
    last_updated: last,
    computed_at: now(),
    note: floodReports.length ? `Based on ${active.length} active report(s). This is not a safety guarantee.` : level === "clear" ? "Recent reports indicate flooding may have cleared. Conditions can change." : "No recent reports. This does not mean the street is safe.",
  };
}
function withStreetStatus(street) {
  return { ...street, address: streetAddress(street), flood_status: computeStreetStatus(street) };
}
function bad(res, status, error, message, details) {
  const body = { status, error, message };
  if (details) body.details = details;
  return res.status(status).json(body);
}
// Input validation shared by the create/update routes. Each returns an error message or null.
const SEVERITIES = ["low", "moderate", "high", "severe"];
const ADVISORY_TYPES = ["rain", "flood_warning", "evacuation", "general"];
const ADVISORY_LEVELS = ["info", "watch", "warning", "critical"];
const REQUEST_TYPES = ["rescue", "evacuation", "medical", "supplies", "other"];
const DISTRICTS = ["first_district", "second_district"];
const has = (body, key) => body[key] !== undefined;
function checkText(value, label, min, max, required) {
  if (value === undefined || value === null) return required ? `${label} is required.` : null;
  if (typeof value !== "string") return `${label} must be text.`;
  const length = value.trim().length;
  if (length < min) return min > 1 ? `${label} must contain at least ${min} characters.` : `${label} is required.`;
  if (length > max) return `${label} must be ${max} characters or fewer.`;
  return null;
}
function checkChoice(value, label, options, required) {
  if (value === undefined || value === null) return required ? `${label} is required.` : null;
  return options.includes(value) ? null : `${label} must be one of: ${options.join(", ")}.`;
}
function reportInputError(body, creating) {
  return checkChoice(body.severity, "Severity", SEVERITIES, creating)
    || checkText(body.description, "Description", 0, 500, false)
    || checkText(body.location_details, "Location details", 0, 500, false);
}
function assistanceInputError(body, creating) {
  if ((creating || has(body, "number_of_people")) && !(Number.isInteger(body.number_of_people) && body.number_of_people >= 1 && body.number_of_people <= 100)) {
    return "Number of people must be a whole number from 1 to 100.";
  }
  if ((creating || has(body, "contact_number")) && !(typeof body.contact_number === "string" && /^[0-9+() -]{7,20}$/.test(body.contact_number.trim()))) {
    return "Contact number must be 7 to 20 characters: digits, +, (, ), spaces or -.";
  }
  return checkChoice(body.request_type, "Request type", REQUEST_TYPES, creating)
    || checkText(body.description, "Description", 5, 500, creating)
    || checkText(body.location_details, "Location details", 0, 500, false);
}
function advisoryInputError(body, creating) {
  for (const key of ["starts_at", "expires_at"]) {
    if (has(body, key) && Number.isNaN(new Date(body[key]).getTime())) return `${key} must be a valid date and time.`;
  }
  if (creating && !has(body, "expires_at")) return "expires_at is required.";
  return checkText(body.title, "Title", 3, 150, creating)
    || checkText(body.message, "Message", 3, 1000, creating)
    || checkChoice(body.advisory_type, "Advisory type", ADVISORY_TYPES, creating)
    || checkChoice(body.level, "Level", ADVISORY_LEVELS, creating);
}
function coverageAreaInputError(body, creating, currentId = null) {
  const error = checkText(body.name, "Name", 2, 100, creating)
    || checkText(body.barangay, "Barangay", 2, 100, creating)
    || checkText(body.city, "City", 2, 100, false)
    || checkChoice(body.district, "District", DISTRICTS, creating)
    || checkText(body.description, "Description", 0, 500, false);
  if (error) return error;
  if (has(body, "barangay")) {
    const barangay = body.barangay.trim().toLocaleLowerCase("en");
    const city = String(body.city || coverageAreas.find((area) => area.id === currentId)?.city || "Cagayan de Oro").trim().toLocaleLowerCase("en");
    if (coverageAreas.some((area) => area.id !== currentId && String(area.barangay || "").toLocaleLowerCase("en") === barangay && String(area.city || "").toLocaleLowerCase("en") === city)) {
      return "DUPLICATE";
    }
  }
  return null;
}
// Allowed assistance status moves: forward one step at a time, or cancel while still open.
const ASSISTANCE_NEXT = { open: ["acknowledged", "cancelled"], acknowledged: ["in_progress", "cancelled"], in_progress: ["resolved", "cancelled"], resolved: [], cancelled: [] };

function responderOrAdmin(req, res, next) {
  if (!["admin", "responder"].includes(req.user.role)) return bad(res, 403, "Forbidden", "You do not have permission to perform this action.");
  next();
}

// Photo validation and storage helpers
function photoMime(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return "image/jpeg";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}
function canonicalPhotoMime(value) {
  const mimeType = String(value || "").trim().toLowerCase();
  if (mimeType === "image/jpg" || mimeType === "image/pjpeg") return "image/jpeg";
  if (mimeType === "image/x-png") return "image/png";
  return mimeType;
}
function photoInput(body) {
  if (typeof body.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data)) throw new Error("Choose a valid PNG, JPEG, or WebP image.");
  const data = Buffer.from(body.data, "base64");
  if (!data.length || data.length > 5 * 1024 * 1024) throw new Error("Each image must be smaller than 5 MB.");
  const mimeType = photoMime(data);
  const declaredMime = canonicalPhotoMime(body.mime_type);
  if (!mimeType || (declaredMime && declaredMime !== mimeType)) throw new Error("Choose a valid PNG, JPEG, or WebP image.");
  return { data, mimeType, filename: path.basename(String(body.filename || "photo")).replace(/[\r\n]/g, "").slice(0, 120) || "photo" };
}
async function savePhoto(entityType, entityId, ownerId, body) {
  const image = photoInput(body);
  return persistPhoto(entityType, entityId, ownerId, image);
}
async function photoList(entityType, entityId) {
  const photos = await loadPhotos(entityType, entityId);
  return photos.map((photo) => ({
    id: photo.id,
    filename: photo.filename,
    mime_type: photo.mime_type,
    data_url: `data:${photo.mime_type};base64,${photo.data.toString("base64")}`,
    created_at: photo.created_at,
  }));
}
async function deletePhoto(entityType, entityId, photoId) {
  return removePhoto(entityType, entityId, photoId);
}

// Authentication and password-management routes
app.post("/api/auth/register", async (req, res) => {
  const name = typeof req.body.name === "string" ? capitalizePersonName(req.body.name) : req.body.name;
  const email = typeof req.body.email === "string" ? req.body.email.trim() : "";
  const { password, coverage_area_id } = req.body;
  if (!name || name.length < 2 || !email || email.length > 254 || !password || password.length < 8) return bad(res, 400, "Bad Request", "Validation failed.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 400, "Bad Request", "Enter a valid email address.");
  const emailKey = normalizeEmail(email);
  if (configuredAdminEmail && emailKey === normalizeEmail(configuredAdminEmail)) return bad(res, 409, "Conflict", "This email is reserved for the administrator account.");
  if (users.some((u) => normalizeEmail(u.email) === emailKey) || pendingRegistrations.has(emailKey)) return bad(res, 409, "Conflict", "An account with that email already exists.");
  if (!isSignupPassword(password)) return bad(res, 400, "Bad Request", "Password must be at least 8 characters and include a number and a special character.");
  const selectedArea = coverage_area_id ? findCoverage(coverage_area_id) : null;
  if (coverage_area_id && (!selectedArea || !selectedArea.is_active)) return bad(res, 400, "Bad Request", "Choose an active coverage area.");
  if (!allowEmailAction(req, emailKey)) return bad(res, 429, "Too Many Requests", "Too many email requests. Try again later.");
  const user = { id: newId(), name, email, password: hashPassword(password), role: "civilian", coverage_area_id: selectedArea?.id ?? null, profile_completed: false, created_at: now() };
  const verificationToken = issueEmailVerification(user);
  pendingRegistrations.add(emailKey);
  users.push(user);
  try {
    try {
      await saveAppState(false);
    } catch (error) {
      users = users.filter((item) => item !== user);
      console.error("Could not save new account before email verification:", error.message);
      return bad(res, 503, "Service Unavailable", "Your account could not be saved. Please try again.");
    }
    await sendVerificationEmail(user.email, `${appBaseUrl(req)}/verify-email?token=${verificationToken}`);
    addNotification({ adminOnly: true, type: "account_created", title: "New account", description: `${user.name} registered and still needs to verify their email.`, page: "users", entityId: user.id });
    res.status(201).json({ verification_required: true, email: user.email, message: "Check your email and open the verification link before signing in." });
  } catch (error) {
    console.error(error.message);
    if (error.status === 503) return bad(res, 503, "Service Unavailable", "Verification email is not configured yet.");
    return bad(res, 502, "Bad Gateway", "The verification email could not be sent. Try again later.");
  } finally {
    pendingRegistrations.delete(emailKey);
  }
});
app.get("/api/auth/config", (req, res) => {
  res.json({ password_recovery_enabled: process.env.DISABLE_PASSWORD_RECOVERY !== "true" });
});
app.post("/api/auth/login", (req, res) => {
  const emailKey = normalizeEmail(req.body.email);
  const user = users.find((u) => normalizeEmail(u.email) === emailKey);
  if (!user || !verifyPassword(user.password, req.body.password)) return bad(res, 401, "Unauthorized", "Invalid email or password.");
  if (user.email_verified === false) return bad(res, 403, "Forbidden", "Verify your email before signing in.");
  const token = crypto.randomBytes(24).toString("hex");
  tokens.set(token, user);
  addNotification({ adminOnly: true, type: "sign_in", title: "Account signed in", description: `${user.name} (${user.role}) signed in.`, page: "users", entityId: user.id });
  res.json({ token, user: publicUser(user) });
});
app.post("/api/auth/forgot-password", async (req, res) => {
  if (process.env.DISABLE_PASSWORD_RECOVERY === "true") return bad(res, 403, "Forbidden", "Password recovery is disabled for this deployment.");
  const email = normalizeEmail(req.body.email);
  if (!email) return bad(res, 400, "Bad Request", "Email is required.");
  if (email.length > 254) return bad(res, 400, "Bad Request", "Enter a valid email address.");
  if (!allowEmailAction(req, email)) return bad(res, 429, "Too Many Requests", "Too many email requests. Try again later.");
  const genericMessage = "If the account is eligible, password-reset instructions will be emailed.";
  if (configuredAdminEmail && email === normalizeEmail(configuredAdminEmail)) return res.json({ updated: true, message: genericMessage });
  const user = users.find((item) => normalizeEmail(item.email) === email);
  if (!user || user.email_verified === false) return res.json({ updated: true, message: genericMessage });
  const temporaryPassword = generateTemporaryPassword();
  try {
    await sendTemporaryPasswordEmail(user.email, temporaryPassword, appBaseUrl(req));
  } catch (error) {
    console.error(error.message);
    return res.json({ updated: true, message: genericMessage });
  }
  user.password = hashPassword(temporaryPassword);
  for (const [token, tokenUser] of tokens) {
    if (tokenUser.id === user.id) tokens.delete(token);
  }
  addNotification({ userId: user.id, type: "password_reset", title: "Password reset", description: "A temporary password was emailed to you. Sign in and change it from your profile.", page: "profile", entityId: user.id });
  res.json({ updated: true, message: genericMessage });
});
app.post("/api/auth/resend-verification", async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (!email) return bad(res, 400, "Bad Request", "Email is required.");
  if (email.length > 254) return bad(res, 400, "Bad Request", "Enter a valid email address.");
  if (!allowEmailAction(req, email)) return bad(res, 429, "Too Many Requests", "Too many email requests. Try again later.");
  const genericMessage = "If the account is waiting for verification, a link will be sent.";
  const user = users.find((item) => normalizeEmail(item.email) === email);
  if (!user || user.email_verified !== false) return res.json({ message: genericMessage });
  const previousToken = user.email_verification_token;
  const previousExpiry = user.email_verification_expires_at;
  const verificationToken = issueEmailVerification(user);
  try {
    await sendVerificationEmail(user.email, `${appBaseUrl(req)}/verify-email?token=${verificationToken}`);
  } catch (error) {
    user.email_verification_token = previousToken;
    user.email_verification_expires_at = previousExpiry;
    console.error(error.message);
    return res.json({ message: genericMessage });
  }
  res.json({ message: genericMessage });
});
function findUserByVerificationToken(token) {
  const hash = verificationTokenHash(token);
  return users.find((item) => {
    const stored = item.email_verification_token;
    if (typeof stored !== "string" || stored.length !== hash.length) return false;
    return crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(hash));
  });
}
function verificationPage(title, message, token) {
  const confirmation = token
    ? `<form method="post" action="/verify-email"><input type="hidden" name="token" value="${escapeEmailHtml(token)}"><button type="submit" class="btn primary" style="width:100%;margin-top:16px">Confirm email</button></form>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeEmailHtml(title)}</title><style>:root{--ink:#15324a;--muted:#71899b;--blue:#327da7;--cyan:#20b7c9;--glass:rgba(255,255,255,.72);--line:rgba(255,255,255,.72)}*{box-sizing:border-box}body{margin:0;min-height:100vh;font-family:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif;color:var(--ink);background:linear-gradient(135deg,#d8eff2 0%,#edf5f4 48%,#cedfe8 100%)}.card{max-width:420px;padding:32px;border-radius:24px;background:var(--glass);border:1px solid var(--line);backdrop-filter:blur(22px);box-shadow:0 18px 50px rgba(42,83,107,.12)}h1{margin:0 0 12px;font-size:26px;font-weight:800;letter-spacing:-.7px}p{line-height:1.6;color:var(--muted)}.btn{border:0;border-radius:11px;padding:12px 15px;font-weight:800;cursor:pointer;background:white;color:var(--navy);box-shadow:0 7px 18px rgba(49,91,112,.09)}.btn.primary{background:linear-gradient(135deg,#4dbaca,#327da7);color:white}.footer{margin-top:24px;text-align:center}.footer a{color:var(--blue);font-weight:700;text-decoration:none}.footer a:hover{text-decoration:underline}</style></head><body><main class="card" style="display:grid;place-items:center;min-height:100vh;padding:20px"><div style="width:100%;text-align:center"><h1>${escapeEmailHtml(title)}</h1><p>${escapeEmailHtml(message)}</p>${confirmation}<p class="footer"><a href="/">Return to FloodFlow</a></p></div></main></body></html>`;
}
app.get("/verify-email", (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const user = findUserByVerificationToken(token);
  let title = "Verification link not valid";
  let message = "This verification link is invalid or has already been used.";
  if (user && user.email_verification_expires_at && new Date(user.email_verification_expires_at) < new Date()) {
    title = "Verification link expired";
    message = "This link has expired. Go back to FloodFlow and resend the verification email.";
  } else if (user) {
    title = "Confirm your email";
    message = "Click the button below to verify your email address and activate your account.";
    return res.type("html").send(verificationPage(title, message, token));
  }
  res.type("html").send(verificationPage(title, message));
});
app.post("/verify-email", express.urlencoded({ extended: false, limit: "1kb" }), async (req, res) => {
  const user = findUserByVerificationToken(req.body.token);
  let title = "Verification link not valid";
  let message = "This verification link is invalid or has already been used. Request a new verification email and try again.";
  if (user && user.email_verification_expires_at && new Date(user.email_verification_expires_at) < new Date()) {
    title = "Verification link expired";
    message = "This link has expired. Go back to FloodFlow and resend the verification email.";
  } else if (user) {
    const previousToken = user.email_verification_token;
    const previousExpiry = user.email_verification_expires_at;
    user.email_verified = true;
    user.email_verification_token = null;
    user.email_verification_expires_at = null;
    addNotification({ userId: user.id, type: "account_created", title: "Email verified", description: "Your email is verified. Sign in to complete your profile.", page: "profile", entityId: user.id });
    try {
      await saveAppState(false);
    } catch (error) {
      user.email_verified = false;
      user.email_verification_token = previousToken;
      user.email_verification_expires_at = previousExpiry;
      console.error("Could not save email verification to the database:", error.message);
      res.status(503);
      return res.type("html").send(verificationPage("Verification temporarily unavailable", "We could not save your verification. Please try the link again in a moment."));
    }
    title = "Email verified";
    message = "Your email is verified. You can sign in now.";
  }
  res.type("html").send(verificationPage(title, message));
});

// User profile and notification routes
app.get("/api/users", auth, admin, (req, res) => res.json(users.map(publicUser)));
app.get("/api/users/me", auth, (req, res) => res.json(publicUser(req.user)));
app.patch("/api/users/me/password", auth, (req, res) => {
  if (configuredAdminEmail && req.user.email.toLowerCase() === configuredAdminEmail.toLowerCase()) {
    return bad(res, 403, "Forbidden", "The administrator password is managed in the service environment.");
  }
  const currentPassword = typeof req.body.current_password === "string" ? req.body.current_password : "";
  const newPassword = typeof req.body.new_password === "string" ? req.body.new_password : "";
  if (!verifyPassword(req.user.password, currentPassword)) return bad(res, 400, "Bad Request", "The current password is incorrect.");
  if (newPassword.length < 8 || newPassword.length > 72) return bad(res, 400, "Bad Request", "The new password must contain 8 to 72 characters.");
  if (!isSignupPassword(newPassword)) return bad(res, 400, "Bad Request", "The new password must include a number and a special character.");
  if (verifyPassword(req.user.password, newPassword)) return bad(res, 400, "Bad Request", "The new password must be different from the current password.");
  req.user.password = hashPassword(newPassword);
  for (const [token, user] of tokens) {
    if (user.id === req.user.id) tokens.delete(token);
  }
  addNotification({ userId: req.user.id, type: "password_reset", title: "Password changed", description: "Your password was changed. Please sign in again.", page: "profile", entityId: req.user.id });
  res.json({ updated: true, message: "Password changed. Please sign in again." });
});
app.get("/api/notifications", auth, (req, res) => {
  const visible = notifications.filter((notification) => notification.admin_only ? req.user.role === "admin" : notification.user_id === req.user.id);
  res.json(visible.sort((a, b) => new Date(b.created_at) - new Date(a.created_at)));
});
app.patch("/api/notifications/read-all", auth, (req, res) => {
  const readAt = now();
  notifications.forEach((notification) => {
    if (notification.admin_only ? req.user.role === "admin" : notification.user_id === req.user.id) notification.read_at ||= readAt;
  });
  res.json({ updated: true });
});
app.patch("/api/notifications/:id/read", auth, (req, res) => {
  const notification = notifications.find((item) => item.id === Number(req.params.id));
  if (!notification || (notification.admin_only ? req.user.role !== "admin" : notification.user_id !== req.user.id)) return bad(res, 404, "Not Found", "Notification not found.");
  notification.read_at ||= now();
  res.json(notification);
});
app.put("/api/users/me", auth, (req, res) => {
  const fields = ["name", "age", "sex", "sex_other", "barangay", "city", "address", "prescribed_medications", "profile_description", "profile_completed"];
  const updatedName = req.body.name ?? req.user.name;
  if (typeof updatedName !== "string" || updatedName.trim().length < 2 || updatedName.length > 120) return bad(res, 400, "Bad Request", "Name must contain 2 to 120 characters.");
  if (req.body.age !== undefined && req.body.age !== null && (!Number.isInteger(Number(req.body.age)) || Number(req.body.age) < 1 || Number(req.body.age) > 120)) return bad(res, 400, "Bad Request", "Age must be a whole number from 1 to 120.");
  if (req.body.sex !== undefined && !["male", "female", "prefer not to say", "other"].includes(req.body.sex)) return bad(res, 400, "Bad Request", "Choose a valid sex option.");
  if (req.body.sex === "other" && (typeof req.body.sex_other !== "string" || !req.body.sex_other.trim() || req.body.sex_other.length > 80)) return bad(res, 400, "Bad Request", "Please write in your selection (up to 80 characters).");
  if (req.body.coverage_area_id !== undefined && req.body.coverage_area_id !== null && req.body.coverage_area_id !== "") {
    const area = findCoverage(req.body.coverage_area_id);
    if (!area || !area.is_active) return bad(res, 400, "Bad Request", "Choose an active coverage area.");
  }
  for (const field of fields) if (req.body[field] !== undefined) req.user[field] = req.body[field];
  req.user.name = updatedName.trim();
  if (req.body.age !== undefined && req.body.age !== null) req.user.age = Number(req.body.age);
  if (req.body.coverage_area_id !== undefined) req.user.coverage_area_id = req.body.coverage_area_id ? Number(req.body.coverage_area_id) : null;
  if (req.user.sex !== "other") req.user.sex_other = null;
  else req.user.sex_other = req.user.sex_other.trim();
  for (const field of ["barangay", "city"]) {
    if (typeof req.user[field] === "string") req.user[field] = req.user[field].trim().slice(0, 100);
  }
  for (const field of ["address", "prescribed_medications", "profile_description"]) {
    if (typeof req.user[field] === "string") req.user[field] = req.user[field].slice(0, 1000);
  }
  res.json(publicUser(req.user));
});
app.get("/api/users/:id", auth, admin, (req, res) => { const u = findUser(req.params.id); if (!u) return bad(res, 404, "Not Found", "Resource not found."); res.json(publicUser(u)); });
app.put("/api/users/:id", auth, admin, (req, res) => {
  const u = findUser(req.params.id);
  if (!u) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.body.email !== undefined && users.some((user) => user.id !== u.id && user.email.toLowerCase() === String(req.body.email).toLowerCase())) {
    return bad(res, 409, "Conflict", "An account with that email already exists.");
  }
  if (req.body.role !== undefined && !["civilian", "responder", "admin"].includes(req.body.role)) return bad(res, 400, "Bad Request", "Invalid user role.");
  const fields = ["name", "email", "role", "coverage_area_id"];
  for (const field of fields) if (req.body[field] !== undefined) u[field] = req.body[field];
  if (req.body.coverage_area_id !== undefined) u.coverage_area_id = req.body.coverage_area_id ? Number(req.body.coverage_area_id) : null;
  res.json(publicUser(u));
});
app.delete("/api/users/:id", auth, admin, async (req, res) => {
  const i = users.findIndex((u) => u.id === Number(req.params.id));
  if (i < 0) return bad(res, 404, "Not Found", "Resource not found.");
  await deletePhotosForEntity("profile", users[i].id);
  users.splice(i, 1);
  res.status(204).send();
});
app.get("/api/users/me/profile-photo", auth, async (req, res) => res.json((await photoList("profile", req.user.id))[0] || null));
app.post("/api/users/me/profile-photo", auth, async (req, res) => {
  try {
    const image = photoInput(req.body);
    await deletePhotosForEntity("profile", req.user.id);
    const id = await persistPhoto("profile", req.user.id, req.user.id, image);
    res.status(201).json({ id });
  } catch (error) { bad(res, 400, "Bad Request", error.message); }
});
app.delete("/api/users/me/profile-photo", auth, async (req, res) => {
  await deletePhotosForEntity("profile", req.user.id);
  res.status(204).send();
});

// Coverage-area and suggestion routes
app.get("/api/coverage-areas/options", (req, res) => res.json(coverageAreas.filter((area) => area.is_active).map(({ id, name, barangay, city }) => ({ id, name, barangay, city }))));
app.get("/api/coverage-areas", auth, (req, res) => res.json(coverageAreas));
app.post("/api/coverage-areas", auth, admin, (req, res) => {
  const inputError = coverageAreaInputError(req.body, true);
  if (inputError === "DUPLICATE") return bad(res, 409, "Conflict", "That barangay is already a coverage area.");
  if (inputError) return bad(res, 400, "Bad Request", inputError);
  const { name, barangay, city, district, is_coastal_riverfront, description, is_active } = req.body;
  const area = { id: newId(), name: name.trim(), barangay: barangay.trim(), city: (city || "").trim() || "Cagayan de Oro", district, is_coastal_riverfront: is_coastal_riverfront === true, description: description ?? null, is_active: is_active !== false, created_at: now() };
  coverageAreas.push(area);
  users.filter((user) => user.id !== req.user.id).forEach((user) => addNotification({ userId: user.id, type: "coverage_area", title: "New coverage area", description: `${area.name} in ${area.barangay}, ${area.city} is now available.`, page: "coverage", entityId: area.id }));
  res.status(201).json(area);
});
app.get("/api/coverage-area-suggestions", auth, admin, (req, res) => res.json(coverageAreaSuggestions.map((suggestion) => ({ ...suggestion, submitted_by_name: findUser(suggestion.submitted_by)?.name || "Deleted user" }))));
app.post("/api/coverage-area-suggestions", auth, (req, res) => {
  const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
  const barangay = typeof req.body.barangay === "string" ? req.body.barangay.trim() : "";
  const city = typeof req.body.city === "string" ? req.body.city.trim() : "";
  const district = req.body.district;
  const description = typeof req.body.description === "string" ? req.body.description.trim() : "";
  if (name.length < 2 || name.length > 100 || barangay.length < 2 || barangay.length > 100 || city.length < 2 || city.length > 100) return bad(res, 400, "Bad Request", "Name, barangay, and city must each contain 2 to 100 characters.");
  if (!["first_district", "second_district"].includes(district)) return bad(res, 400, "Bad Request", "Choose a valid district.");
  if (description.length > 500) return bad(res, 400, "Bad Request", "Description must be 500 characters or fewer.");
  const duplicate = coverageAreas.some((area) => area.barangay.toLocaleLowerCase("en") === barangay.toLocaleLowerCase("en") && area.city.toLocaleLowerCase("en") === city.toLocaleLowerCase("en"))
    || coverageAreaSuggestions.some((suggestion) => suggestion.status === "pending" && suggestion.barangay.toLocaleLowerCase("en") === barangay.toLocaleLowerCase("en") && suggestion.city.toLocaleLowerCase("en") === city.toLocaleLowerCase("en"));
  if (duplicate) return bad(res, 409, "Conflict", "A coverage area or pending suggestion already exists for that barangay and city.");
  const suggestion = { id: newId(), name, barangay, city, district, description, status: "pending", submitted_by: req.user.id, submitted_at: now(), reviewed_by: null, reviewed_at: null, review_note: null, approved_area_id: null };
  coverageAreaSuggestions.push(suggestion);
  addNotification({ userId: req.user.id, type: "area_suggestion", title: "Area suggestion submitted", description: `${name} is awaiting admin review.`, page: "coverage", entityId: suggestion.id });
  addNotification({ adminOnly: true, type: "area_suggestion", title: "New area suggestion", description: `${req.user.name} suggested ${name} in ${barangay}, ${city}.`, page: "coverage", entityId: suggestion.id });
  res.status(201).json(suggestion);
});
app.patch("/api/coverage-area-suggestions/:id", auth, admin, (req, res) => {
  const suggestion = findCoverageSuggestion(req.params.id);
  if (!suggestion) return bad(res, 404, "Not Found", "Coverage area suggestion not found.");
  if (suggestion.status !== "pending") return bad(res, 409, "Conflict", "This suggestion has already been reviewed.");
  if (!["approved", "rejected"].includes(req.body.decision)) return bad(res, 400, "Bad Request", "Choose approve or reject.");
  suggestion.status = req.body.decision;
  suggestion.reviewed_by = req.user.id;
  suggestion.reviewed_at = now();
  suggestion.review_note = typeof req.body.note === "string" ? req.body.note.trim().slice(0, 500) : null;
  if (suggestion.status === "approved") {
    const duplicate = coverageAreas.some((area) => area.barangay.toLocaleLowerCase("en") === suggestion.barangay.toLocaleLowerCase("en") && area.city.toLocaleLowerCase("en") === suggestion.city.toLocaleLowerCase("en"));
    if (duplicate) {
      suggestion.status = "pending";
      suggestion.reviewed_by = null;
      suggestion.reviewed_at = null;
      return bad(res, 409, "Conflict", "A coverage area already exists for that barangay and city.");
    }
    const area = { id: newId(), name: suggestion.name, barangay: suggestion.barangay, city: suggestion.city, district: suggestion.district, is_coastal_riverfront: false, description: suggestion.description, is_active: true, created_at: now() };
    coverageAreas.push(area);
    suggestion.approved_area_id = area.id;
  }
  addNotification({ userId: suggestion.submitted_by, type: "area_review", title: "Area suggestion reviewed", description: suggestion.status === "approved" ? `${suggestion.name} was approved and is now active.` : `${suggestion.name} was not approved.${suggestion.review_note ? ` ${suggestion.review_note}` : ""}`, page: "coverage", entityId: suggestion.id });
  res.json(suggestion);
});
app.get("/api/coverage-areas/:id", auth, (req, res) => { const a = findCoverage(req.params.id); if (!a) return bad(res, 404, "Not Found", "Resource not found."); res.json(a); });
app.put("/api/coverage-areas/:id", auth, admin, (req, res) => {
  const a = findCoverage(req.params.id);
  if (!a) return bad(res, 404, "Not Found", "Resource not found.");
  const inputError = coverageAreaInputError(req.body, false, a.id);
  if (inputError === "DUPLICATE") return bad(res, 409, "Conflict", "That barangay is already a coverage area.");
  if (inputError) return bad(res, 400, "Bad Request", inputError);
  for (const field of ["name", "barangay", "city", "district", "is_coastal_riverfront", "description", "is_active"]) {
    if (req.body[field] !== undefined) a[field] = typeof req.body[field] === "string" && field !== "description" ? req.body[field].trim() : req.body[field];
  }
  res.json(a);
});
app.delete("/api/coverage-areas/:id", auth, admin, (req, res) => { const i = coverageAreas.findIndex((a) => a.id === Number(req.params.id)); if (i < 0) return bad(res, 404, "Not Found", "Resource not found."); if (streets.some((s) => s.coverage_area_id === coverageAreas[i].id)) return bad(res, 409, "Conflict", "The coverage area has existing streets."); coverageAreas.splice(i, 1); res.status(204).send(); });

// Street catalog and nearby-alternative routes
app.get("/api/streets", auth, (req, res) => {
  let list = streets.filter((s) => req.user.role === "admin" || s.is_active);
  if (req.query.coverage_area_id) list = list.filter((s) => s.coverage_area_id === Number(req.query.coverage_area_id));
  if (req.query.q) {
      const query = String(req.query.q).trim().toLocaleLowerCase("en");
      const searchable = (street) => [
        street.name,
        street.address?.house_number,
        street.address?.barangay,
        ...Object.values(street.address?.tags || {}),
        ...Object.values(street.attributes || {}),
      ].flat().filter(Boolean).join(" ").toLocaleLowerCase("en");
      list = list.filter((s) => searchable(s).includes(query));
  }
  if (req.query.flood_level) list = list.filter((s) => {
    const level = computeStreetStatus(s).level;
    return req.query.flood_level === "high_risk" ? ["high", "severe"].includes(level) : level === req.query.flood_level;
  });
  for (const key of ["page", "limit"]) {
    if (req.query[key] !== undefined && !/^\d+$/.test(String(req.query[key]))) return bad(res, 400, "Bad Request", `${key} must be a whole number.`);
  }
    const page = Math.max(1, Number(req.query.page || 1)), limit = Math.min(1000, Math.max(1, Number(req.query.limit || 20)));
  res.json(list.slice((page - 1) * limit, page * limit).map(withStreetStatus));
});
app.get("/api/streets/summary", auth, (req, res) => res.json({
    street_catalog_count: streets.length,
    named_street_count: osmStreetCatalog.named_street_count,
    unnamed_segment_count: osmStreetCatalog.unnamed_segment_count,
  road_segment_count: osmStreetCatalog.road_segment_count,
  named_road_segment_count: osmStreetCatalog.named_road_segment_count,
  source: osmStreetCatalog.source,
  generated_at: osmStreetCatalog.generated_at,
  attribution: "© OpenStreetMap contributors, ODbL 1.0",
}));
app.post("/api/streets", auth, admin, (req, res) => { const area = findCoverage(req.body.coverage_area_id); if (!area) return bad(res, 404, "Not Found", "Resource not found."); if (!area.is_active) return bad(res, 409, "Conflict", "Coverage area is inactive."); const s = { id: newId(), ...req.body, is_active: req.body.is_active !== false, connected_street_ids: req.body.connected_street_ids || [], created_at: now(), flood_status: null }; streets.push(s); res.status(201).json(withStreetStatus(s)); });
app.get("/api/streets/:id", auth, (req, res) => { const s = findStreet(req.params.id); if (!s) return bad(res, 404, "Not Found", "Resource not found."); res.json(withStreetStatus(s)); });
app.patch("/api/streets/:id", auth, admin, (req, res) => { const s = findStreet(req.params.id); if (!s) return bad(res, 404, "Not Found", "Resource not found."); const nameError = checkText(req.body.name, "Street name", 1, 200, false); if (nameError) return bad(res, 400, "Bad Request", nameError); Object.assign(s, req.body); res.json(withStreetStatus(s)); });
app.delete("/api/streets/:id", auth, admin, (req, res) => { const s = findStreet(req.params.id); if (!s) return bad(res, 404, "Not Found", "Resource not found."); if (reports.some((r) => r.street_id === s.id) || assistanceRequests.some((a) => a.street_id === s.id)) return bad(res, 409, "Conflict", "Street has existing reports or assistance requests."); const i = streets.indexOf(s); streets.splice(i, 1); streets.forEach((x) => x.connected_street_ids = (x.connected_street_ids || []).filter((id) => id !== s.id)); res.status(204).send(); });
app.get("/api/streets/:id/bypasses", auth, (req, res) => {
  const s = findStreet(req.params.id); if (!s) return bad(res, 404, "Not Found", "Resource not found.");
  const radiusMeters = 1500;
  const rank = { clear: 0, low: 1, moderate: 2, no_recent_reports: 3 };
  const hasOrigin = Number.isFinite(Number(s.latitude)) && Number.isFinite(Number(s.longitude));
  const distanceMeters = (street) => {
    if (!hasOrigin || !Number.isFinite(Number(street.latitude)) || !Number.isFinite(Number(street.longitude))) return null;
    const radians = (degrees) => degrees * Math.PI / 180;
    const latitudeDelta = radians(Number(street.latitude) - Number(s.latitude));
    const longitudeDelta = radians(Number(street.longitude) - Number(s.longitude));
    const a = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(Number(s.latitude))) * Math.cos(radians(Number(street.latitude))) * Math.sin(longitudeDelta / 2) ** 2;
    return Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  };
  const linkedIds = new Set(s.connected_street_ids || []);
  const candidateMap = new Map();
  const addCandidate = (street, isConnected) => {
    if (!street || street.id === s.id || !street.is_active || street.name.startsWith("Unnamed ")) return;
    const distance = distanceMeters(street);
    if (!isConnected && (distance === null || distance > radiusMeters)) return;
    const result = withStreetStatus(street);
    if (["high", "severe"].includes(result.flood_status.level)) return;
    const candidate = { ...result, distance_m: distance, is_connected: isConnected };
    const previous = candidateMap.get(street.id);
    if (!previous || (isConnected && !previous.is_connected)) candidateMap.set(street.id, candidate);
  };
  for (const id of linkedIds) addCandidate(findStreet(id), true);
  streets.forEach((street) => addCandidate(street, false));
  const suggestions = [...candidateMap.values()]
    .sort((a, b) => (rank[a.flood_status.level] ?? 4) - (rank[b.flood_status.level] ?? 4) || (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity))
    .slice(0, 8)
    .map((street) => ({
      street_id: street.id,
      name: street.name,
      address: street.address,
      level: street.flood_status.level,
      active_report_count: street.flood_status.active_report_count,
      last_updated: street.flood_status.last_updated,
      distance_m: street.distance_m,
      is_connected: street.is_connected,
      note: street.flood_status.level === "no_recent_reports" ? "Unknown from recent reports. No reports does not mean safe." : street.flood_status.level === "moderate" ? "Recent reports indicate moderate flooding." : "Based on recent community reports.",
    }));
  res.json({
    street_id: s.id,
    street_details: streetSummary(s),
    computed_at: now(),
    search_radius_m: radiusMeters,
    disclaimer: "Nearby street candidates only, not a routed detour. Distance is straight-line; flood reports may be incomplete or out of date. No recent reports means conditions are unknown, not safe.",
    suggestions,
  });
});

// Flood report and verification routes
app.get("/api/reports", auth, (req, res) => {
  let list = [...reports];
  if (req.query.mine === "true") list = list.filter((r) => r.reporter_id === req.user.id);
  if (req.user.role !== "admin") list = list.filter((r) => r.status !== "rejected" || r.reporter_id === req.user.id);
  if (req.query.active !== "false") list = list.filter((r) => r.is_active);
  if (req.query.street_id) list = list.filter((r) => r.street_id === Number(req.query.street_id));
  if (req.query.status) list = list.filter((r) => r.status === req.query.status);
  if (req.query.severity) list = list.filter((r) => r.severity === req.query.severity);
  if (req.query.coverage_area_id) list = list.filter((r) => findStreet(r.street_id)?.coverage_area_id === Number(req.query.coverage_area_id));
  list.sort((a, b) => new Date(b.observed_at) - new Date(a.observed_at));
  res.json(list.map(withReportStreet));
});
app.post("/api/reports", auth, (req, res) => {
  const inputError = reportInputError(req.body, true);
  if (inputError) return bad(res, 400, "Bad Request", inputError);
  const street = findStreet(req.body.street_id);
  if (!street || !street.is_active) return bad(res, 404, "Not Found", "Resource not found.");
  const observed = req.body.observed_at ? new Date(req.body.observed_at) : new Date();
  if (Number.isNaN(observed.getTime()) || observed.getTime() > Date.now() || observed.getTime() < Date.now() - 24 * 3600000) return bad(res, 400, "Bad Request", "Observed time must be within the last 24 hours.");
  const report = { id: newId(), street_id: street.id, reporter_id: req.user.id, severity: req.body.severity, description: req.body.description || null, location_details: req.body.location_details || null, observed_at: observed.toISOString(), expires_at: new Date(observed.getTime() + 6 * 3600000).toISOString(), is_active: true, status: "pending", verified_by: null, verified_at: null, verification_reason: null, resolved_at: null, created_at: now(), updated_at: now() };
  reports.push(report);
  addNotification({ userId: req.user.id, type: "report_submitted", title: "Flood report submitted", description: `Your ${report.severity} report for ${street.name} is awaiting review.`, page: "reports", entityId: report.id });
  addNotification({ adminOnly: true, type: "report_submitted", title: "New flood report", description: `${req.user.name} reported ${report.severity} flooding on ${street.name}.`, page: "reports", entityId: report.id });
  res.status(201).json(withReportStreet(report));
});
app.get("/api/reports/:id", auth, (req, res) => { const r = findReport(req.params.id); if (!r || (req.user.role !== "admin" && r.status === "rejected" && r.reporter_id !== req.user.id)) return bad(res, 404, "Not Found", "Resource not found."); res.json(withReportStreet(r)); });
app.get("/api/reports/:id/photos", auth, async (req, res) => {
  const r = findReport(req.params.id);
  if (!r || (r.status === "rejected" && req.user.role !== "admin" && r.reporter_id !== req.user.id)) return bad(res, 404, "Not Found", "Resource not found.");
  res.json(await photoList("report", r.id));
});
app.post("/api/reports/:id/photos", auth, async (req, res) => {
  const r = findReport(req.params.id);
  if (!r) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && r.reporter_id !== req.user.id) return bad(res, 403, "Forbidden", "You do not have permission to add photos to this report.");
  if (await countPhotos("report", r.id) >= 5) return bad(res, 400, "Bad Request", "A report can have up to 5 photos.");
  try { res.status(201).json({ id: await savePhoto("report", r.id, req.user.id, req.body) }); }
  catch (error) { bad(res, 400, "Bad Request", error.message); }
});
app.delete("/api/reports/:id/photos/:photoId", auth, async (req, res) => {
  const r = findReport(req.params.id);
  if (!r) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && r.reporter_id !== req.user.id) return bad(res, 403, "Forbidden", "You do not have permission to delete photos from this report.");
  if (!(await deletePhoto("report", r.id, Number(req.params.photoId)))) return bad(res, 404, "Not Found", "Photo not found.");
  res.status(204).send();
});
app.patch("/api/reports/:id", auth, (req, res) => {
  const report = findReport(req.params.id);
  if (!report) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && report.reporter_id !== req.user.id) return bad(res, 403, "Forbidden", "You do not have permission to perform this action.");
  if (req.user.role !== "admin" && report.status !== "pending" && req.body.status !== "resolved") return bad(res, 403, "Forbidden", "Only pending reports can be edited.");
  if (["rejected", "resolved"].includes(report.status) && req.body.status === "resolved") return bad(res, 409, "Conflict", "This report cannot be marked resolved.");
  const inputError = reportInputError(req.body, false);
  if (inputError) return bad(res, 400, "Bad Request", inputError);
  if (req.body.observed_at !== undefined) {
    const observed = new Date(req.body.observed_at).getTime();
    if (Number.isNaN(observed) || observed > Date.now() || observed < Date.now() - 24 * 3600000) return bad(res, 400, "Bad Request", "Observed time must be within the last 24 hours.");
  }
  if (req.body.status) {
    if (req.body.status !== "resolved") return bad(res, 400, "Bad Request", "Only resolved status is accepted.");
    report.status = "resolved";
    report.resolved_at = now();
  }
  ["severity", "description", "location_details", "observed_at"].forEach((key) => { if (req.body[key] !== undefined) report[key] = key === "observed_at" ? new Date(req.body[key]).toISOString() : req.body[key]; });
  report.updated_at = now();
  report.expires_at = new Date(new Date(report.observed_at).getTime() + 6 * 3600000).toISOString();
  if (req.body.status === "resolved") addNotification({ userId: report.reporter_id, type: "report_status", title: "Flood report resolved", description: `Your report for ${findStreet(report.street_id)?.name || "a street"} was marked resolved.`, page: "reports", entityId: report.id });
  res.json(withReportStreet(report));
});
app.delete("/api/reports/:id", auth, async (req, res) => {
  const r = findReport(req.params.id);
  if (!r) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && (r.reporter_id !== req.user.id || r.status !== "pending")) return bad(res, 403, "Forbidden", "You do not have permission to perform this action.");
  reports = reports.filter((x) => x !== r);
  await deletePhotosForEntity("report", r.id);
  assistanceRequests.forEach((a) => { if (a.report_id === r.id) a.report_id = null; });
  res.status(204).send();
});
app.patch("/api/reports/:id/verification", auth, admin, (req, res) => {
  const report = findReport(req.params.id);
  if (!report) return bad(res, 404, "Not Found", "Resource not found.");
  if (report.status === "resolved") return bad(res, 409, "Conflict", "A resolved report cannot be verified or rejected.");
  if (!["verified", "rejected"].includes(req.body.decision)) return bad(res, 400, "Bad Request", "Invalid decision.");
  if (req.body.decision === "rejected" && !req.body.reason) return bad(res, 400, "Bad Request", "A rejection reason is required.");
  report.status = req.body.decision;
  report.verified_by = req.user.id;
  report.verified_at = now();
  report.verification_reason = req.body.reason || null;
  report.updated_at = now();
  report.is_active = report.status !== "rejected";
  addNotification({ userId: report.reporter_id, type: "report_status", title: `Flood report ${report.status}`, description: report.status === "rejected" ? `Your report for ${findStreet(report.street_id)?.name || "a street"} was rejected. ${report.verification_reason}` : `Your report for ${findStreet(report.street_id)?.name || "a street"} was verified.`, page: "reports", entityId: report.id });
  res.json(withReportStreet(report));
});

// Advisory routes
app.get("/api/advisories", auth, (req, res) => res.json(advisories.map((a) => ({ ...a, is_active: new Date(a.starts_at) <= new Date() && new Date() < new Date(a.expires_at) }))));
app.post("/api/advisories", auth, admin, (req, res) => {
  const inputError = advisoryInputError(req.body, true);
  if (inputError) return bad(res, 400, "Bad Request", inputError);
  const starts = req.body.starts_at ? new Date(req.body.starts_at) : new Date();
  const expires = new Date(req.body.expires_at);
  if (expires <= starts) return bad(res, 400, "Bad Request", "Expiry must be later than start.");
  const advisory = { id: newId(), ...req.body, coverage_area_id: req.body.coverage_area_id || null, created_by: req.user.id, starts_at: starts.toISOString(), expires_at: expires.toISOString(), is_active: true, created_at: now(), updated_at: now() };
  advisories.push(advisory);
  users.filter((user) => user.id !== req.user.id).forEach((user) => addNotification({ userId: user.id, type: "advisory", title: "New advisory", description: `${advisory.title}: ${advisory.message.slice(0, 140)}`, page: "advisories", entityId: advisory.id }));
  res.status(201).json(advisory);
});
app.get("/api/advisories/:id", auth, (req, res) => { const a = findAdvisory(req.params.id); if (!a) return bad(res, 404, "Not Found", "Resource not found."); res.json(a); });
app.patch("/api/advisories/:id", auth, admin, (req, res) => { const a = findAdvisory(req.params.id); if (!a) return bad(res, 404, "Not Found", "Resource not found."); const inputError = advisoryInputError(req.body, false); if (inputError) return bad(res, 400, "Bad Request", inputError); if (new Date(req.body.expires_at ?? a.expires_at) <= new Date(req.body.starts_at ?? a.starts_at)) return bad(res, 400, "Bad Request", "Expiry must be later than start."); Object.assign(a, req.body); a.updated_at = now(); res.json(a); });
app.delete("/api/advisories/:id", auth, admin, (req, res) => { const i = advisories.findIndex((a) => a.id === Number(req.params.id)); if (i < 0) return bad(res, 404, "Not Found", "Resource not found."); advisories.splice(i, 1); res.status(204).send(); });

// Assistance and live-location routes
app.get("/api/assistance-requests", auth, (req, res) => res.json(( ["admin", "responder"].includes(req.user.role) ? assistanceRequests : assistanceRequests.filter((a) => a.requester_id === req.user.id)).map(withAssistanceStreet)));
app.post("/api/assistance-requests", auth, (req, res) => {
  const inputError = assistanceInputError(req.body, true);
  if (inputError) return bad(res, 400, "Bad Request", inputError);
  const street = findStreet(req.body.street_id);
  if (!street) return bad(res, 404, "Not Found", "Resource not found.");
  const reportId = req.body.report_id ? Number(req.body.report_id) : null;
  if (reportId && !findReport(reportId)) return bad(res, 404, "Not Found", "Resource not found.");
  const request = { id: newId(), requester_id: req.user.id, street_id: street.id, coverage_area_id: street.coverage_area_id, report_id: reportId, request_type: req.body.request_type, description: req.body.description, location_details: req.body.location_details || null, contact_number: req.body.contact_number, number_of_people: req.body.number_of_people, status: "open", status_note: null, handled_by: null, location_sharing_active: req.body.share_live_location === true, location_latitude: null, location_longitude: null, location_updated_at: null, created_at: now(), updated_at: now(), resolved_at: null };
  assistanceRequests.push(request);
  addNotification({ userId: req.user.id, type: "assistance_submitted", title: "Assistance request submitted", description: `Your ${request.request_type} request has been sent to the response team.`, page: "assistance", entityId: request.id });
  addNotification({ adminOnly: true, type: "assistance_submitted", title: "New rescue request", description: `${req.user.name} requested ${request.request_type} assistance near ${street.name}.`, page: "assistance", entityId: request.id });
  res.status(201).json(withAssistanceStreet(request));
});
app.get("/api/assistance-requests/:id", auth, (req, res) => { const a = findAssistance(req.params.id); if (!a || (req.user.role !== "admin" && req.user.role !== "responder" && a.requester_id !== req.user.id)) return bad(res, 404, "Not Found", "Resource not found."); res.json(withAssistanceStreet(a)); });
app.patch("/api/assistance-requests/:id/location", auth, (req, res) => {
  const request = findAssistance(req.params.id);
  if (!request) return bad(res, 404, "Not Found", "Resource not found.");
  if (request.requester_id !== req.user.id) return bad(res, 403, "Forbidden", "Only the person who made this request can share their location.");
  if (req.body.active === false) {
    request.location_sharing_active = false;
    request.location_latitude = null;
    request.location_longitude = null;
    request.location_updated_at = null;
    request.updated_at = now();
    return res.json(withAssistanceStreet(request));
  }
  if (["resolved", "cancelled"].includes(request.status)) return bad(res, 409, "Conflict", "Location sharing has ended with this rescue request.");
  if (req.body.active === true && req.body.latitude === undefined && req.body.longitude === undefined) {
    request.location_sharing_active = true;
    request.location_latitude = null;
    request.location_longitude = null;
    request.location_updated_at = null;
    request.updated_at = now();
    return res.json(withAssistanceStreet(request));
  }
  const latitude = Number(req.body.latitude);
  const longitude = Number(req.body.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return bad(res, 400, "Bad Request", "A valid GPS location is required.");
  request.location_sharing_active = true;
  request.location_latitude = latitude;
  request.location_longitude = longitude;
  request.location_updated_at = now();
  res.json(withAssistanceStreet(request));
});
app.get("/api/assistance-requests/:id/photos", auth, async (req, res) => {
  const a = findAssistance(req.params.id);
  if (!a || (req.user.role !== "admin" && req.user.role !== "responder" && a.requester_id !== req.user.id)) return bad(res, 404, "Not Found", "Resource not found.");
  res.json(await photoList("assistance", a.id));
});
app.post("/api/assistance-requests/:id/photos", auth, async (req, res) => {
  const a = findAssistance(req.params.id);
  if (!a) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && a.requester_id !== req.user.id) return bad(res, 403, "Forbidden", "You do not have permission to add photos to this request.");
  if (await countPhotos("assistance", a.id) >= 5) return bad(res, 400, "Bad Request", "An assistance request can have up to 5 photos.");
  try { res.status(201).json({ id: await savePhoto("assistance", a.id, req.user.id, req.body) }); }
  catch (error) { bad(res, 400, "Bad Request", error.message); }
});
app.delete("/api/assistance-requests/:id/photos/:photoId", auth, async (req, res) => {
  const a = findAssistance(req.params.id);
  if (!a) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && a.requester_id !== req.user.id) return bad(res, 403, "Forbidden", "You do not have permission to delete photos from this request.");
  if (!(await deletePhoto("assistance", a.id, Number(req.params.photoId)))) return bad(res, 404, "Not Found", "Photo not found.");
  res.status(204).send();
});
app.patch("/api/assistance-requests/:id", auth, (req, res) => {
  const request = findAssistance(req.params.id);
  if (!request) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && request.requester_id !== req.user.id) return bad(res, 403, "Forbidden", "You do not have permission.");
  const inputError = assistanceInputError(req.body, false);
  if (inputError) return bad(res, 400, "Bad Request", inputError);
  for (const field of ["request_type", "description", "location_details", "contact_number", "number_of_people"]) {
    if (req.body[field] !== undefined) request[field] = req.body[field];
  }
  request.updated_at = now();
  res.json(withAssistanceStreet(request));
});
app.delete("/api/assistance-requests/:id", auth, async (req, res) => {
  const i = assistanceRequests.findIndex((a) => a.id === Number(req.params.id));
  if (i < 0) return bad(res, 404, "Not Found", "Resource not found.");
  if (req.user.role !== "admin" && assistanceRequests[i].requester_id !== req.user.id) return bad(res, 403, "Forbidden", "You do not have permission.");
  await deletePhotosForEntity("assistance", assistanceRequests[i].id);
  assistanceRequests.splice(i, 1);
  res.status(204).send();
});
app.patch("/api/assistance-requests/:id/status", auth, responderOrAdmin, (req, res) => {
  const request = findAssistance(req.params.id);
  if (!request) return bad(res, 404, "Not Found", "Resource not found.");
  if (!["acknowledged", "in_progress", "resolved", "cancelled"].includes(req.body.status)) return bad(res, 400, "Bad Request", "Invalid status.");
  if (!(ASSISTANCE_NEXT[request.status] || []).includes(req.body.status)) {
    return bad(res, 409, "Conflict", `A request cannot go from ${request.status.replaceAll("_", " ")} to ${req.body.status.replaceAll("_", " ")}.`);
  }
  request.status = req.body.status;
  request.status_note = req.body.status_note || null;
  request.handled_by = req.user.id;
  request.updated_at = now();
  if (["resolved", "cancelled"].includes(request.status)) {
    request.resolved_at = now();
    request.location_sharing_active = false;
    request.location_latitude = null;
    request.location_longitude = null;
    request.location_updated_at = null;
  }
  addNotification({ userId: request.requester_id, type: "assistance_status", title: "Rescue request updated", description: `Your request is now ${request.status.replaceAll("_", " ")}.${request.status_note ? ` ${request.status_note}` : ""}`, page: "assistance", entityId: request.id });
  res.json(withAssistanceStreet(request));
});

// Serve the application shell for the root URL
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.too.large" || err?.status === 413 || err?.name === "PayloadTooLargeError") {
    return bad(res, 413, "Payload Too Large", "Each image must be smaller than 5 MB.");
  }
  if (err?.type === "entity.parse.failed") {
    return bad(res, 400, "Bad Request", "Validation failed.");
  }
  console.error(err);
  return bad(res, 500, "Internal Server Error", "Something went wrong.");
});

const ready = initializePersistence().catch((error) => {
  console.error("Failed to connect to MongoDB:", error.message);
  throw error;
});

// Start the HTTP server only when this file is the process entry point
if (require.main === module) {
  ready
    .then(() => {
      app.listen(port, () => console.log(`FloodFlow is running at http://localhost:${port}`));
    })
    .catch(() => process.exit(1));
}

module.exports = app;
module.exports.ready = ready;
