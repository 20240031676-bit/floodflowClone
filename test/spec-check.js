"use strict";

// Checks real API responses against the OpenAPI file in docs/, so the code and the spec cannot drift apart.
const path = require("path");
const YAML = require("yamljs");

const spec = YAML.load(path.join(__dirname, "..", "docs", "ITCC14API_MojoGojo_Final.yaml"));

const resolve = (node) => (node && node.$ref ? node.$ref.replace("#/", "").split("/").reduce((o, k) => o[k], spec) : node);

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function validate(schema, value, where, errors) {
  schema = resolve(schema);
  if (value === null) {
    if (!schema.nullable) errors.push(`${where}: null is not allowed`);
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${where}: "${value}" is not one of ${schema.enum.join(", ")}`);
  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || Array.isArray(value)) return errors.push(`${where}: expected an object`);
      for (const key of schema.required || []) if (!(key in value)) errors.push(`${where}.${key}: required but missing`);
      for (const [key, v] of Object.entries(value)) {
        const prop = (schema.properties || {})[key];
        if (!prop) errors.push(`${where}.${key}: not defined in the schema`);
        else validate(prop, v, `${where}.${key}`, errors);
      }
      break;
    }
    case "array":
      if (!Array.isArray(value)) return errors.push(`${where}: expected an array`);
      value.forEach((item, i) => validate(schema.items, item, `${where}[${i}]`, errors));
      break;
    case "string":
      if (typeof value !== "string") errors.push(`${where}: expected a string`);
      else if (schema.format === "date-time" && !DATE_TIME.test(value)) errors.push(`${where}: "${value}" is not a date-time`);
      break;
    case "integer":
      if (!Number.isInteger(value)) errors.push(`${where}: expected an integer`);
      break;
    case "number":
      if (typeof value !== "number") errors.push(`${where}: expected a number`);
      break;
    case "boolean":
      if (typeof value !== "boolean") errors.push(`${where}: expected a boolean`);
      break;
  }
}

// Returns a list of problems (empty = the response matches the spec for that operation).
function conformanceErrors(pathTemplate, method, status, body) {
  const operation = spec.paths[pathTemplate] && spec.paths[pathTemplate][method];
  if (!operation) return [`${method.toUpperCase()} ${pathTemplate} is not in the OpenAPI file`];
  const response = resolve(operation.responses[String(status)]);
  if (!response) return [`status ${status} is not documented for ${method.toUpperCase()} ${pathTemplate}`];
  if (!response.content) return body ? [`status ${status} should have no body`] : [];
  const errors = [];
  validate(response.content["application/json"].schema, body, "body", errors);
  return errors;
}

module.exports = { conformanceErrors };
