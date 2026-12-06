const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

test("password reset rejects the old password and accepts the new password", async (t) => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "floodflow-"));
  const databasePath = path.join(temporaryDirectory, "test.sqlite");
  process.env.FLOODFLOW_DB_PATH = databasePath;
  process.env.PORT = "0";

  const app = require("../server");
  const server = app.listen(0);
  t.after(() => {
    server.close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const login = async (password) => fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "commuter@floodflow.local", password }),
  });

  const oldLogin = await login("commuter1234");
  assert.equal(oldLogin.status, 200);
  const oldSession = await oldLogin.json();

  const reset = await fetch(`${baseUrl}/api/users/me/password`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${oldSession.token}`,
    },
    body: JSON.stringify({
      current_password: "commuter1234",
      new_password: "commuter5678",
    }),
  });
  assert.equal(reset.status, 200);

  const oldPasswordLogin = await login("commuter1234");
  assert.equal(oldPasswordLogin.status, 401);

  const newPasswordLogin = await login("commuter5678");
  assert.equal(newPasswordLogin.status, 200);

  const revokedSession = await fetch(`${baseUrl}/api/users/me`, {
    headers: { Authorization: `Bearer ${oldSession.token}` },
  });
  assert.equal(revokedSession.status, 401);

  const forgotReset = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "commuter@floodflow.local",
      new_password: "commuter9012",
    }),
  });
  assert.equal(forgotReset.status, 200);
  assert.equal((await login("commuter5678")).status, 401);
  assert.equal((await login("commuter9012")).status, 200);
});
