"use strict";

const db = require("./db");
const { hashPassword } = require("./auth");
const { nowIso } = require("./validate");

// Runs once when the database is empty.
//  - Creates the first admin account (the spec only lets an existing admin promote others).
//  - Adds a little sample data taken from the examples in the OpenAPI file (Carmen, Villarin Street,
//    Max Suniel Street) so Swagger "Try it out" has something to work with.
//    Set SEED_SAMPLE=false to skip the sample data.
function seedIfEmpty() {
  if (db.state.users.length > 0) return;

  const email = (process.env.ADMIN_EMAIL || "admin@floodflow.example").toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "Admin12345!";
  const now = nowIso();

  db.state.users.push({
    id: db.nextId("users"),
    name: "FloodFlow Admin",
    email,
    password_hash: hashPassword(password),
    role: "admin",
    coverage_area_id: null,
    created_at: now,
  });

  if (process.env.SEED_SAMPLE !== "false") {
    const area = {
      id: db.nextId("coverageAreas"),
      name: "Carmen",
      barangay: "Carmen",
      city: "Cagayan de Oro",
      district: "first_district",
      is_coastal_riverfront: true,
      description: "Low-lying area near the Cagayan River.",
      is_active: true,
      created_at: now,
    };
    db.state.coverageAreas.push(area);

    const villarin = {
      id: db.nextId("streets"),
      name: "Villarin Street",
      coverage_area_id: area.id,
      latitude: 8.4906,
      longitude: 124.6445,
      connected_street_ids: [],
      is_active: true,
      created_at: now,
    };
    const maxSuniel = {
      id: db.nextId("streets"),
      name: "Max Suniel Street",
      coverage_area_id: area.id,
      latitude: null,
      longitude: null,
      connected_street_ids: [villarin.id],
      is_active: true,
      created_at: now,
    };
    villarin.connected_street_ids.push(maxSuniel.id);
    db.state.streets.push(villarin, maxSuniel);
  }

  db.save();
  console.log(`Created the first admin account: ${email} (password from ADMIN_PASSWORD, see README).`);
}

module.exports = { seedIfEmpty };
