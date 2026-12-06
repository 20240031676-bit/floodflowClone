"use strict";

const { STATUS_CODES } = require("http");

// Error type used everywhere in the API. The error handler in app.js turns it
// into the `Error` schema from the OpenAPI file: { status, error, message, details? }.
class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const badRequest = (message = "Validation failed.", details) => new ApiError(400, message, details);
const unauthorized = (message = "Authentication token is missing or invalid.") => new ApiError(401, message);
const forbidden = (message = "You do not have permission to perform this action.") => new ApiError(403, message);
const notFound = (message = "Resource not found.") => new ApiError(404, message);
const conflict = (message = "The request conflicts with the current state of the resource.") =>
  new ApiError(409, message);

function errorBody(status, message, details) {
  const body = { status, error: STATUS_CODES[status] || "Error", message };
  if (details) body.details = details;
  return body;
}

module.exports = { ApiError, badRequest, unauthorized, forbidden, notFound, conflict, errorBody };
