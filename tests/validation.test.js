"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { validateBody, parseQuery, parseId, paginate, PAGING } = require("../src/validate");

test("validateBody enforces types, required fields, nullability, and normalization", () => {
  const schema = {
    name: { type: "string", required: true, min: 2, max: 20 },
    email: { type: "string", required: true, format: "email" },
    age: { type: "integer", required: false, min: 1, max: 120 },
    active: { type: "boolean", required: true },
    tags: { type: "integerArray", required: false, min: 1 },
    note: { type: "string", nullable: true, required: false },
  };

  assert.throws(
    () => validateBody(null, schema),
    (error) => error.status === 400 && error.details[0].field === "body"
  );
  assert.throws(
    () => validateBody({ name: "A", email: "bad", active: "yes", extra: true, tags: [1, 0] }, schema),
    (error) => error.status === 400
  );

  const normalized = validateBody(
    { name: "  Alice  ", email: "  ALICE@EXAMPLE.TEST ", age: 30, active: true, tags: [2, 2, 3], note: null },
    schema
  );
  assert.deepEqual(normalized, {
    name: "Alice",
    email: "alice@example.test",
    age: 30,
    active: true,
    tags: [2, 3],
    note: null,
  });

  assert.throws(
    () => validateBody({ name: "Alice", email: "alice@example.test", active: true, note: null }, { ...schema, note: { type: "string", nullable: false } }),
    (error) => error.status === 400
  );
});

test("validateBody accepts partial updates only when at least one known field is present", () => {
  const schema = {
    title: { type: "string", required: true, min: 2 },
    enabled: { type: "boolean", required: true },
  };
  assert.deepEqual(validateBody({ title: " Updated " }, schema, { partial: true }), { title: "Updated" });
  assert.throws(() => validateBody({}, schema, { partial: true }), (error) => error.status === 400);
  assert.throws(() => validateBody({ unknown: true }, schema, { partial: true }), (error) => error.status === 400);
});

test("parseQuery validates paging, booleans, enums, and duplicate values", () => {
  assert.deepEqual(parseQuery({}, PAGING), { page: 1, limit: 20 });
  assert.deepEqual(parseQuery({ page: "3", limit: "100" }, PAGING), { page: 3, limit: 100 });
  for (const query of [{ page: "0" }, { limit: "101" }, { page: "1.5" }, { page: "Infinity" }]) {
    assert.throws(() => parseQuery(query, PAGING), (error) => error.status === 400);
  }
  assert.deepEqual(
    parseQuery({ active: "true", level: "high" }, {
      active: { type: "boolean" },
      level: { type: "enum", values: ["low", "high"] },
    }),
    { active: true, level: "high" }
  );
  assert.throws(
    () => parseQuery({ active: "yes", level: "other" }, { active: { type: "boolean" }, level: { type: "enum", values: ["low", "high"] } }),
    (error) => error.status === 400
  );
});

test("parseId rejects malformed ids and paginate reports bounded slices", () => {
  assert.equal(parseId("42"), 42);
  for (const value of ["0", "-1", "1.2", "abc", "9007199254740992"]) {
    assert.throws(() => parseId(value), (error) => error.status === 404);
  }

  const headers = new Map();
  const res = { set: (name, value) => { headers.set(name, value); } };
  assert.deepEqual(paginate([1, 2, 3, 4, 5], { page: 2, limit: 2 }, res), [3, 4]);
  assert.equal(headers.get("X-Total-Count"), "5");
});
