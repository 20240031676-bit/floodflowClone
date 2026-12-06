"use strict";

const fs = require("fs");
const path = require("path");

// Tiny data store. Everything lives in memory and is written to a JSON file after
// every change, so data survives a restart. Set DB_FILE="" to keep everything in
// memory only (the tests do this), or DB_FILE=/some/path.json to move the file.
const FILE =
  process.env.DB_FILE === undefined ? path.join(__dirname, "..", "data", "db.json") : process.env.DB_FILE;

const TABLES = ["users", "coverageAreas", "streets", "reports", "advisories", "assistanceRequests"];

function emptyState() {
  const state = { seq: {} };
  for (const table of TABLES) {
    state[table] = [];
    state.seq[table] = 0;
  }
  return state;
}

function load() {
  if (FILE && fs.existsSync(FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(FILE, "utf8"));
      const state = emptyState();
      for (const table of TABLES) {
        state[table] = saved[table] || [];
        state.seq[table] = (saved.seq && saved.seq[table]) || 0;
      }
      return state;
    } catch (err) {
      console.warn(`Could not read ${FILE} (${err.message}). Starting with an empty database.`);
    }
  }
  return emptyState();
}

const db = {
  state: load(),

  nextId(table) {
    return ++this.state.seq[table];
  },

  save() {
    if (!FILE) return;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, FILE);
  },
};

module.exports = db;
