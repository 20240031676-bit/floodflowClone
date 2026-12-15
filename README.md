# FloodFlow CDO

Community flood reporting website and API for Cagayan de Oro. The live prototype
is available at [floodflow-cdo.onrender.com](https://floodflow-cdo.onrender.com).

## Project deliverables

- [Project write-up](deliverables/FloodFlow_CDO_Project_Writeup.docx)
- [Presentation](deliverables/FloodFlow_CDO_Project_Presentation.pptx)

The write-up is a draft for the course submission. Complete its instructor, date,
member-profile, and schedule details, replace the MongoDB screenshot placeholders
with genuine evidence, and update the table of contents in Word before submitting.

## Requirements

- Node.js 22.13.0 or later
- npm (included with Node.js)
- A MongoDB Atlas (or other MongoDB) connection string in `MONGODB_URI`
- Internet access for OpenStreetMap map tiles and external routing services

## Run locally

1. Clone this repository and open its folder:

   ```sh
   git clone https://github.com/20240031676-bit/floodflowClone.git
   cd floodflowClone
   ```

2. Install dependencies:

   ```sh
   npm install
   ```

3. Create a `.env` file with at least:

   ```env
   MONGODB_URI=mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/floodflow
   ```

   Copy the URI from Atlas → Connect → Drivers (Node.js). Do not commit `.env`.

4. Start the website:

   ```sh
   npm start
   ```

5. Open [http://localhost:3000](http://localhost:3000) in a browser.

For development with automatic server restarts when files change, run `npm run dev`.

FloodFlow stores users, streets, reports, requests, advisories, notifications,
coverage areas, and photos in MongoDB collections. See the
[database layout and migration notes](docs/database.md) for the collection map,
indexes, and SQLite → MongoDB import script.

New signups must verify their email before signing in. Verification links expire
after 24 hours; configure the Brevo settings below to send them.

### Local administrator login

For local development only, a new database includes a seeded administrator:

- Email: `admin@floodflow.local`
- Password: `admin1234`

These demo credentials are not used by the hosted site. To configure a separate
local administrator, set both `ADMIN_EMAIL` and `ADMIN_PASSWORD` before starting
the server. The password must be 16–72 characters. For example, in PowerShell:

```powershell
$env:ADMIN_EMAIL = "admin@floodflow.mark"
$env:ADMIN_PASSWORD = "ADMIN1234isthePassword"
npm start
```

Do not commit a real password or paste it into chat. When `DISABLE_DEMO_ACCOUNTS`
is set to `true`, the seeded local demo accounts are removed.

## Hosted administrator login

The Render service is configured with this administrator email:
`admin@floodflow.mark`. Its password is managed privately in Render as the
`ADMIN_PASSWORD` environment secret; it is intentionally not stored in this
repository or documented here.

To set or reset the hosted admin password:

1. Open the `floodflow-cdo` web service in the Render dashboard.
2. Go to **Environment** and set `ADMIN_PASSWORD` to a unique password of
   16–72 characters.
3. Save the change and wait for the deployment to finish and show **Live**.
4. Sign in at [floodflow-cdo.onrender.com](https://floodflow-cdo.onrender.com)
   using `admin@floodflow.mark` and the password you just configured.

The application synchronizes the configured password when it starts. Password
recovery and changing the managed admin password inside the app are disabled;
change the Render secret instead. Render also disables and removes seeded demo
accounts at startup.

## Configuration

Runtime settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the site and API |
| `MONGODB_URI` | unset (required) | MongoDB connection string; keep it secret |
| `FLOODFLOW_DB_PATH` | `data/floodflow.sqlite` | SQLite file used only by `npm run migrate:mongo` |
| `DISABLE_DEMO_ACCOUNTS` | unset | Set to `true` to remove seeded development accounts |
| `DISABLE_PASSWORD_RECOVERY` | unset | Set to `true` to disable unauthenticated password resets |
| `ADMIN_EMAIL` | unset | Email for the managed administrator account; Render sets `admin@floodflow.mark` |
| `ADMIN_PASSWORD` | unset | Managed administrator password; set it as a secret, 16–72 characters |
| `BREVO_API_KEY` | unset | Brevo API key used to send account-verification and recovery emails; keep it secret |
| `BREVO_SENDER_EMAIL` | unset | Verified sender address configured in Brevo |
| `BREVO_SENDER_NAME` | `FloodFlow CDO` | Display name for outgoing email |
| `APP_BASE_URL` | request host | Public site origin used to construct verification links |

Example on Linux or macOS:

```sh
PORT=8080 MONGODB_URI="mongodb+srv://USER:PASSWORD@CLUSTER.mongodb.net/floodflow" npm start
```

Then open `http://localhost:8080`.

To import an existing SQLite database into MongoDB:

```sh
npm run migrate:mongo:dry-run
npm run migrate:mongo
npm run migrate:mongo:verify
```

## API documentation and tests

- API documentation: [http://localhost:3000/api-docs/](http://localhost:3000/api-docs/)
- [OpenAPI YAML contract](docs/ITCC14API_MojoGojo_Final.yaml)
- [Interactive API reference (HTML)](docs/ITCC14API_MojoGojo_Final.html)
- [API reference (PDF)](docs/ITCC14API_MojoGojo_Final.pdf)
- Run the automated tests:

  ```sh
  npm test
  ```

The map uses OpenStreetMap tiles through the server, with a direct OpenStreetMap tile fallback if the proxy fails. Directions use the OSRM routing service; both require internet access. Location sharing also requires browser location permission.

## Deploy to Render

The included [render.yaml](render.yaml) defines a free Render web service from the
`frontend` branch. Connect the repository
[`20240031676-bit/floodflowClone`](https://github.com/20240031676-bit/floodflowClone)
to a Render Blueprint. Render installs dependencies with `npm ci` and starts the
app with `npm start`. In the service **Environment** settings, set secret values
for `MONGODB_URI` and `ADMIN_PASSWORD` (declared with `sync: false` in the
blueprint). Pushes to `frontend` trigger deployments.

Application data lives in MongoDB Atlas, so Render's ephemeral disk is not used
as the primary database.

## Street data

The included Cagayan de Oro street catalog is derived from OpenStreetMap. See [data/README.md](data/README.md) for its source, attribution, and regeneration instructions.
