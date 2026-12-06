"use strict";

const path = require("path");
const express = require("express");
const swaggerUi = require("swagger-ui-express");
const YAML = require("yamljs");

const apiRoutes = require("./src/routes");
const { ApiError, errorBody } = require("./src/errors");
const { seedIfEmpty } = require("./src/seed");

const swaggerDocument = YAML.load(path.join(__dirname, "docs", "ITCC14API_MojoGojo_Final.yaml"));

seedIfEmpty();

const app = express();
app.disable("x-powered-by");

// Minimal CORS so a front end on another port (for example the Vite dev server) can call the API.
app.use((req, res, next) => {
  res.set({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Expose-Headers": "X-Total-Count",
  });
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

app.use(express.json());

app.get("/", (req, res) => {
  res.json({ name: swaggerDocument.info.title, version: swaggerDocument.info.version, docs: "/api" });
});

// The API and the Swagger UI share the /api prefix (the spec's server URL is http://localhost:3000/api).
// API routes go first; the UI is only served for the /api page itself and its static files.
app.use("/api", apiRoutes);
app.use("/api", swaggerUi.serve);
app.get("/api", swaggerUi.setup(swaggerDocument, { swaggerOptions: { persistAuthorization: true } }));

app.use((req, res) => {
  res.status(404).json(errorBody(404, `Route ${req.method} ${req.path} not found.`));
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof ApiError) return res.status(err.status).json(errorBody(err.status, err.message, err.details));
  if (err.type === "entity.parse.failed") {
    return res.status(400).json(errorBody(400, "Validation failed.", [{ field: "body", issue: "is not valid JSON" }]));
  }
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json(errorBody(err.status, err.message));
  console.error(err);
  res.status(500).json(errorBody(500, "Something went wrong on the server."));
});

module.exports = app;
