# FloodFlow CDO API

A community flood alert API for Cagayan de Oro. Commuters and barangay officials report floods on
streets, admins verify the reports, and the API works out each street's current flood status,
suggests bypass streets, publishes rain advisories and takes requests for assistance.

**ITCC 14 final project, Group MojoGojo:** Mark Dichos (Leader), Andrei Nacaya, Denz Macasero, Dann Roa.

The full contract is the OpenAPI file in [`docs/ITCC14API_MojoGojo_Final.yaml`](docs/ITCC14API_MojoGojo_Final.yaml).
This server implements all 18 paths and 36 operations in it.

## Run it

You need Node.js 20 or newer (built and tested on Node 22).

```bash
npm install
npm start
```

| What | Where |
| --- | --- |
| API base URL | `http://localhost:3000/api` |
| Swagger UI (try the endpoints in the browser) | `http://localhost:3000/api` |

For auto-restart while coding, use `npm run dev`.

### First login

The spec says admins are made by promoting an existing user, so the very first admin has to come from
somewhere. On the first start, when the database is empty, the server creates one:

| Email | Password |
| --- | --- |
| `admin@floodflow.example` | `Admin12345!` |

It also adds sample data from the spec's own examples: the **Carmen** coverage area and **Villarin
Street** / **Max Suniel Street**. Change any of this with environment variables (see below), and
change the admin password before using this for real.

### Try it with curl

```bash
# 1. Log in and keep the token
TOKEN=$(curl -s -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@floodflow.example","password":"Admin12345!"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')

# 2. Report a flood on street 1
curl -s -X POST http://localhost:3000/api/reports \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"street_id":1,"severity":"moderate","description":"Knee-deep near the school gate."}'

# 3. The street's flood_status now reflects it
curl -s http://localhost:3000/api/streets/1 -H "Authorization: Bearer $TOKEN"
```

In Swagger UI, log in with `POST /auth/login`, copy the `token`, click **Authorize** and paste it.

## How it works

**Roles.** `commuter` (default for anyone who registers) and `admin`.

**Street flood status is computed, never stored.** A report counts for 6 hours after `observed_at`.
The street level is the highest severity among active `pending`/`verified` reports. If none are left but a
report was marked `resolved`, the level is `clear`. Otherwise it is `no_recent_reports`, which means
*unknown*, never "safe". Rejected reports do not count. Any create, edit, verify, reject, resolve or
delete changes the result immediately.

**Bypass suggestions** (`GET /streets/{id}/bypasses`) come from the street's `connected_street_ids`:
inactive streets and `high`/`severe` streets are dropped, the rest are ordered `clear`, `low`,
`moderate`, `no_recent_reports`. They are suggestions only and always carry a disclaimer.

**Reports.** Created as `pending`. Owners edit or delete only their own pending reports and can mark their
own `pending`/`verified` report `resolved`. Admins can edit or delete anything and verify or reject
(`PATCH /reports/{id}/verification`; a reason is required to reject; resolved reports cannot be
verified or rejected).

**Assistance requests** move `open -> acknowledged -> in_progress -> resolved`, one step at a time, and
can be `cancelled` from any non-final status. `resolved` and `cancelled` are final. Owners can only cancel;
admins do the rest and are recorded in `handled_by`.

**Visibility.** Commuters see only their own assistance requests, only active advisories, no inactive
coverage areas or streets, and no one else's rejected reports.

**Deleting things** follows the rules written in the spec (for example, deleting a user keeps their
reports with `reporter_id: null` and cancels their open assistance requests).

**Errors** always use the spec's `Error` shape: `{ "status": 400, "error": "Bad Request", "message": "...", "details": [{ "field": "...", "issue": "..." }] }`.

**Lists** accept `page` and `limit` (default 20, max 100) and return the total in the `X-Total-Count` header.

## Project layout

```
server.js                    starts the server
app.js                       Express setup, Swagger UI, error handling
docs/                        the OpenAPI file (the contract)
src/
  routes/auth.js             Auth                 - Mark Dichos
  routes/users.js            Users                - Mark Dichos
  routes/coverageAreas.js    Coverage Areas       - Dann Roa
  routes/streets.js          Streets + bypasses   - Andrei Nacaya
  routes/reports.js          Flood reports        - Andrei Nacaya
  routes/advisories.js       Advisories           - Denz Macasero
  routes/assistanceRequests.js  Assistance requests - Denz Macasero
  floodStatus.js             computes a street's flood status
  auth.js                    JWT, password hashing, auth middleware
  validate.js                request validation
  views.js                   record -> response shape
  db.js, seed.js             data store and first-run data
test/                        automated tests
```

## Tests

```bash
npm test
```

35 tests cover every route and the business rules above. Each response is also checked against the
schemas in the OpenAPI file (required fields, types, enums, documented status codes), so the code and the
spec cannot silently drift apart. The tests use an in-memory database and leave no files behind.

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `JWT_SECRET` | a built-in dev value | Secret used to sign tokens. **Set your own.** |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | `admin@floodflow.example` / `Admin12345!` | First admin account (only used when the database is empty) |
| `SEED_SAMPLE` | on | Set to `false` to skip the sample area and streets |
| `DB_FILE` | `data/db.json` | Where data is saved. Empty (`DB_FILE=`) means memory only |

## Notes and decisions

- **Storage** is a JSON file (`data/db.json`, ignored by git) so the project needs no database server.
  Delete the file to start fresh. For a larger deployment, the PostgreSQL plan from the proposal would replace
  `src/db.js`.
- **No extra packages.** JWT signing and password hashing (scrypt) use Node's built-in `crypto`, and CORS
  is a few lines in `app.js`, so the only dependencies are `express`, `swagger-ui-express` and `yamljs`.
- **Where the spec was open to interpretation:**
  - An `{id}` that is not a positive integer returns **404**, because the spec documents no 400 for those routes.
  - Sending a field the schema does not define (for example `flood_status` on a street, or `status` on an
    assistance request edit) returns **400**.
  - Assistance statuses must go one step at a time (open to resolved directly is a 409).
  - `connected_street_ids` must point to streets that already exist, so create the streets first and link them
    with `PATCH /streets/{id}`.
  - Commuters get 404 for an inactive coverage area or street, the same as if it did not exist.
- This API is not a replacement for emergency hotlines.
