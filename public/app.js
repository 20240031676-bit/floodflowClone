// Application state and street-catalog cache
function cachedUser() {
  try { return JSON.parse(localStorage.getItem("ff_user") || "null"); }
  catch { localStorage.removeItem("ff_user"); return null; }
}
const state = { token: localStorage.getItem("ff_token"), user: cachedUser(), profilePhoto: null, unreadNotifications: 0, locationWatchId: null, locationRequestId: null, routeTarget: null, myLocation: null, page: "overview", streetFilter: null, register: false, forgotPassword: false, pendingVerificationEmail: localStorage.getItem("ff_pending_verification_email"), loginAttempts: 0, selectedStreetId: null, selectedReportId: null, mapStreetsCache: null, mapStreetsRequest: null, mapStreetsVersion: 0 };
const app = document.getElementById("app");
const modalRoot = document.getElementById("modal-root");

function invalidateMapStreets() {
  state.mapStreetsVersion += 1;
  state.mapStreetsCache = null;
  state.mapStreetsRequest = null;
}

// API requests and shared UI helpers
async function allStreets() {
  if (state.mapStreetsCache) return state.mapStreetsCache;
  if (state.mapStreetsRequest) return state.mapStreetsRequest;
  const version = state.mapStreetsVersion;
  const request = (async () => {
    const streets = [];
    for (let page = 1; ; page += 1) {
      const batch = await api(`/streets?page=${page}&limit=1000`);
      streets.push(...batch);
      if (batch.length < 1000) {
        if (version === state.mapStreetsVersion) state.mapStreetsCache = streets;
        return streets;
      }
    }
  })();
  state.mapStreetsRequest = request;
  try {
    return await request;
  } finally {
    if (state.mapStreetsRequest === request) state.mapStreetsRequest = null;
  }
}

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(`/api${path}`, { ...options, headers });
  if (response.ok
    && ["POST", "PUT", "PATCH", "DELETE"].includes((options.method || "GET").toUpperCase())
    && /^\/(streets|reports|coverage-areas)(?:\/|$)/.test(path)) {
    invalidateMapStreets();
  }
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const fallback = response.status === 413 ? "Each image must be smaller than 5 MB." : "Something went wrong";
    const error = new Error(data.message || fallback);
    error.status = response.status;
    throw error;
  }
  return data;
}

function icon(name) {
  const icons = { overview:"⌂", streets:"⌖", reports:"◉", advisories:"◷", assistance:"＋", coverage:"◇", notifications:"!", users:"♙", logout:"↗" };
  return icons[name] || "•";
}
function cacheUser(user) {
  const cached = Object.fromEntries(["id", "name", "email", "role", "profile_completed", "coverage_area_id"].map((key) => [key, user[key]]));
  localStorage.setItem("ff_user", JSON.stringify(cached));
}
function passwordVisibilityIcon(isVisible) {
  return isVisible
    ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="m3 3 18 18"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
}
function bindPasswordToggles(root = document) {
  root.querySelectorAll("[data-password-toggle]").forEach((button) => {
    button.onclick = () => {
      const input = document.getElementById(button.dataset.passwordToggle);
      if (!input) return;
      const visible = input.type === "password";
      input.type = visible ? "text" : "password";
      button.innerHTML = passwordVisibilityIcon(visible);
      button.setAttribute("aria-label", visible ? "Hide password" : "Show password");
      button.title = visible ? "Hide password" : "Show password";
      button.setAttribute("aria-pressed", String(visible));
    };
  });
}
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
function canonicalImageType(type) {
  const value = String(type || "").trim().toLowerCase();
  if (value === "image/jpg" || value === "image/pjpeg") return "image/jpeg";
  if (value === "image/x-png") return "image/png";
  return value;
}
async function decodeImageFile(file) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(file); } catch { /* Use an Image element when the browser cannot decode the file that way. */ }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Choose a valid PNG, JPEG, or WebP image."));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}
async function preparedPhotoFile(file) {
  const type = canonicalImageType(file.type);
  const allowed = type === "image/png" || type === "image/jpeg" || type === "image/webp";
  if (allowed && file.size > 0 && file.size <= PHOTO_MAX_BYTES) {
    return type === file.type ? file : new File([file], file.name || "photo.jpg", { type });
  }
  let source;
  try {
    source = await decodeImageFile(file);
  } catch {
    throw new Error(file.size > PHOTO_MAX_BYTES ? "Each image must be smaller than 5 MB." : "Choose a valid PNG, JPEG, or WebP image.");
  }
  const width = source.width || source.naturalWidth;
  const height = source.height || source.naturalHeight;
  if (!width || !height) throw new Error("Choose a valid PNG, JPEG, or WebP image.");
  const scale = Math.min(1, 1920 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
  if (typeof source.close === "function") source.close();
  const outputType = type === "image/png" && file.size <= PHOTO_MAX_BYTES ? "image/png" : "image/jpeg";
  let quality = 0.88;
  let blob = await canvasToBlob(canvas, outputType, outputType === "image/jpeg" ? quality : undefined);
  while (blob && blob.size > PHOTO_MAX_BYTES && outputType === "image/jpeg" && quality > 0.45) {
    quality -= 0.12;
    blob = await canvasToBlob(canvas, "image/jpeg", quality);
  }
  if (!blob) throw new Error("Choose a valid PNG, JPEG, or WebP image.");
  if (blob.size > PHOTO_MAX_BYTES) throw new Error("Each image must be smaller than 5 MB.");
  const extension = blob.type === "image/png" ? ".png" : blob.type === "image/webp" ? ".webp" : ".jpg";
  const base = String(file.name || "photo").replace(/\.[^.]+$/, "") || "photo";
  return new File([blob], `${base}${extension}`, { type: blob.type || "image/jpeg" });
}
async function imagePayload(file) {
  const prepared = await preparedPhotoFile(file);
  const bytes = new Uint8Array(await prepared.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return { filename: prepared.name, mime_type: canonicalImageType(prepared.type) || prepared.type, data: btoa(binary) };
}
async function uploadPhotoFiles(endpoint, files) {
  for (const file of files) await api(endpoint, { method:"POST", body:JSON.stringify(await imagePayload(file)) });
}
function selectedPhotoFiles(...inputIds) {
  return inputIds.flatMap((id) => Array.from(document.getElementById(id)?.files || []));
}
function stopLocationSharing(remote = false) {
  if (state.locationWatchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(state.locationWatchId);
  const requestId = state.locationRequestId;
  state.locationWatchId = null;
  state.locationRequestId = null;
  if (remote && requestId) return api(`/assistance-requests/${requestId}/location`, { method:"PATCH", body:JSON.stringify({ active:false }) });
  return Promise.resolve();
}
async function startLocationSharing(requestId) {
  if (!navigator.geolocation) throw new Error("This browser does not support location sharing.");
  await stopLocationSharing(true).catch(() => {});
  await api(`/assistance-requests/${requestId}/location`, { method:"PATCH", body:JSON.stringify({ active:true }) });
  state.locationRequestId = Number(requestId);
  let lastSentAt = 0;
  state.locationWatchId = navigator.geolocation.watchPosition(async (position) => {
    if (state.locationRequestId !== Number(requestId) || Date.now() - lastSentAt < 8000) return;
    lastSentAt = Date.now();
    try {
      await api(`/assistance-requests/${requestId}/location`, { method:"PATCH", body:JSON.stringify({ latitude:position.coords.latitude, longitude:position.coords.longitude }) });
    } catch (error) {
      if (error.message.includes("sharing has ended")) {
        stopLocationSharing(false);
        toast("Live location sharing ended because the request was closed.");
      } else toast(error.message);
    }
  }, (error) => {
    stopLocationSharing(false);
    api(`/assistance-requests/${requestId}/location`, { method:"PATCH", body:JSON.stringify({ active:false }) }).catch(() => {});
    toast(error.message || "Location permission was not granted.");
  }, { enableHighAccuracy:true, maximumAge:5000, timeout:15000 });
}
function photoGalleryMarkup(photos, entityType, entityId, canDelete) {
  return `<div class="photo-gallery">${photos.length ? photos.map((photo) => `<figure><img src="${escapeHtml(photo.data_url)}" alt="${escapeHtml(photo.filename)}"><figcaption>${escapeHtml(photo.filename)}${canDelete ? ` <button type="button" class="report-map-link" data-photo-delete="${photo.id}" data-photo-type="${entityType}" data-photo-parent="${entityId}" aria-label="Delete ${escapeHtml(photo.filename)}">Delete</button>` : ""}</figcaption></figure>`).join("") : '<p class="muted">No pictures uploaded.</p>'}</div>`;
}
function bindPhotoDeletes() {
  document.querySelectorAll("[data-photo-delete]").forEach((button) => button.onclick = async () => {
    const type = button.dataset.photoType === "report" ? "reports" : "assistance-requests";
    try {
      await api(`/${type}/${button.dataset.photoParent}/photos/${button.dataset.photoDelete}`, { method:"DELETE" });
      button.closest("figure").remove();
      if (!document.querySelector(".photo-gallery figure")) document.querySelector(".photo-gallery").innerHTML = '<p class="muted">No pictures uploaded.</p>';
    } catch (error) { toast(error.message); }
  });
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
}
function toast(message) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2600);
}
function levelBadge(level) { return `<span class="badge level-${escapeHtml(level)}">${escapeHtml(level.replaceAll("_", " "))}</span>`; }
function capitalizePersonName(name) {
  return String(name).replace(/(^|\s)(\p{L})/gu, (_, boundary, letter) => boundary + letter.toLocaleUpperCase("en"));
}
function advisoryTypeLabel(type) {
  return String(type || "").split("_").map((word) => word ? word.charAt(0).toLocaleUpperCase("en") + word.slice(1) : word).join(" ");
}
function timeLabel(value) { return value ? new Date(value).toLocaleString([], { month:"short", day:"numeric", hour:"2-digit", minute:"2-digit" }) : "No recent update"; }

// Street labels and reusable street-picker behavior
function streetAddressLabel(street) {
  return street.address?.formatted || [street.name, street.address?.barangay, street.address?.city || "Cagayan de Oro", street.address?.country || "Philippines"].filter(Boolean).join(", ");
}
function streetOptionLabel(street) {
  return `${street.name} — ${streetAddressLabel(street)}`;
}
function streetPickerMarkup(prefix, initialStreet = null) {
  const label = initialStreet ? escapeHtml(initialStreet.name) : "";
  const id = initialStreet ? initialStreet.id : "";
  const address = initialStreet ? `<strong>${escapeHtml(initialStreet.name)}</strong><br>${escapeHtml(streetAddressLabel(initialStreet))}<br>${escapeHtml((initialStreet.highway_types || []).join(", ") || "Road type not mapped")} · ${initialStreet.segment_count || 1} segment(s)` : "Search for a street to see its available address and road details.";
  return `<div class="street-picker"><input id="${prefix}-street-search" value="${label}" placeholder="Type a street name or OSM way ID" autocomplete="off" required><input type="hidden" name="street_id" id="${prefix}-street-id" value="${id}"><div class="street-search-results" id="${prefix}-street-results"></div></div><div class="address-preview" id="${prefix}-street-preview">${address}</div>`;
}
function attachStreetPicker(prefix) {
  const input = document.getElementById(`${prefix}-street-search`);
  const idField = document.getElementById(`${prefix}-street-id`);
  const results = document.getElementById(`${prefix}-street-results`);
  const preview = document.getElementById(`${prefix}-street-preview`);
  let requestNumber = 0;
  let timer;
  input.oninput = () => {
    idField.value = "";
    preview.textContent = "Choose a search result to select its address.";
    clearTimeout(timer);
    const query = input.value.trim();
    const requestId = ++requestNumber;
    if (query.length < 2) {
      results.innerHTML = "";
      return;
    }
    timer = setTimeout(async () => {
      try {
        const matches = await api(`/streets?q=${encodeURIComponent(query)}&limit=10`);
        if (requestId !== requestNumber) return;
        results.innerHTML = matches.map((street) => `<button type="button" class="street-search-result" data-result-street="${street.id}"><strong>${escapeHtml(street.name)}</strong><span>${escapeHtml(streetAddressLabel(street))}</span></button>`).join("") || '<p class="muted">No matching streets.</p>';
        results.querySelectorAll("[data-result-street]").forEach((button) => button.onclick = () => {
          const street = matches.find((item) => item.id === Number(button.dataset.resultStreet));
          idField.value = String(street.id);
          input.value = street.name;
          preview.innerHTML = `<strong>${escapeHtml(street.name)}</strong><br>${escapeHtml(streetAddressLabel(street))}<br>${escapeHtml((street.highway_types || []).join(", ") || "Road type not mapped")} · ${street.segment_count || 1} segment(s)`;
          results.innerHTML = "";
        });
      } catch (error) {
        toast(error.message);
      }
    }, 180);
  };
}

// Navigation into the map view
function goToMap(streetId, reportId = null, routeTarget = null) {
  state.selectedStreetId = streetId;
  state.selectedReportId = reportId;
  state.routeTarget = routeTarget;
  state.page = "map";
  appView();
}

// Authentication, registration, and password recovery
function verificationPendingView() {
  app.innerHTML = `
    <main class="auth-page">
      <section class="auth-hero">
        <div class="brand"><span class="brand-mark"><img class="brand-logo" src="/brand-mark.svg" alt=""></span><span>FloodFlow CDO</span></div>
        <div><h1>Know before you go.</h1><p>Community flood reports, street conditions and assistance requests for Cagayan de Oro.</p></div>
      </section>
      <section class="auth-panel">
        <div class="auth-card glass">
          <h2>Check your email</h2>
          <p>A verification link was sent to ${escapeHtml(state.pendingVerificationEmail)}. Open it before signing in. Password resets use this same email address.</p>
          <button class="btn primary" type="button" id="resend-verification">Resend verification email</button>
          <p class="auth-switch">Already verified? <button id="auth-switch">Sign in</button></p>
        </div>
      </section>
    </main>`;
  document.getElementById("auth-switch").onclick = () => { state.pendingVerificationEmail = null; localStorage.removeItem("ff_pending_verification_email"); state.register = false; state.forgotPassword = false; authView(); };
  document.getElementById("resend-verification").onclick = async () => {
    try {
      const result = await api("/auth/resend-verification", { method:"POST", body:JSON.stringify({ email: state.pendingVerificationEmail }) });
      toast(result.message);
    } catch (error) { toast(error.message); }
  };
}
function authView() {
  if (state.pendingVerificationEmail) return verificationPendingView();
  app.innerHTML = `
    <main class="auth-page">
      <section class="auth-hero">
        <div class="brand"><span class="brand-mark"><img class="brand-logo" src="/brand-mark.svg" alt=""></span><span>FloodFlow CDO</span></div>
        <div><h1>Know before you go.</h1><p>Community flood reports, street conditions and assistance requests for Cagayan de Oro.</p></div>
      </section>
      <section class="auth-panel">
        <div class="auth-card glass">
          <h2>${state.register ? "Create account" : state.forgotPassword ? "Reset password" : "Welcome back"}</h2>
          <p>${state.register ? "Join the community reporting network." : state.forgotPassword ? "Enter your account email. A temporary password will be sent to that inbox." : "Sign in to view local flood conditions."}</p>
          <form id="auth-form">
            ${state.register ? '<label>Name<input id="register-name" name="name" minlength="2" autocomplete="name" required></label>' : ""}
            <label>Email<span class="auth-field-row"><input name="email" type="email" autocomplete="email" required><span class="auth-error-mark" data-auth-error="email" role="img" aria-label="Invalid email" title="Invalid email" hidden>!</span></span></label>
            ${state.forgotPassword
              ? ""
              : state.register
                ? '<label>Password (8+ characters, a number, and a special character)<span class="auth-field-row"><span class="password-field"><input id="auth-password" name="password" type="password" autocomplete="new-password" minlength="8" required pattern="(?=.*\\d)(?=.*[^A-Za-z0-9]).{8,}" title="Use at least 8 characters, including a number and a special character."><button type="button" class="password-toggle" data-password-toggle="auth-password" aria-label="Show password" title="Show password" aria-pressed="false">' + passwordVisibilityIcon(false) + '</button></span><span class="auth-error-mark" data-auth-error="password" role="img" aria-label="Invalid password" title="Invalid password" hidden>!</span></span></label><label>Confirm password<span class="password-field"><input id="register-confirm-password" name="confirm_password" type="password" autocomplete="new-password" minlength="8" required><button type="button" class="password-toggle" data-password-toggle="register-confirm-password" aria-label="Show password" title="Show password" aria-pressed="false">' + passwordVisibilityIcon(false) + '</button></span></label>'
                : '<label>Password<span class="auth-field-row"><span class="password-field"><input id="auth-password" name="password" type="password" autocomplete="current-password" minlength="8" required><button type="button" class="password-toggle" data-password-toggle="auth-password" aria-label="Show password" title="Show password" aria-pressed="false">' + passwordVisibilityIcon(false) + '</button></span><span class="auth-error-mark" data-auth-error="password" role="img" aria-label="Invalid password" title="Invalid password" hidden>!</span></span></label>'}
            ${state.register ? '<label>Coverage area<select name="coverage_area_id" id="register-coverage-area"><option value="">Loading areas…</option></select></label>' : ""}
            <button class="btn primary" type="submit">${state.register ? "Create account" : state.forgotPassword ? "Send temporary password" : "Sign in"}</button>
          </form>
          <p class="auth-switch">${state.register || state.forgotPassword ? `Already have an account? <button id="auth-switch">Sign in</button>` : `Forgot your password? <button type="button" id="forgot-password">Reset password</button><br>New to FloodFlow? <button id="auth-switch">Create account</button>`}</p>
        </div>
      </section>
    </main>`;
  document.getElementById("auth-switch").onclick = () => { state.register = state.forgotPassword ? false : !state.register; state.forgotPassword = false; authView(); };
  const forgotPasswordButton = document.getElementById("forgot-password");
  if (forgotPasswordButton) {
    api("/auth/config").then((config) => {
      if (!config.password_recovery_enabled) forgotPasswordButton.remove();
    }).catch((error) => toast(error.message));
  }
  if (forgotPasswordButton) forgotPasswordButton.onclick = () => { state.forgotPassword = true; authView(); };
  const registrationAreaSelect = document.getElementById("register-coverage-area");
  if (registrationAreaSelect) {
    api("/coverage-areas/options").then((areas) => {
      if (!registrationAreaSelect.isConnected) return;
      registrationAreaSelect.innerHTML = `<option value="">No coverage area selected</option>${areas.map((area) => `<option value="${area.id}">${escapeHtml(area.name)} — ${escapeHtml([area.barangay, area.city].filter(Boolean).join(", "))}</option>`).join("")}`;
    }).catch((error) => toast(error.message));
  }
    function showFieldError(field, message) {
      const input = document.querySelector(`#auth-form [name="${field}"]`);
      const marker = document.querySelector(`[data-auth-error="${field}"]`);
      if (!input || !marker) return;
      input.setAttribute("aria-invalid", "true");
      marker.hidden = false;
      marker.title = message;
      marker.setAttribute("aria-label", message);
    }
    function clearFieldError(field) {
      const input = document.querySelector(`#auth-form [name="${field}"]`);
      const marker = document.querySelector(`[data-auth-error="${field}"]`);
      if (input) input.removeAttribute("aria-invalid");
      if (marker) marker.hidden = true;
    }
    ["email", "password"].forEach((field) => {
      const input = document.querySelector(`#auth-form [name="${field}"]`);
      if (!input) return;
      input.addEventListener("input", () => clearFieldError(field));
      input.addEventListener("invalid", () => showFieldError(field, field === "email" ? "Enter a valid email address." : "Enter a valid password."));
    });
  const registerName = document.getElementById("register-name");
  if (registerName) {
    registerName.addEventListener("input", () => {
      const start = registerName.selectionStart;
      const end = registerName.selectionEnd;
      const next = capitalizePersonName(registerName.value);
      if (next !== registerName.value) {
        registerName.value = next;
        registerName.setSelectionRange(start, end);
      }
    });
  }
  bindPasswordToggles(app);
  async function signIn(email, password) {
    try {
      const result = await api("/auth/login", { method:"POST", body:JSON.stringify({ email, password }) });
      state.loginAttempts = 0;
      invalidateMapStreets();
      state.token = result.token;
      state.user = result.user;
      state.pendingVerificationEmail = null;
      localStorage.removeItem("ff_pending_verification_email");
      localStorage.setItem("ff_token", state.token);
      cacheUser(state.user);
      appView();
    } catch (error) {
      if (error.status === 401) {
        state.loginAttempts += 1;
        const message = "Email or password is incorrect.";
        showFieldError("email", message);
        showFieldError("password", message);
      }
      throw error;
    }
  }
  document.getElementById("auth-form").onsubmit = async (event) => {
    event.preventEvent?.();
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = Object.fromEntries(form.entries());
    if (body.coverage_area_id) body.coverage_area_id = Number(body.coverage_area_id);
    else delete body.coverage_area_id;
    try {
      if (state.forgotPassword) {
        const result = await api("/auth/forgot-password", { method:"POST", body:JSON.stringify({ email:body.email }) });
        state.loginAttempts = 0;
        state.forgotPassword = false;
        toast(result.message);
        authView();
      } else if (state.register) {
        body.name = capitalizePersonName(body.name || "");
        if (body.password !== body.confirm_password) {
          showFieldError("password", "Passwords do not match.");
          throw new Error("Passwords do not match.");
        }
        delete body.confirm_password;
        const result = await api("/auth/register", { method:"POST", body:JSON.stringify(body) });
        if (result.verification_required) {
          state.pendingVerificationEmail = result.email;
          localStorage.setItem("ff_pending_verification_email", result.email);
          state.register = false;
          authView();
          toast(result.message);
          return;
        }
        invalidateMapStreets();
        state.token = result.token;
        state.user = result.user;
        localStorage.setItem("ff_token", state.token);
        cacheUser(state.user);
        appView();
      } else {
        await signIn(body.email, body.password);
      }
    } catch (error) {
      if (!state.register && !state.forgotPassword && error.status === 403 && body.email) {
        state.pendingVerificationEmail = body.email.trim();
        localStorage.setItem("ff_pending_verification_email", state.pendingVerificationEmail);
        authView();
        toast(error.message);
        return;
      }
      if (state.register && error.status === 409) showFieldError("email", "An account with this email already exists.");
      toast(error.message);
    }
  };
}

// Shared authenticated layout and sign-out behavior
function shell(content) {
  const admin = state.user.role === "admin";
  const nav = [
    ["overview","Overview"], ["map","Map"], ["streets","Streets"], ["reports","Reports"], ["advisories","Advisories"],
    ["assistance","Assistance"], ["coverage","Coverage Areas"], ["notifications","Notifications"], ["profile","Profile"], ...(admin ? [["users","Users"]] : [])
  ];
  app.innerHTML = `<div class="app-shell">
    <aside class="sidebar">
      <div class="brand"><button type="button" class="brand-home" data-page="overview" aria-label="FloodFlow overview" title="Go to overview"><span class="brand-mark"><img class="brand-logo" src="/brand-mark.svg" alt=""></span></button><span>FloodFlow</span></div>
      <button class="icon-btn mobile-menu" id="menu-button" type="button" aria-label="Open navigation menu" aria-expanded="false">☰</button>
      <nav class="nav" id="nav">${nav.map(([id,label]) => `<button data-page="${id}" class="${state.page === id ? "active":""}"><span>${icon(id)}</span>${label}${id === "notifications" && state.unreadNotifications ? `<span class="nav-unread">${state.unreadNotifications > 99 ? "99+" : state.unreadNotifications}</span>` : ""}</button>`).join("")}<button class="nav-logout" id="menu-logout" type="button">↗ Sign out</button></nav>
      <div class="side-footer">
        <div class="profile">${state.profilePhoto ? `<img class="avatar" src="${escapeHtml(state.profilePhoto.data_url)}" alt="${escapeHtml(state.user.name)} profile picture">` : `<div class="avatar">${escapeHtml(state.user.name[0].toUpperCase())}</div>`}<div><strong>${escapeHtml(state.user.name)}</strong><small>${escapeHtml(state.user.role)}</small></div></div>
        <button class="btn primary signout-button" id="logout">↗ Sign out</button>
      </div>
    </aside>
    <main class="main">
      <header class="topbar"><h1>${nav.find((x) => x[0] === state.page)?.[1] || "FloodFlow"}</h1><div class="top-actions"><a class="btn" href="/api-docs/" target="_blank">API docs</a></div></header>
      ${content}
    </main>
  </div>`;
  document.querySelectorAll("[data-page]").forEach((button) => button.onclick = () => { state.page = button.dataset.page; appView(); });
  const signOut = async () => {
    await stopLocationSharing(true).catch(() => {});
    if (state.locationRefreshTimer) clearInterval(state.locationRefreshTimer);
    state.locationRefreshTimer = null;
    localStorage.removeItem("ff_token");
    localStorage.removeItem("ff_user");
    invalidateMapStreets();
    state.token = null;
    state.user = null;
    state.profilePhoto = null;
    authView();
  };
  document.getElementById("logout").onclick = signOut;
  document.getElementById("menu-logout").onclick = signOut;
  document.getElementById("menu-button").onclick = (event) => {
    const expanded = document.getElementById("nav").classList.toggle("open");
    event.currentTarget.setAttribute("aria-expanded", String(expanded));
    event.currentTarget.setAttribute("aria-label", expanded ? "Close navigation menu" : "Open navigation menu");
  };
}

// Load the active page and handle expired sessions
async function appView() {
  if (!state.token) return authView();
  try {
    const [user, profilePhoto, notifications] = await Promise.all([api("/users/me"), api("/users/me/profile-photo"), api("/notifications")]);
    state.user = user;
    state.profilePhoto = profilePhoto;
    state.unreadNotifications = notifications.filter((notification) => !notification.read_at).length;
    cacheUser(state.user);
    if (!state.user.profile_completed && state.page !== "profile") state.page = "profile";
    if (state.page === "overview") await overviewPage();
    else if (state.page === "map") await mapPage();
    else if (state.page === "streets") await streetsPage();
    else if (state.page === "reports") await reportsPage();
    else if (state.page === "advisories") await advisoriesPage();
    else if (state.page === "assistance") await assistancePage();
    else if (state.page === "coverage") await coveragePage();
    else if (state.page === "notifications") await notificationsPage();
    else if (state.page === "profile") await profilePage();
    else if (state.page === "users") await usersPage();
  } catch (error) {
    if (error.message.includes("Authentication")) { stopLocationSharing(false); if (state.locationRefreshTimer) clearInterval(state.locationRefreshTimer); state.locationRefreshTimer = null; localStorage.removeItem("ff_token"); localStorage.removeItem("ff_user"); state.token = null; return authView(); }
    toast(error.message);
    app.innerHTML = `<main class="auth-page"><section class="auth-panel"><div class="auth-card glass"><h2>FloodFlow could not load</h2><p>${escapeHtml(error.message)}</p><div class="demo-logins"><button class="btn primary" id="retry-app">Retry</button><button class="btn" id="reset-session">Sign out</button></div></div></section></main>`;
    document.getElementById("retry-app").onclick = appView;
    document.getElementById("reset-session").onclick = () => { localStorage.removeItem("ff_token"); localStorage.removeItem("ff_user"); state.token = null; state.user = null; authView(); };
  }
}

// Notification and profile pages
async function notificationsPage() {
  const notifications = await api("/notifications");
  const content = `<div class="toolbar"><button class="btn" id="mark-all-notifications">Mark all as read</button></div><section class="notification-list">${notifications.length ? notifications.map((notification) => `<article class="notification-item ${notification.read_at ? "read" : "unread"}"><div class="notification-copy"><div class="notification-heading"><strong>${escapeHtml(notification.title)}</strong><span class="street-meta">${timeLabel(notification.created_at)}</span></div><p>${escapeHtml(notification.description)}</p></div><div class="notification-actions">${notification.page ? `<button type="button" class="btn small" data-open-notification="${notification.id}">Open</button>` : ""}${notification.read_at ? "" : `<button type="button" class="btn small" data-mark-notification="${notification.id}">Mark read</button>`}</div></article>`).join("") : '<div class="glass card panel"><p class="muted">No notifications yet.</p></div>'}</section>`;
  shell(content);
  document.getElementById("mark-all-notifications").onclick = async () => {
    try { await api("/notifications/read-all", { method:"PATCH", body:"{}" }); appView(); }
    catch (error) { toast(error.message); }
  };
  document.querySelectorAll("[data-mark-notification]").forEach((button) => button.onclick = async () => {
    try { await api(`/notifications/${button.dataset.markNotification}/read`, { method:"PATCH", body:"{}" }); appView(); }
    catch (error) { toast(error.message); }
  });
  document.querySelectorAll("[data-open-notification]").forEach((button) => button.onclick = async () => {
    const notification = notifications.find((item) => item.id === Number(button.dataset.openNotification));
    try {
      if (notification && !notification.read_at) await api(`/notifications/${notification.id}/read`, { method:"PATCH", body:"{}" });
      if (notification?.page) { state.page = notification.page; state.selectedReportId = notification.page === "reports" ? notification.entity_id : null; state.selectedStreetId = null; appView(); }
    } catch (error) { toast(error.message); }
  });
}

async function profilePage() {
  const user = state.user;
  const [areas, photo] = await Promise.all([api("/coverage-areas"), Promise.resolve(state.profilePhoto)]);
  const currentArea = areas.find((area) => area.id === Number(user.coverage_area_id));
  const selectableAreas = areas.filter((area) => area.is_active || area.id === Number(user.coverage_area_id));
  const profileBarangay = user.barangay || currentArea?.barangay || "";
  const profileCity = user.city || currentArea?.city || "";
  const sexOptions = ["male", "female", "prefer not to say", "other"];
  const selectedSex = sexOptions.includes(user.sex) ? user.sex : user.sex ? "other" : "";
  const otherSexValue = user.sex_other || (user.sex && !sexOptions.includes(user.sex) ? user.sex : "");
  const content = `<section class="profile-editor glass card">
    <div class="profile-editor-head"><div>${photo ? `<img class="profile-photo-preview" src="${escapeHtml(photo.data_url)}" alt="Profile picture">` : `<div class="profile-photo-placeholder">${escapeHtml(user.name[0].toUpperCase())}</div>`}<label class="photo-input">Upload picture<input id="profile-photo" type="file" accept="image/png,image/jpeg,image/webp"></label><label class="photo-input">Take a picture<input id="profile-camera" type="file" accept="image/png,image/jpeg,image/webp" capture="environment"></label>${photo ? '<button class="report-map-link" id="remove-profile-photo" type="button">Remove photo</button>' : ""}</div><div><h2>${user.profile_completed ? "Your profile" : "Complete your profile"}</h2><p class="muted">Account role: ${escapeHtml(user.role)}. Only you and administrators can access your address and medication details.</p></div></div>
    <form id="profile-form" class="form-grid">
      <label>Name<input name="name" minlength="2" maxlength="120" required value="${escapeHtml(user.name)}"></label>
      <label>Age<input name="age" type="number" min="1" max="120" value="${escapeHtml(user.age ?? "")}"></label>
      <label>Sex<select name="sex" required><option value="" disabled ${selectedSex ? "" : "selected"}>Select</option>${sexOptions.map((option) => `<option value="${option}" ${selectedSex === option ? "selected" : ""}>${option === "other" ? "Other" : option === "prefer not to say" ? "Prefer not to say" : option[0].toUpperCase() + option.slice(1)}</option>`).join("")}</select></label>
      <label class="full ${selectedSex === "other" ? "" : "hidden"}" id="sex-other-field">Write in your selection<input name="sex_other" maxlength="80" value="${escapeHtml(otherSexValue)}" ${selectedSex === "other" ? "required" : ""}></label>
      <label>Barangay<input name="barangay" maxlength="100" value="${escapeHtml(profileBarangay)}"></label>
      <label>City<input name="city" maxlength="100" value="${escapeHtml(profileCity)}"></label>
      <label class="full">Coverage area<select name="coverage_area_id"><option value="">Not listed / outside coverage areas</option>${selectableAreas.map((area) => `<option value="${area.id}" ${Number(user.coverage_area_id) === area.id ? "selected" : ""}>${escapeHtml(area.name)} — ${escapeHtml([area.barangay, area.city].filter(Boolean).join(", "))}${area.is_active ? "" : " (inactive)"}</option>`).join("")}</select></label>
      <label class="full">Address<textarea name="address" maxlength="1000">${escapeHtml(user.address || "")}</textarea></label>
      <label class="full">Prescribed medications<textarea name="prescribed_medications" maxlength="1000">${escapeHtml(user.prescribed_medications || "")}</textarea></label>
      <label class="full">About you<textarea name="profile_description" maxlength="1000">${escapeHtml(user.profile_description || "")}</textarea></label>
      <div class="full"><button class="btn primary" type="submit">Save profile</button></div>
    </form>
  </section>
  <section class="glass card password-reset-card">
    <button type="button" class="btn small" id="show-password-reset">Reset password</button>
    <div id="password-reset-panel" hidden>
    <h2>Reset password</h2>
    <p class="muted">Changing your password signs you out of this session and invalidates your existing login tokens.</p>
    <form id="password-reset-form" class="form-grid">
      <label class="full">Current password<span class="password-field"><input id="profile-current-password" name="current_password" type="password" autocomplete="current-password" minlength="8" required><button type="button" class="password-toggle" data-password-toggle="profile-current-password" aria-label="Show password" title="Show password" aria-pressed="false">${passwordVisibilityIcon(false)}</button></span></label>
      <label>New password<span class="password-field"><input id="profile-new-password" name="new_password" type="password" autocomplete="new-password" minlength="8" maxlength="72" required><button type="button" class="password-toggle" data-password-toggle="profile-new-password" aria-label="Show password" title="Show password" aria-pressed="false">${passwordVisibilityIcon(false)}</button></span></label>
      <label>Confirm new password<span class="password-field"><input id="profile-confirm-password" name="confirm_password" type="password" autocomplete="new-password" minlength="8" maxlength="72" required><button type="button" class="password-toggle" data-password-toggle="profile-confirm-password" aria-label="Show password" title="Show password" aria-pressed="false">${passwordVisibilityIcon(false)}</button></span></label>
      <div class="full"><button class="btn danger" type="submit">Reset password</button></div>
    </form>
    </div>
  </section>`;
  shell(content);
  bindPasswordToggles(app);
  const uploadProfilePhoto = async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      await api("/users/me/profile-photo", { method:"POST", body:JSON.stringify(await imagePayload(file)) });
      appView();
    } catch (error) { toast(error.message); }
  };
  document.getElementById("profile-photo").onchange = uploadProfilePhoto;
  document.getElementById("profile-camera").onchange = uploadProfilePhoto;
  document.querySelector('#profile-form select[name="sex"]').onchange = (event) => {
    const otherField = document.getElementById("sex-other-field");
    const input = otherField.querySelector("input");
    const isOther = event.target.value === "other";
    otherField.classList.toggle("hidden", !isOther);
    input.required = isOther;
    if (!isOther) input.value = "";
  };
  document.querySelector('#profile-form select[name="coverage_area_id"]').onchange = (event) => {
    const area = areas.find((item) => item.id === Number(event.target.value));
    if (!area) return;
    document.querySelector('#profile-form input[name="barangay"]').value = area.barangay || "";
    document.querySelector('#profile-form input[name="city"]').value = area.city || "";
  };
  const removePhoto = document.getElementById("remove-profile-photo");
  if (removePhoto) removePhoto.onclick = async () => {
    try { await api("/users/me/profile-photo", { method:"DELETE" }); appView(); }
    catch (error) { toast(error.message); }
  };
  document.getElementById("profile-form").onsubmit = async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    data.age = data.age ? Number(data.age) : null;
    data.coverage_area_id = data.coverage_area_id ? Number(data.coverage_area_id) : null;
    data.profile_completed = true;
    try {
      data.sex_other = data.sex === "other" ? data.sex_other.trim() : null;
      state.user = await api("/users/me", { method:"PUT", body:JSON.stringify(data) });
      cacheUser(state.user);
      state.page = "overview";
      appView();
    } catch (error) { toast(error.message); }
  };
  document.getElementById("password-reset-form").onsubmit = async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget).entries());
    if (data.new_password !== data.confirm_password) {
      toast("The new passwords do not match.");
      return;
    }
    try {
      await api("/users/me/password", {
        method:"PATCH",
        body:JSON.stringify({ current_password:data.current_password, new_password:data.new_password })
      });
      localStorage.removeItem("ff_token");
      localStorage.removeItem("ff_user");
      state.token = null;
      state.user = null;
      toast("Password reset. Sign in with your new password.");
      authView();
    } catch (error) { toast(error.message); }
  };
  document.getElementById("show-password-reset").onclick = (event) => {
    const panel = document.getElementById("password-reset-panel");
    const isHidden = panel.hidden;
    panel.hidden = !isHidden;
    event.currentTarget.textContent = isHidden ? "Hide password reset" : "Reset password";
  };
}

// Overview, street, and report pages
async function overviewPage() {
  const [streets, streetSummary, reports, advisories, requests] = await Promise.all([
    api("/streets?limit=100"), api("/streets/summary"), api("/reports"), api("/advisories"), api("/assistance-requests")
  ]);
  const severe = streets.filter((s) => ["high","severe"].includes(s.flood_status.level)).length;
  const content = `
    <section class="stats">
      ${stat("Named city streets", streetSummary.named_street_count, "streets", "streets")}
      ${stat("Road segments", streetSummary.road_segment_count.toLocaleString(), "map", "map")}
      ${stat("Active reports", reports.length, "reports", "reports")}
      ${stat("High-risk streets", severe, "streets", "streets", "high_risk")}
      ${stat("Assistance requests", requests.filter((x) => !["resolved","cancelled"].includes(x.status)).length, "assistance", "assistance")}
    </section>
    <section class="grid-2">
      <div class="panel glass card"><div class="panel-head"><h2>Street conditions</h2><button class="btn small" data-go="streets">View all</button></div><div class="street-list">${streets.filter((s) => s.flood_status.active_report_count).slice(0,5).map((s) => `<div class="street-row"><div><div class="street-name">${escapeHtml(s.name)}</div><div class="street-meta">${escapeHtml(streetAddressLabel(s))} · ${s.flood_status.active_report_count} active report(s)</div></div>${levelBadge(s.flood_status.level)}<button class="btn small" data-bypass="${s.id}">Bypass</button></div>`).join("") || '<p class="muted">No active reports for city streets.</p>'}</div></div>
      <div class="panel glass card"><div class="panel-head"><h2>Active advisories</h2><button class="btn small" data-go="advisories">Manage</button></div>${advisories.filter((a) => a.is_active).slice(0,4).map((a) => `<div class="advisory"><strong>${escapeHtml(a.title)}</strong><p>${escapeHtml(a.message)}</p></div>`).join("") || '<p class="muted">No active advisories.</p>'}</div>
    </section>`;
  shell(content);
  document.querySelectorAll("[data-go]").forEach((b) => b.onclick = () => { state.page = b.dataset.go; appView(); });
  document.querySelectorAll("[data-stat-page]").forEach((button) => button.onclick = () => {
    state.page = button.dataset.statPage;
    state.streetFilter = button.dataset.floodFilter || null;
    state.selectedStreetId = null;
    state.selectedReportId = null;
    appView();
  });
  document.querySelectorAll("[data-bypass]").forEach((b) => b.onclick = () => bypassModal(Number(b.dataset.bypass)));
}
function stat(label, value, iconName, page, floodFilter = "") { return `<button type="button" class="stat glass card" data-stat-page="${page}" ${floodFilter ? `data-flood-filter="${floodFilter}"` : ""} aria-label="Open ${escapeHtml(label)}"><span class="stat-label">${escapeHtml(label)}</span><span class="stat-row"><span class="stat-value">${escapeHtml(value)}</span><span class="stat-icon" aria-hidden="true">${icon(iconName)}</span></span></button>`; }

async function streetsPage() {
  const admin = state.user.role === "admin";
  const initialLevel = state.streetFilter || "";
  state.streetFilter = null;
  const content = `<div class="toolbar"><input id="street-search" placeholder="Search all Cagayan de Oro streets"><select id="street-filter"><option value="" ${initialLevel ? "" : "selected"}>All conditions</option><option value="no_recent_reports" ${initialLevel === "no_recent_reports" ? "selected" : ""}>no_recent_reports</option><option value="clear" ${initialLevel === "clear" ? "selected" : ""}>clear</option><option value="low" ${initialLevel === "low" ? "selected" : ""}>low</option><option value="moderate" ${initialLevel === "moderate" ? "selected" : ""}>moderate</option><option value="high" ${initialLevel === "high" ? "selected" : ""}>high</option><option value="severe" ${initialLevel === "severe" ? "selected" : ""}>severe</option><option value="high_risk" ${initialLevel === "high_risk" ? "selected" : ""}>High risk (high or severe)</option></select>${admin ? '<button class="btn primary" id="add-street">+ Add street</button>' : ""}</div><div class="glass card panel"><div class="table-wrap"><table class="table"><thead><tr><th>Street and address</th><th>Barangay</th><th>Condition</th><th>Reports</th><th>Updated</th><th></th></tr></thead><tbody id="street-body"></tbody></table></div><div class="street-pagination"><span id="street-page-label" class="muted"></span><div><button class="btn small" id="street-prev">Previous</button> <button class="btn small" id="street-next">Next</button></div></div></div>`;
  shell(content);
  let page = 1;
  async function rerender() {
    const query = document.getElementById("street-search").value;
    const level = document.getElementById("street-filter").value;
    const params = new URLSearchParams({ page, limit: 100 });
    if (query) params.set("q", query);
    if (level) params.set("flood_level", level);
    const list = await api(`/streets?${params}`);
    document.getElementById("street-body").innerHTML = streetRows(list);
    document.getElementById("street-page-label").textContent = `Page ${page} · ${list.length} result(s)`;
    document.getElementById("street-prev").disabled = page === 1;
    document.getElementById("street-next").disabled = list.length < 100;
    bindStreetActions();
  }
  document.getElementById("street-search").oninput = () => { page = 1; rerender(); };
  document.getElementById("street-filter").onchange = () => { page = 1; rerender(); };
  document.getElementById("street-prev").onclick = () => { if (page > 1) { page -= 1; rerender(); } };
  document.getElementById("street-next").onclick = () => { page += 1; rerender(); };
  if (admin) document.getElementById("add-street").onclick = () => streetModal();
  function streetRows(list) { return list.map((s) => `<tr><td><button class="report-map-link" data-map-street="${s.id}">${escapeHtml(s.name)}</button><div class="street-meta">${escapeHtml(streetAddressLabel(s))} · ${s.segment_count || 1} segment(s)</div></td><td>${escapeHtml(s.address?.barangay || "Not mapped")}</td><td>${levelBadge(s.flood_status.level)}</td><td>${s.flood_status.active_report_count}</td><td>${timeLabel(s.flood_status.last_updated)}</td><td><button class="btn small" data-bypass="${s.id}">Bypass</button>${admin ? `<button class="btn small" data-edit-street="${s.id}">Edit</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="6" class="muted">No streets found.</td></tr>'; }
  function bindStreetActions() {
    document.querySelectorAll("[data-bypass]").forEach((b) => b.onclick = () => bypassModal(Number(b.dataset.bypass)));
    document.querySelectorAll("[data-edit-street]").forEach((b) => b.onclick = () => streetModal(Number(b.dataset.editStreet)));
    document.querySelectorAll("[data-map-street]").forEach((b) => b.onclick = () => goToMap(Number(b.dataset.mapStreet)));
  }
  await rerender();
}

async function reportsPage() {
  const streetFilter = state.selectedStreetId ? `&street_id=${state.selectedStreetId}` : "";
  const [reports, selectedStreet] = await Promise.all([
    api(`/reports?active=false${streetFilter}`),
    state.selectedStreetId ? api(`/streets/${state.selectedStreetId}`) : Promise.resolve(null),
  ]);
  const content = `${selectedStreet ? `<p class="muted">Reports for <strong>${escapeHtml(selectedStreet.name)}</strong> · ${escapeHtml(streetAddressLabel(selectedStreet))} · <button class="report-map-link" id="clear-street-filter">Show all streets</button></p>` : ""}<div class="toolbar"><select id="report-filter"><option value="">All reports</option><option value="pending">Pending</option><option value="verified">Verified</option><option value="resolved">Resolved</option><option value="rejected">Rejected</option></select><button class="btn" id="open-report-map">Open map</button><button class="btn primary" id="add-report">+ Submit report</button></div><div class="glass card panel"><div class="table-wrap"><table class="table"><thead><tr><th>Street and address</th><th>Severity</th><th>Status</th><th>Description / location</th><th>Observed</th><th></th></tr></thead><tbody id="report-body">${reportRows(reports)}</tbody></table></div></div>`;
  shell(content);
  async function rerender(status = "") {
    const params = new URLSearchParams({ active: "false" });
    if (status) params.set("status", status);
    if (state.selectedStreetId) params.set("street_id", state.selectedStreetId);
    const list = await api(`/reports?${params}`);
    document.getElementById("report-body").innerHTML = reportRows(list);
    bindReportActions();
  }
  document.getElementById("report-filter").onchange = (e) => rerender(e.target.value);
  document.getElementById("open-report-map").onclick = () => goToMap(null);
  if (selectedStreet) document.getElementById("clear-street-filter").onclick = () => { state.selectedStreetId = null; appView(); };
  document.getElementById("add-report").onclick = () => reportModal();
  function reportRows(list) {
    return list.map((r) => {
      const street = r.street_details;
      return `<tr><td><button class="report-map-link" data-map-report="${r.id}" data-street-id="${r.street_id}">${escapeHtml(street?.name || `Street ${r.street_id}`)}</button><div class="street-meta">${escapeHtml(street ? streetAddressLabel(street) : "")}</div></td><td>${levelBadge(r.severity)}</td><td>${levelBadge(r.status)}</td><td>${escapeHtml([r.description, r.location_details].filter(Boolean).join(" · ") || "—")}</td><td>${timeLabel(r.observed_at)}</td><td><button class="btn small" data-report="${r.id}">Details</button></td></tr>`;
    }).join("") || '<tr><td colspan="6" class="muted">No reports found.</td></tr>';
  }
  bindReportActions();
  function bindReportActions() {
    document.querySelectorAll("[data-report]").forEach((b) => b.onclick = () => reportModal(Number(b.dataset.report)));
    document.querySelectorAll("[data-map-report]").forEach((b) => b.onclick = () => goToMap(Number(b.dataset.streetId), Number(b.dataset.mapReport), { type:"report", id:Number(b.dataset.mapReport) }));
  }
}

// Interactive map, routing, and live rescue locations
async function mapPage() {
  const [streets, reports, summary, assistanceRequests] = await Promise.all([
    allStreets(),
    api("/reports?active=false"),
    api("/streets/summary"),
    api("/assistance-requests"),
  ]);
  if (state.locationRefreshTimer) clearInterval(state.locationRefreshTimer);
  const content = `
    <div class="map-key">
      ${levelBadge("severe")}${levelBadge("moderate")}${levelBadge("low")}
      <span class="muted" style="align-self:center;font-size:12px">FloodFlow report status · ${summary.named_street_count.toLocaleString()} named streets · ${summary.unnamed_segment_count.toLocaleString()} unnamed segments · ${summary.road_segment_count.toLocaleString()} road segments</span>
    </div>
    <section class="map-layout">
      <div class="glass card map-card"><div id="map-canvas" aria-label="Map of Cagayan de Oro"></div></div>
      <aside class="glass card map-details">
        <div class="panel-head"><div><h2>Street overview</h2><span class="muted">${streets.length.toLocaleString()} named streets and road segments</span></div></div>
        <div class="map-actions"><button class="btn small" id="locate-user" type="button">Show my location</button>${state.routeTarget ? '<button class="btn small primary" id="route-to-target" type="button">Directions to rescue location</button>' : ""}</div>
        <div id="map-route-status" class="map-warning route-status" hidden></div>
        <div id="map-route-steps" class="route-steps" hidden></div>
        <div id="map-street-details"><p class="map-warning">Click a road marker or click near a road to see its OSM address tags, road attributes and FloodFlow reports. You can also search for a street.</p></div>
        <div class="map-warning" id="basemap-status" style="margin-top:14px">Flood status comes from community reports; “no recent reports” means unknown, not safe. OSM address fields are shown when mapped and are not guaranteed complete.</div>
        <h3 style="margin:18px 0 8px">Find a CDO street</h3>
        <input id="map-street-search" placeholder="Search street or address">
        <div class="map-street-list" id="map-street-list"></div>
        <p class="street-meta">Street data: ${escapeHtml(summary.attribution)} · ${timeLabel(summary.generated_at)}</p>
      </aside>
    </section>`;
  shell(content);
  if (!window.L) {
    document.getElementById("map-canvas").innerHTML = '<div class="map-warning" style="margin:20px">The interactive map library could not load. Check your internet connection and refresh.</div>';
    return;
  }
  const map = L.map("map-canvas", { preferCanvas: true }).setView([8.4756, 124.6422], 10);
  let userLocationMarker = null;
  let routeLayer = null;
  let routeDestinationMarker = null;
  const rescueMarkers = new Map();
  let currentAssistanceRequests = assistanceRequests;
  async function currentLocation() {
    if (!navigator.geolocation) throw new Error("This browser does not support GPS location.");
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
      (position) => resolve({ latitude:position.coords.latitude, longitude:position.coords.longitude }),
      (error) => reject(new Error(error.message || "Location permission was not granted.")),
      { enableHighAccuracy:true, maximumAge:10000, timeout:15000 },
    ));
  }
  function showUserLocation(location) {
    location.updatedAt = Date.now();
    state.myLocation = location;
    const latLng = [location.latitude, location.longitude];
    if (userLocationMarker) userLocationMarker.setLatLng(latLng);
    else userLocationMarker = L.circleMarker(latLng, { radius:8, color:"#ffffff", weight:3, fillColor:"#3277b7", fillOpacity:1 }).addTo(map).bindPopup("Your current location");
    map.flyTo(latLng, Math.max(map.getZoom(), 15));
  }
  function targetLocation() {
    const target = state.routeTarget;
    if (!target) return null;
    if (target.type === "assistance") {
      const request = currentAssistanceRequests.find((item) => item.id === Number(target.id));
      if (!request) return null;
      if (request.location_sharing_active && request.location_latitude !== null && request.location_longitude !== null && Number.isFinite(Number(request.location_latitude)) && Number.isFinite(Number(request.location_longitude))) {
        return { latitude:Number(request.location_latitude), longitude:Number(request.location_longitude), label:`Live rescue location for request #${request.id}` };
      }
      const street = streets.find((item) => item.id === Number(request.street_id));
      return street ? { latitude:Number(street.latitude), longitude:Number(street.longitude), label:`${street.name} (street location; no live GPS shared)` } : null;
    }
    const streetId = target.type === "report" ? findReportStreetId(target.id) : target.id;
    const street = streets.find((item) => item.id === Number(streetId));
    return street ? { latitude:Number(street.latitude), longitude:Number(street.longitude), label:street.name } : null;
  }
  function findReportStreetId(reportId) {
    return reports.find((report) => report.id === Number(reportId))?.street_id;
  }
  async function drawRoute(destination) {
    if (!destination || !Number.isFinite(destination.latitude) || !Number.isFinite(destination.longitude)) throw new Error("The destination does not have GPS coordinates.");
    const origin = state.myLocation && Date.now() - state.myLocation.updatedAt < 5 * 60 * 1000 ? state.myLocation : await currentLocation();
    showUserLocation(origin);
    const status = document.getElementById("map-route-status");
    const stepsPanel = document.getElementById("map-route-steps");
    status.hidden = false;
    status.textContent = "Fetching driving directions. Your coordinates are sent to the OSRM routing service.";
    const routeUrl = `https://router.project-osrm.org/route/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}?overview=full&steps=true&geometries=geojson`;
    const response = await fetch(routeUrl, { signal:AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("The routing service is temporarily unavailable.");
    const routeData = await response.json();
    const route = routeData.routes?.[0];
    if (!route?.geometry?.coordinates?.length) throw new Error("No driving route was found for these locations.");
    if (routeLayer) map.removeLayer(routeLayer);
    routeLayer = L.geoJSON(route.geometry, { style:{ color:"#1c83a5", weight:6, opacity:.88 } }).addTo(map);
    if (routeDestinationMarker) map.removeLayer(routeDestinationMarker);
    routeDestinationMarker = L.circleMarker([destination.latitude, destination.longitude], { radius:8, color:"#ffffff", weight:2, fillColor:"#dc6972", fillOpacity:1 }).addTo(map).bindPopup(escapeHtml(destination.label));
    map.fitBounds(routeLayer.getBounds(), { padding:[30,30] });
    const steps = route.legs.flatMap((leg) => leg.steps || []).filter((step) => step.distance > 0).slice(0, 10);
    const instruction = (step) => {
      const turn = step.maneuver?.modifier || step.maneuver?.type || "Continue";
      return `${turn.replaceAll("_", " ")}${step.name ? ` onto ${step.name}` : ""} · ${step.distance >= 1000 ? `${(step.distance / 1000).toFixed(1)} km` : `${Math.round(step.distance)} m`}`;
    };
    stepsPanel.innerHTML = `<strong>Directions to ${escapeHtml(destination.label)}</strong><p class="street-meta">${(route.distance / 1000).toFixed(1)} km · about ${Math.max(1, Math.round(route.duration / 60))} min</p><p class="map-warning">This standard driving route is not flood-aware. Follow current road closures and responder instructions.</p><ol>${steps.map((step) => `<li>${escapeHtml(instruction(step))}</li>`).join("")}</ol>`;
    stepsPanel.hidden = false;
    status.textContent = "Route displayed. Your current location is shown on the map.";
  }
  function updateRescueMarkers(requests) {
    const activeIds = new Set();
    requests.filter((request) => request.location_sharing_active && !["resolved", "cancelled"].includes(request.status) && request.location_latitude !== null && request.location_longitude !== null && Number.isFinite(Number(request.location_latitude)) && Number.isFinite(Number(request.location_longitude))).forEach((request) => {
      activeIds.add(request.id);
      const latLng = [Number(request.location_latitude), Number(request.location_longitude)];
      let marker = rescueMarkers.get(request.id);
      if (!marker) {
        marker = L.circleMarker(latLng, { radius:9, color:"#ffffff", weight:2, fillColor:"#dc6972", fillOpacity:1 }).addTo(map);
        rescueMarkers.set(request.id, marker);
      } else marker.setLatLng(latLng);
      marker.bindPopup(`<strong>Live rescue location</strong><br>Request #${request.id} · ${escapeHtml(request.request_type)}<br>Updated ${timeLabel(request.location_updated_at)}`);
    });
    for (const [requestId, marker] of rescueMarkers) {
      if (!activeIds.has(requestId)) { map.removeLayer(marker); rescueMarkers.delete(requestId); }
    }
  }
  updateRescueMarkers(currentAssistanceRequests);
  state.locationRefreshTimer = setInterval(async () => {
    if (state.page !== "map") {
      clearInterval(state.locationRefreshTimer);
      state.locationRefreshTimer = null;
      return;
    }
    try {
      currentAssistanceRequests = await api("/assistance-requests");
      updateRescueMarkers(currentAssistanceRequests);
    } catch (error) { console.error("Could not refresh rescue locations:", error.message); }
  }, 10000);
  document.getElementById("locate-user").onclick = async () => {
    try { showUserLocation(await currentLocation()); }
    catch (error) { toast(error.message); }
  };
  const routeButton = document.getElementById("route-to-target");
  if (routeButton) routeButton.onclick = async () => {
    try { await drawRoute(targetLocation()); }
    catch (error) { const status = document.getElementById("map-route-status"); status.hidden = false; status.textContent = error.message; }
  };
  const primaryTiles = L.tileLayer("/map-tiles/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
  }).addTo(map);
  let tileErrors = 0;
  let fallbackStarted = false;
  primaryTiles.on("tileerror", () => {
    tileErrors += 1;
    if (tileErrors >= 2 && !fallbackStarted) {
      fallbackStarted = true;
      map.removeLayer(primaryTiles);
      const fallbackTiles = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        subdomains: "abc",
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
      }).addTo(map);
      fallbackTiles.on("tileerror", () => {
        document.getElementById("basemap-status").innerHTML = 'Map tiles are blocked by this browser or network. FloodFlow street markers and report details are still available. <a href="https://www.openstreetmap.org/#map=12/8.48/124.65" target="_blank" rel="noreferrer">Open the map separately</a>.';
      });
      document.getElementById("basemap-status").textContent = "The default map tiles were blocked, so FloodFlow is trying an alternate basemap.";
    }
  });
  const markers = new Map();
  const roadPoints = [];
  let visibleStreetLimit = 100;
  const roadColors = { severe:"#dc6972", high:"#dc6972", moderate:"#e6a84a", low:"#3da58c", clear:"#3da58c" };
  function renderStreetList(query = "") {
    const needle = query.trim().toLocaleLowerCase("en");
    const matches = streets.filter((street) => `${street.name} ${streetAddressLabel(street)} ${JSON.stringify(street.attributes || {})}`.toLocaleLowerCase("en").includes(needle));
    const shown = matches.slice(0, visibleStreetLimit);
    document.getElementById("map-street-list").innerHTML = `${shown.map((s) => `<div class="map-street" data-select-street="${s.id}"><div><strong>${escapeHtml(s.name)}</strong><div class="street-meta">${escapeHtml(streetAddressLabel(s))} · ${s.segment_count} road segment(s)</div></div>${levelBadge(s.flood_status.level)}</div>`).join("") || '<p class="muted">No matching streets.</p>'}${matches.length > shown.length ? `<button class="btn small" id="load-more-streets">Load more (${matches.length - shown.length} remaining)</button>` : ""}`;
    document.querySelectorAll("[data-select-street]").forEach((row) => row.onclick = () => {
      const street = streets.find((s) => s.id === Number(row.dataset.selectStreet));
      if (street) showStreet(street);
    });
    const loadMore = document.getElementById("load-more-streets");
    if (loadMore) loadMore.onclick = () => { visibleStreetLimit += 100; renderStreetList(document.getElementById("map-street-search").value); };
  }
  function showStreet(street, zoom = true, selectedMarker = null) {
    state.selectedStreetId = street.id;
    const streetReports = reports.filter((r) => r.street_id === street.id).sort((a, b) => new Date(b.observed_at) - new Date(a.observed_at));
    const selectedReport = streetReports.find((r) => r.id === state.selectedReportId);
    if (selectedReport) streetReports.splice(streetReports.indexOf(selectedReport), 1), streetReports.unshift(selectedReport);
    const reportMarkup = streetReports.length ? streetReports.slice(0, 6).map((r) => `<div class="advisory" style="border-color:${r.status === "rejected" ? "#a5b0b7" : r.severity === "severe" || r.severity === "high" ? "#dc6972" : "#e6a84a"}"><strong>${levelBadge(r.severity)} ${levelBadge(r.status)}</strong><p>${escapeHtml(r.description || "No description provided.")}</p><p style="margin-top:5px">Observed ${timeLabel(r.observed_at)} · expires ${timeLabel(r.expires_at)}</p></div>`).join("") : '<p class="muted">No reports recorded for this street.</p>';
    const coords = street.latitude != null && street.longitude != null ? `${Number(street.latitude).toFixed(5)}, ${Number(street.longitude).toFixed(5)}` : "Location coordinates not available";
    const attributeRows = Object.entries(street.attributes || {}).slice(0, 12).map(([key, value]) => `<div class="street-meta"><strong>${escapeHtml(key.replaceAll("_", " "))}:</strong> ${escapeHtml(Array.isArray(value) ? value.join(", ") : value)}</div>`).join("");
    const addressTags = Object.entries(street.address?.tags || {}).map(([key, value]) => `<div class="street-meta"><strong>${escapeHtml(key)}:</strong> ${escapeHtml(Array.isArray(value) ? value.join(", ") : value)}</div>`).join("");
    document.getElementById("map-street-details").innerHTML = `
      <h3 style="margin:0 0 8px">${escapeHtml(street.name)}</h3>
      <p class="muted" style="margin:0 0 12px">${escapeHtml(streetAddressLabel(street))}<br>${coords}</p>
      <div style="margin-bottom:10px">${levelBadge(street.flood_status.level)}</div>
      <div class="street-meta">${street.flood_status.active_report_count} active report(s) · ${street.flood_status.verified_report_count} verified · ${street.segment_count} OSM segment(s)</div>
      <div class="street-meta">Road type: ${escapeHtml((street.highway_types || []).join(", ") || "Not tagged")}</div>
      ${attributeRows}
      ${addressTags ? `<details style="margin-top:8px"><summary>OpenStreetMap address tags</summary>${addressTags}</details>` : ""}
      <p class="muted" style="font-size:12px">${escapeHtml(street.flood_status.note)}<br>Last updated: ${timeLabel(street.flood_status.last_updated)}</p>
      <div class="panel-head" style="margin-top:16px"><strong>Recent reports</strong><button class="btn small" id="street-reports">View reports</button></div>
      ${reportMarkup}
      <button class="btn small" id="street-directions">Directions from my location</button>
      <button class="btn small" id="street-bypasses">View bypass suggestions</button>`;
    document.getElementById("street-reports").onclick = () => { state.page = "reports"; state.selectedStreetId = street.id; appView(); };
    document.getElementById("street-directions").onclick = async () => {
      try { await drawRoute({ latitude:Number(street.latitude), longitude:Number(street.longitude), label:street.name }); }
      catch (error) { const status = document.getElementById("map-route-status"); status.hidden = false; status.textContent = error.message; }
    };
    document.getElementById("street-bypasses").onclick = () => bypassModal(street.id);
    const marker = selectedMarker || markers.get(street.id)?.[0];
    if (marker && zoom) map.flyTo(marker.getLatLng(), 16, { duration: .55 });
    if (marker) marker.openPopup();
  }
  streets.forEach((street) => {
    if (street.flood_status.level === "no_recent_reports") return;
    const points = street.locations?.length ? street.locations : [{ latitude: street.latitude, longitude: street.longitude }];
    points.forEach((point) => {
      const latitude = Number(point.latitude), longitude = Number(point.longitude);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
      const level = street.flood_status.level;
      const marker = L.circleMarker([latitude, longitude], {
        radius: 5,
        color: "#ffffff",
        weight: 1,
        fillColor: roadColors[level] || "#71899b",
        fillOpacity: .88,
        bubblingMouseEvents: false,
      }).addTo(map);
      marker.bindPopup(`<strong>${escapeHtml(street.name)}</strong><br>${escapeHtml(streetAddressLabel(street))}<br>${escapeHtml(level.replaceAll("_", " "))} · ${street.flood_status.active_report_count} active report(s)`);
      marker.on("click", () => showStreet(street, false, marker));
      if (!markers.has(street.id)) markers.set(street.id, []);
      markers.get(street.id).push(marker);
      roadPoints.push({ street, marker });
    });
  });
  map.on("click", (event) => {
    const clicked = map.latLngToContainerPoint(event.latlng);
    let nearest = null;
    let nearestDistance = 28 ** 2;
    for (const candidate of roadPoints) {
      const point = map.latLngToContainerPoint(candidate.marker.getLatLng());
      const dx = point.x - clicked.x;
      const dy = point.y - clicked.y;
      const distance = dx * dx + dy * dy;
      if (distance < nearestDistance) {
        nearest = candidate;
        nearestDistance = distance;
      }
    }
    if (nearest) showStreet(nearest.street, false, nearest.marker);
  });
  document.getElementById("map-street-search").oninput = (event) => { visibleStreetLimit = 100; renderStreetList(event.target.value); };
  renderStreetList();
  if (state.selectedStreetId) {
    const selected = streets.find((s) => s.id === Number(state.selectedStreetId));
    if (selected) showStreet(selected);
  }
  setTimeout(() => map.invalidateSize(), 50);
}

// Advisory, assistance, coverage, and user pages
async function advisoriesPage() {
  const advisories = await api("/advisories");
  const admin = state.user.role === "admin";
  const content = `<div class="toolbar">${admin ? '<button class="btn primary" id="add-advisory">+ Post advisory</button>' : ""}</div><div class="glass card panel"><div class="table-wrap"><table class="table"><thead><tr><th>Title</th><th>Type</th><th>Level</th><th>Active</th><th>Expires</th><th></th></tr></thead><tbody>${advisories.map((a) => `<tr><td><strong>${escapeHtml(a.title)}</strong></td><td>${escapeHtml(advisoryTypeLabel(a.advisory_type))}</td><td>${levelBadge(a.level)}</td><td>${a.is_active ? "Yes":"No"}</td><td>${timeLabel(a.expires_at)}</td><td>${admin ? `<button class="btn small" data-advisory="${a.id}">Manage</button>`:""}</td></tr>`).join("")}</tbody></table></div></div>`;
  shell(content);
  if (admin) document.getElementById("add-advisory").onclick = () => advisoryModal();
  document.querySelectorAll("[data-advisory]").forEach((b) => b.onclick = () => advisoryModal(Number(b.dataset.advisory)));
}

async function assistancePage() {
  const requests = await api("/assistance-requests");
  const canDispatch = ["admin", "responder"].includes(state.user.role);
  const content = `<div class="toolbar"><button class="btn primary" id="add-assistance">+ Request assistance</button></div><div class="glass card panel"><div class="table-wrap"><table class="table"><thead><tr><th>Request</th><th>Street and address</th><th>People</th><th>Status</th><th>Contact</th><th></th></tr></thead><tbody>${requests.map((request) => {
    const closed = ["resolved", "cancelled"].includes(request.status);
    const isOwner = request.requester_id === state.user.id;
    const sharing = state.locationRequestId === request.id;
    return `<tr><td><strong>${escapeHtml(request.request_type)}</strong><div class="street-meta">${escapeHtml(request.description)}${request.location_details ? ` · ${escapeHtml(request.location_details)}` : ""}</div><div class="street-meta">${request.location_sharing_active && request.location_updated_at ? `Live location updated ${timeLabel(request.location_updated_at)}` : request.location_sharing_active ? "Live location sharing is enabled; waiting for a GPS fix." : ""}</div></td><td><button class="report-map-link" data-map-street="${request.street_id}">${escapeHtml(request.street_details?.name || `Street ${request.street_id}`)}</button><div class="street-meta">${escapeHtml(request.street_details?.address?.formatted || "Address unavailable")}</div></td><td>${request.number_of_people}</td><td>${levelBadge(request.status)}</td><td>${escapeHtml(request.contact_number)}</td><td><div class="assistance-actions"><button class="btn small" data-assistance="${request.id}">Manage</button>${isOwner && !closed ? `<button class="btn small" data-location-toggle="${request.id}">${sharing ? "Stop live sharing" : request.location_sharing_active ? "Resume live sharing" : "Share live location"}</button>` : ""}${canDispatch && !closed ? `<button class="btn small primary" data-rescue-request="${request.id}" data-street-id="${request.street_id}">Rescue map</button>` : ""}</div></td></tr>`;
  }).join("") || '<tr><td colspan="6" class="muted">No assistance requests.</td></tr>'}</tbody></table></div></div>`;
  shell(content);
  document.getElementById("add-assistance").onclick = () => assistanceModal();
  document.querySelectorAll("[data-assistance]").forEach((b) => b.onclick = () => assistanceModal(Number(b.dataset.assistance)));
  document.querySelectorAll("[data-map-street]").forEach((b) => b.onclick = () => goToMap(Number(b.dataset.mapStreet)));
  document.querySelectorAll("[data-location-toggle]").forEach((button) => button.onclick = async () => {
    const requestId = Number(button.dataset.locationToggle);
    try {
      if (state.locationRequestId === requestId) await stopLocationSharing(true);
      else await startLocationSharing(requestId);
      appView();
    } catch (error) { toast(error.message); }
  });
  document.querySelectorAll("[data-rescue-request]").forEach((button) => button.onclick = () => goToMap(Number(button.dataset.streetId), null, { type:"assistance", id:Number(button.dataset.rescueRequest) }));
}

async function coveragePage() {
  const admin = state.user.role === "admin";
  const [areas, suggestions] = await Promise.all([
    api("/coverage-areas"),
    admin ? api("/coverage-area-suggestions") : Promise.resolve([]),
  ]);
  const pendingSuggestions = suggestions.filter((suggestion) => suggestion.status === "pending");
  const reviewPanel = admin ? `<section class="panel glass card coverage-review"><div class="panel-head"><h2>Area suggestions</h2><span class="muted">${pendingSuggestions.length} pending</span></div>${pendingSuggestions.length ? `<div class="coverage-suggestions">${pendingSuggestions.map((suggestion) => `<article class="coverage-suggestion"><div><strong>${escapeHtml(suggestion.name)}</strong><div class="street-meta">${escapeHtml(suggestion.barangay)}, ${escapeHtml(suggestion.city)} · ${escapeHtml(suggestion.district.replaceAll("_", " "))}</div><div class="street-meta">Suggested by ${escapeHtml(suggestion.submitted_by_name)} · ${timeLabel(suggestion.submitted_at)}</div>${suggestion.description ? `<p>${escapeHtml(suggestion.description)}</p>` : ""}</div><div class="coverage-suggestion-actions"><button class="btn small primary" data-coverage-review="${suggestion.id}" data-decision="approved">Approve</button><button class="btn small danger" data-coverage-review="${suggestion.id}" data-decision="rejected">Reject</button></div></article>`).join("")}</div>` : '<p class="muted">No pending suggestions.</p>'}</section>` : "";
  const content = `<div class="toolbar">${admin ? '<button class="btn primary" id="add-area">+ Add coverage area</button>' : '<button class="btn primary" id="suggest-area">+ Suggest coverage area</button>'}</div>${reviewPanel}<div class="grid-2">${areas.map((a) => `<div class="panel glass card"><div class="panel-head"><h3>${escapeHtml(a.name)}</h3>${levelBadge(a.is_active ? "active":"inactive")}</div><p class="muted">${escapeHtml(a.barangay)}, ${escapeHtml(a.city)}</p><p>${escapeHtml(a.description || "No description.")}</p>${admin ? `<button class="btn small" data-area="${a.id}">Manage</button>` : ""}</div>`).join("")}</div>`;
  shell(content);
  if (admin) document.getElementById("add-area").onclick = () => areaModal();
  else document.getElementById("suggest-area").onclick = () => coverageSuggestionModal();
  document.querySelectorAll("[data-area]").forEach((b) => b.onclick = () => areaModal(Number(b.dataset.area)));
  document.querySelectorAll("[data-coverage-review]").forEach((button) => button.onclick = async () => {
    const decision = button.dataset.decision;
    if (decision === "rejected" && !confirm("Reject this coverage area suggestion?")) return;
    try {
      await api(`/coverage-area-suggestions/${button.dataset.coverageReview}`, { method:"PATCH", body:JSON.stringify({ decision }) });
      toast(decision === "approved" ? "Coverage area approved" : "Suggestion rejected");
      appView();
    } catch (error) { toast(error.message); }
  });
}

async function usersPage() {
  const users = await api("/users");
  const content = `<div class="glass card panel"><div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Coverage area</th><th></th></tr></thead><tbody>${users.map((u) => `<tr><td><strong>${escapeHtml(u.name)}</strong></td><td>${escapeHtml(u.email)}</td><td>${levelBadge(u.role)}</td><td>${u.coverage_area_id || "—"}</td><td><button class="btn small" data-user="${u.id}">Manage</button></td></tr>`).join("")}</tbody></table></div></div>`;
  shell(content);
  document.querySelectorAll("[data-user]").forEach((b) => b.onclick = () => userModal(Number(b.dataset.user)));
}

// Shared modal framework and resource forms
function openModal(title, body, onSubmit) {
  modalRoot.innerHTML = `<div class="modal-backdrop"><div class="modal"><div class="modal-head"><h2>${escapeHtml(title)}</h2><button class="icon-btn" id="close-modal">×</button></div><form id="modal-form" class="form-stack">${body}<div><button class="btn primary" type="submit">Save changes</button></div></form></div></div>`;
  document.getElementById("close-modal").onclick = closeModal;
  document.querySelector(".modal-backdrop").onclick = (e) => { if (e.target.classList.contains("modal-backdrop")) closeModal(); };
  document.getElementById("modal-form").onsubmit = async (e) => { e.preventDefault(); const data = Object.fromEntries(new FormData(e.currentTarget).entries()); try { await onSubmit(data); closeModal(); appView(); } catch (error) { toast(error.message); } };
}
function closeModal() { modalRoot.innerHTML = ""; }

async function bypassModal(id) {
  try {
    const data = await api(`/streets/${id}/bypasses`);
    openModal("Nearby street alternatives", `<p class="map-warning">${escapeHtml(data.disclaimer)}<br>Search radius: ${data.search_radius_m.toLocaleString()} m</p><div class="alternative-list">${data.suggestions.length ? data.suggestions.map((street) => `<article class="alternative-row"><div><button type="button" class="report-map-link" data-alternative-map="${street.street_id}">${escapeHtml(street.name)}</button><div class="street-meta">${escapeHtml(street.address?.formatted || "")}</div><div class="street-meta">${street.distance_m === null ? "Connected street" : `${street.distance_m.toLocaleString()} m straight-line`} · ${street.active_report_count} active report(s) · ${timeLabel(street.last_updated)}</div><div class="street-meta">${escapeHtml(street.note)}</div></div>${levelBadge(street.level)}</article>`).join("") : '<p class="muted">No named streets with coordinates and lower reported risk were found nearby.</p>'}</div>`);
    document.querySelectorAll("[data-alternative-map]").forEach((button) => button.onclick = () => {
      const streetId = Number(button.dataset.alternativeMap);
      closeModal();
      goToMap(streetId, null, { type:"street", id:streetId });
    });
  } catch (error) { toast(error.message); }
}

async function streetModal(id) {
  const areas = await api("/coverage-areas");
  let street = null;
  if (id) street = await api(`/streets/${id}`);
  openModal(id ? "Edit street" : "Add street", `<div class="form-grid">${id ? `<div class="address-preview">Current mapped address: ${escapeHtml(streetAddressLabel(street))}<br>${escapeHtml((street.highway_types || []).join(", "))} · ${street.segment_count || 1} segment(s) · ${street.osm_source || "Manually added"}</div>` : ""}<label class="full">Name<input name="name" required minlength="2" value="${escapeHtml(street?.name || "")}"></label><label>Coverage area<select name="coverage_area_id">${id && street?.coverage_area_id == null ? '<option value="" selected>Citywide / not assigned</option>' : ""}${areas.map((a) => `<option value="${a.id}" ${street?.coverage_area_id === a.id ? "selected":""}>${escapeHtml(a.name)}</option>`).join("")}</select></label><label>Latitude<input name="latitude" type="number" step="any" value="${street?.latitude ?? ""}"></label><label>Longitude<input name="longitude" type="number" step="any" value="${street?.longitude ?? ""}"></label><label class="full">Status<select name="is_active"><option value="true" ${street?.is_active !== false ? "selected":""}>Active</option><option value="false" ${street?.is_active === false ? "selected":""}>Inactive</option></select></label></div>${id ? '<button type="button" class="btn danger" id="delete-action">Delete street</button>' : ""}`, async (data) => {
    data.coverage_area_id = data.coverage_area_id ? Number(data.coverage_area_id) : null; data.is_active = data.is_active === "true";
    if (data.latitude) data.latitude = Number(data.latitude); else delete data.latitude;
    if (data.longitude) data.longitude = Number(data.longitude); else delete data.longitude;
    await api(id ? `/streets/${id}` : "/streets", { method:id ? "PATCH":"POST", body:JSON.stringify(data) });
    toast(id ? "Street updated":"Street created");
  });
  if (id) document.getElementById("delete-action").onclick = async () => { if (confirm("Delete this street?")) { try { await api(`/streets/${id}`, {method:"DELETE"}); closeModal(); appView(); } catch (e) { toast(e.message); } } };
}

async function reportModal(id) {
  let report = null;
  if (id) report = await api(`/reports/${id}`);
  const photos = id ? await api(`/reports/${id}/photos`) : [];
  const initialStreet = !id && state.selectedStreetId ? await api(`/streets/${state.selectedStreetId}`) : null;
  const admin = state.user.role === "admin";
  openModal(id ? "Manage flood report" : "Submit flood report", `<div class="form-grid">${!id ? `<label class="full">Street and address${streetPickerMarkup("report", initialStreet)}</label>` : `<div class="address-preview">Street: ${escapeHtml(streetOptionLabel(report.street_details || { name: `Street ${report.street_id}` }))}</div>`}<label>Severity<select name="severity">${["low","moderate","high","severe"].map((x) => `<option ${report?.severity === x ? "selected":""}>${x}</option>`).join("")}</select></label><label>Status<select name="status"><option value="">No change</option><option value="resolved">Resolved</option></select></label><label class="full">Location details (house number, block, or landmark)<input name="location_details" maxlength="300" value="${escapeHtml(report?.location_details || "")}"></label><label class="full">Description<textarea name="description" maxlength="500">${escapeHtml(report?.description || "")}</textarea></label><label class="full photo-input">Upload pictures<input id="report-photos" type="file" accept="image/png,image/jpeg,image/webp" multiple></label><label class="full photo-input">Take a picture<input id="report-camera" type="file" accept="image/png,image/jpeg,image/webp" capture="environment"></label>${id ? `<div class="full" id="report-photo-gallery">${photoGalleryMarkup(photos, "report", id, admin || report.reporter_id === state.user.id)}</div>` : ""}</div>${id ? `<div style="display:flex;gap:8px"><button type="button" class="btn small" id="report-location">View on map</button><button type="button" class="btn small" id="resolve-action">Mark resolved</button>${admin ? '<button type="button" class="btn small" id="verify-action">Verify</button><button type="button" class="btn small" id="reject-action">Reject</button>' : ""}<button type="button" class="btn danger small" id="delete-report">Delete</button></div>` : ""}`, async (data) => {
    data.description = data.description || null;
    if (!id) {
      if (!data.street_id) throw new Error("Choose a street from the search results.");
      data.street_id = Number(data.street_id);
    }
    if (!data.status) delete data.status;
    data.location_details = data.location_details || null;
    const saved = await api(id ? `/reports/${id}` : "/reports", { method:id ? "PATCH":"POST", body:JSON.stringify(data) });
    const files = selectedPhotoFiles("report-photos", "report-camera");
    if (files.length) await uploadPhotoFiles(`/reports/${saved.id}/photos`, files);
    toast(id ? "Report updated":"Report submitted");
  });
  if (!id) attachStreetPicker("report");
  bindPhotoDeletes();
  if (id) {
    const rescueButton = document.createElement("button");
    rescueButton.type = "button";
    rescueButton.className = "btn small primary";
    rescueButton.textContent = ["admin", "responder"].includes(state.user.role) ? "Rescue map" : "Request rescue";
    rescueButton.onclick = () => {
      closeModal();
      if (["admin", "responder"].includes(state.user.role)) goToMap(report.street_id, report.id, { type:"report", id:report.id });
      else assistanceModal(null, report.id, report.street_id);
    };
    document.getElementById("report-location").before(rescueButton);
    document.getElementById("report-location").onclick = () => { closeModal(); goToMap(report.street_id, report.id); };
    document.getElementById("resolve-action").onclick = async () => { try { await api(`/reports/${id}`, {method:"PATCH",body:'{"status":"resolved"}'}); closeModal(); appView(); } catch(e){toast(e.message);} };
    document.getElementById("delete-report").onclick = async () => { if(confirm("Delete this report?")) { try { await api(`/reports/${id}`,{method:"DELETE"}); closeModal(); appView(); } catch(e){toast(e.message);} } };
    if (admin) {
      document.getElementById("verify-action").onclick = async () => { await api(`/reports/${id}/verification`,{method:"PATCH",body:'{"decision":"verified"}'}); closeModal(); appView(); };
      document.getElementById("reject-action").onclick = async () => { const reason = prompt("Rejection reason"); if(reason) { await api(`/reports/${id}/verification`,{method:"PATCH",body:JSON.stringify({decision:"rejected",reason})}); closeModal(); appView(); } };
    }
  }
}

async function advisoryModal(id) {
  let advisory = null;
  if (id) advisory = await api(`/advisories/${id}`);
  openModal(id ? "Manage advisory" : "Post advisory", `<div class="form-grid"><label class="full">Title<input name="title" required minlength="3" value="${escapeHtml(advisory?.title || "")}"></label><label class="full">Message<textarea name="message" required minlength="3">${escapeHtml(advisory?.message || "")}</textarea></label><label>Type<select name="advisory_type">${["rain","flood_warning","evacuation","general"].map((x) => `<option value="${x}" ${advisory?.advisory_type === x ? "selected":""}>${advisoryTypeLabel(x)}</option>`).join("")}</select></label><label>Level<select name="level">${["info","watch","warning","critical"].map((x) => `<option ${advisory?.level === x ? "selected":""}>${x}</option>`).join("")}</select></label><label class="full">Expires<input name="expires_at" type="datetime-local" required value="${advisory?.expires_at ? new Date(advisory.expires_at).toISOString().slice(0,16) : ""}"></label></div>${id ? '<button type="button" class="btn danger" id="delete-advisory">Delete advisory</button>' : ""}`, async (data) => {
    data.expires_at = new Date(data.expires_at).toISOString();
    await api(id ? `/advisories/${id}` : "/advisories", { method:id ? "PATCH":"POST", body:JSON.stringify(data) });
    toast(id ? "Advisory updated":"Advisory posted");
  });
  if (id) document.getElementById("delete-advisory").onclick = async () => { if(confirm("Delete this advisory?")) { await api(`/advisories/${id}`,{method:"DELETE"}); closeModal(); appView(); } };
}

async function assistanceModal(id, linkedReportId = null, initialStreetId = state.selectedStreetId) {
  let request = null;
  if (id) request = await api(`/assistance-requests/${id}`);
  const photos = id ? await api(`/assistance-requests/${id}/photos`) : [];
  const initialStreet = !id && initialStreetId ? await api(`/streets/${initialStreetId}`) : null;
  const admin = state.user.role === "admin";
  const responder = state.user.role === "responder";
  const canEdit = admin || request?.requester_id === state.user.id;
  openModal(id ? "Manage assistance request" : "Request assistance", `<div class="form-grid">${!id ? `<label class="full">Street and address${streetPickerMarkup("assistance", initialStreet)}</label>${linkedReportId ? `<input type="hidden" name="report_id" value="${linkedReportId}">` : ""}` : `<div class="address-preview">Street: ${escapeHtml(streetOptionLabel(request.street_details || { name: `Street ${request.street_id}` }))}</div>`}<label>Request type<select name="request_type">${["rescue","evacuation","medical","supplies","other"].map((x) => `<option ${request?.request_type === x ? "selected":""}>${x}</option>`).join("")}</select></label><label>People<input name="number_of_people" type="number" min="1" max="100" value="${request?.number_of_people || 1}"></label><label class="full">Contact number<input name="contact_number" value="${escapeHtml(request?.contact_number || "")}" required></label><label class="full">Location details (house number, block, or landmark)<input name="location_details" maxlength="300" value="${escapeHtml(request?.location_details || "")}"></label><label class="full">Description<textarea name="description" minlength="5" required>${escapeHtml(request?.description || "")}</textarea></label>${!id ? '<label class="full location-consent"><input name="share_live_location" type="checkbox"><span>Share my live GPS location with responders while this request is active. You can stop sharing at any time.</span></label>' : ""}${(admin || responder) && id ? `<label class="full">Status<select name="status"><option value="">No change</option><option>acknowledged</option><option>in_progress</option><option>resolved</option><option>cancelled</option></select></label>` : ""}${canEdit || !id ? '<label class="full photo-input">Upload pictures<input id="assistance-photos" type="file" accept="image/png,image/jpeg,image/webp" multiple></label><label class="full photo-input">Take a picture<input id="assistance-camera" type="file" accept="image/png,image/jpeg,image/webp" capture="environment"></label>' : ""}${id ? `<div class="full" id="assistance-photo-gallery">${photoGalleryMarkup(photos, "assistance", id, admin || request.requester_id === state.user.id)}</div>` : ""}</div>${id ? '<button type="button" class="btn danger" id="delete-assistance">Delete request</button>' : ""}`, async (data) => {
    data.number_of_people = Number(data.number_of_people);
    const shareLiveLocation = !id && data.share_live_location === "on";
    delete data.share_live_location;
    if (data.report_id) data.report_id = Number(data.report_id);
    if (!id) {
      if (!data.street_id) throw new Error("Choose a street from the search results.");
      data.street_id = Number(data.street_id);
    }
    const status = data.status;
    delete data.status;
    data.location_details = data.location_details || null;
    if (responder && !admin && id) {
      if (!status) throw new Error("Choose a request status to update.");
      await api(`/assistance-requests/${id}/status`, { method:"PATCH", body:JSON.stringify({status}) });
    } else {
      const saved = await api(id ? `/assistance-requests/${id}` : "/assistance-requests", { method:id ? "PATCH":"POST", body:JSON.stringify(data) });
      if ((admin || responder) && id && status) await api(`/assistance-requests/${id}/status`, {method:"PATCH", body:JSON.stringify({status})});
      const files = selectedPhotoFiles("assistance-photos", "assistance-camera");
      if (files.length) await uploadPhotoFiles(`/assistance-requests/${saved.id}/photos`, files);
      let locationError = null;
      if (shareLiveLocation) {
        try { await startLocationSharing(saved.id); }
        catch (error) { locationError = error.message; }
      }
      toast(id ? "Request updated" : "Request submitted");
      if (locationError) toast(`Request submitted, but live location did not start: ${locationError}`);
      return;
    }
    toast(id ? "Request updated":"Request submitted");
  });
  if (!id) attachStreetPicker("assistance");
  bindPhotoDeletes();
  if (id) document.getElementById("delete-assistance").onclick = async () => { if(confirm("Delete this request?")) { await api(`/assistance-requests/${id}`,{method:"DELETE"}); closeModal(); appView(); } };
}

async function areaModal(id) {
  let area = null;
  if (id) area = await api(`/coverage-areas/${id}`);
  openModal(id ? "Manage coverage area" : "Add coverage area", `<div class="form-grid"><label>Name<input name="name" minlength="2" required value="${escapeHtml(area?.name || "")}"></label><label>Barangay<input name="barangay" minlength="2" required value="${escapeHtml(area?.barangay || "")}"></label><label>City<input name="city" minlength="2" required value="${escapeHtml(area?.city || "Cagayan de Oro")}"></label><label>District<select name="district"><option value="first_district" ${area?.district === "first_district" ? "selected":""}>First district</option><option value="second_district" ${area?.district === "second_district" ? "selected":""}>Second district</option></select></label><label class="full">Description<textarea name="description">${escapeHtml(area?.description || "")}</textarea></label><label>Active<select name="is_active"><option value="true" ${area?.is_active !== false ? "selected":""}>Active</option><option value="false" ${area?.is_active === false ? "selected":""}>Inactive</option></select></label></div>${id ? '<button type="button" class="btn danger" id="delete-area">Delete area</button>' : ""}`, async (data) => {
    data.is_active = data.is_active === "true";
    await api(id ? `/coverage-areas/${id}` : "/coverage-areas", { method:id ? "PUT":"POST", body:JSON.stringify(data) });
    toast(id ? "Coverage area updated":"Coverage area created");
  });
  if (id) document.getElementById("delete-area").onclick = async () => { try { await api(`/coverage-areas/${id}`,{method:"DELETE"}); closeModal(); appView(); } catch(e){toast(e.message);} };
}

function coverageSuggestionModal() {
  openModal("Suggest a coverage area", `<div class="form-grid"><label>Name<input name="name" minlength="2" maxlength="100" required></label><label>Barangay<input name="barangay" minlength="2" maxlength="100" required></label><label>City<input name="city" minlength="2" maxlength="100" value="Cagayan de Oro" required></label><label>District<select name="district"><option value="first_district">First district</option><option value="second_district">Second district</option></select></label><label class="full">Description<textarea name="description" maxlength="500" placeholder="Optional details about the area"></textarea></label></div>`, async (data) => {
    data.name = data.name.trim();
    data.barangay = data.barangay.trim();
    data.city = data.city.trim();
    data.description = data.description.trim();
    await api("/coverage-area-suggestions", { method:"POST", body:JSON.stringify(data) });
    toast("Coverage area suggestion sent for admin review");
  });
}

async function userModal(id) {
  const user = await api(`/users/${id}`);
  openModal("Manage user", `<div class="form-grid"><label>Name<input name="name" minlength="2" value="${escapeHtml(user.name)}"></label><label>Email<input name="email" type="email" value="${escapeHtml(user.email)}"></label><label>Role<select name="role"><option ${user.role === "civilian" ? "selected":""}>civilian</option><option ${user.role === "responder" ? "selected":""}>responder</option><option ${user.role === "admin" ? "selected":""}>admin</option></select></label><label>Coverage area<input name="coverage_area_id" type="number" value="${user.coverage_area_id || ""}"></label></div><button type="button" class="btn danger" id="delete-user">Delete user</button>`, async (data) => {
    if (data.coverage_area_id) data.coverage_area_id = Number(data.coverage_area_id); else data.coverage_area_id = null;
    await api(`/users/${id}`, {method:"PUT", body:JSON.stringify(data)});
    toast("User updated");
  });
  document.getElementById("delete-user").onclick = async () => { if(confirm("Delete this user?")) { await api(`/users/${id}`,{method:"DELETE"}); closeModal(); appView(); } };
}

appView();
