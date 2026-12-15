"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  createMemoryMongo,
  stopMemoryMongo,
  seedPersistedState,
  loadApp,
  minimalSeedState,
} = require("./helpers/mongo");

test("password reset rejects the old password and accepts the new password", async (t) => {
  const previousEnvironment = {
    MONGODB_URI: process.env.MONGODB_URI,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    BREVO_SENDER_EMAIL: process.env.BREVO_SENDER_EMAIL,
    DISABLE_PASSWORD_RECOVERY: process.env.DISABLE_PASSWORD_RECOVERY,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  };
  delete process.env.DISABLE_PASSWORD_RECOVERY;
  delete process.env.ADMIN_EMAIL;
  delete process.env.ADMIN_PASSWORD;
  process.env.PORT = "0";

  const { memoryServer } = await createMemoryMongo("password_reset");
  await seedPersistedState(minimalSeedState());
  const app = await loadApp();
  const server = app.listen(0);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await stopMemoryMongo(memoryServer);
    for (const [key, value] of Object.entries(previousEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  process.env.APP_BASE_URL = baseUrl;

  const login = async (password, email = "commuter@floodflow.local") => fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });

  const oldLogin = await login("commuter1234", "  COMMUTER@FLOODFLOW.LOCAL  ");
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
      new_password: "commuter#5678",
    }),
  });
  assert.equal(reset.status, 200);

  const oldPasswordLogin = await login("commuter1234");
  assert.equal(oldPasswordLogin.status, 401);

  const newPasswordLogin = await login("commuter#5678");
  assert.equal(newPasswordLogin.status, 200);

  const revokedSession = await fetch(`${baseUrl}/api/users/me`, {
    headers: { Authorization: `Bearer ${oldSession.token}` },
  });
  assert.equal(revokedSession.status, 401);

  process.env.BREVO_API_KEY = "test-key";
  process.env.BREVO_SENDER_EMAIL = "floodflow@gmail.com";
  const originalFetch = global.fetch;
  let emailedPassword = "";
  let verificationEmailCount = 0;
  let verificationLink = "";
  global.fetch = async (url, options = {}) => {
    if (String(url).includes("api.brevo.com")) {
      const email = JSON.parse(options.body);
      if (email.subject.includes("temporary password")) {
        emailedPassword = email.textContent.match(/Temporary password: (\S+)/)[1];
      } else if (email.subject.includes("Verify your FloodFlow email")) {
        verificationEmailCount += 1;
        verificationLink = email.textContent.match(/Open this link:\n([^\n]+)/)[1];
        const persistedState = await require("../src/database").loadPersistedState();
        const persistedUser = persistedState.users.find((user) => user.email === email.to[0].email);
        assert.ok(persistedUser);
        assert.equal(persistedUser.email_verified, false);
        assert.ok(persistedUser.email_verification_token);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(JSON.stringify({ messageId: "test" }), { status: 201, headers: { "Content-Type": "application/json" } });
    }
    return originalFetch(url, options);
  };
  t.after(() => { global.fetch = originalFetch; });

  const forgotReset = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "commuter@floodflow.local" }),
  });
  assert.equal(forgotReset.status, 200);
  const knownEmailReset = await forgotReset.json();
  assert.match(emailedPassword, /^(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/);
  assert.equal((await login("commuter#5678")).status, 401);
  assert.equal((await login(emailedPassword)).status, 200);

  const registerRequest = () => fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Test User", email: "test-user@example.test", password: "Testpass1!" }),
  });
  const concurrentRegistrations = await Promise.all([registerRequest(), registerRequest()]);
  assert.deepEqual(concurrentRegistrations.map((response) => response.status).sort(), [201, 409]);
  assert.equal(verificationEmailCount, 1);
  const unverifiedLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "test-user@example.test", password: "Testpass1!" }),
  });
  assert.equal(unverifiedLogin.status, 403);

  const resendVerification = () => fetch(`${baseUrl}/api/auth/resend-verification`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "test-user@example.test" }),
  });
  const resendResponses = await Promise.all([resendVerification(), resendVerification()]);
  assert.deepEqual(resendResponses.map((response) => response.status), [200, 200]);
  const knownResendResponse = await resendResponses[0].json();
  const unknownResendResponse = await fetch(`${baseUrl}/api/auth/resend-verification`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "unknown-verification@example.test" }),
  });
  assert.deepEqual(await unknownResendResponse.json(), knownResendResponse);
  assert.equal((await resendVerification()).status, 429);

  const unknownEmailReset = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "unknown@example.test" }),
  });
  assert.equal(unknownEmailReset.status, 200);
  assert.deepEqual(await unknownEmailReset.json(), knownEmailReset);

  const throttledEmail = "rate-limit@example.test";
  const resetUnknownEmail = () => fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: throttledEmail }),
  });
  await resetUnknownEmail();
  await resetUnknownEmail();
  await resetUnknownEmail();
  assert.equal((await resetUnknownEmail()).status, 429);

  const verifiedRegistration = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Verified User", email: "verified-user@example.test", password: "Testpass1!" }),
  });
  assert.equal(verifiedRegistration.status, 201);
  const verificationRequiredLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "verified-user@example.test", password: "Testpass1!" }),
  });
  assert.equal(verificationRequiredLogin.status, 403);

  const verificationPage = await fetch(verificationLink);
  assert.equal(verificationPage.status, 200);
  const verificationPageHtml = await verificationPage.text();
  assert.match(verificationPageHtml, /Confirm your email/);
  assert.match(verificationPageHtml, /method="post" action="\/verify-email"/);
  const stillUnverifiedLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "verified-user@example.test", password: "Testpass1!" }),
  });
  assert.equal(stillUnverifiedLogin.status, 403);
  const verificationToken = new URL(verificationLink).searchParams.get("token");
  const confirmedPage = await fetch(`${baseUrl}/verify-email`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: verificationToken }),
  });
  assert.equal(confirmedPage.status, 200);
  assert.match(await confirmedPage.text(), /Your email is verified/);
  const verifiedLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "verified-user@example.test", password: "Testpass1!" }),
  });
  assert.equal(verifiedLogin.status, 200);
});
