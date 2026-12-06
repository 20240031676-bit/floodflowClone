# FloodFlow CDO

Community flood reporting website and API for Cagayan de Oro.

## Requirements

- Node.js 22.13.0 or later
- npm (included with Node.js)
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

3. Start the website:

   ```sh
   npm start
   ```

4. Open [http://localhost:3000](http://localhost:3000) in a browser.

For development with automatic server restarts when files change, run `npm run dev`.

The server creates its SQLite database automatically at `data/floodflow.sqlite` on first run. Keep the `data` directory writable. Database files are ignored by Git.

## Development accounts

Local development databases include seeded demo accounts for testing. The Render deployment disables and removes those accounts at startup. The configured administrator's password is managed by `ADMIN_PASSWORD` in the service's Environment settings; changing that secret and deploying rotates the existing administrator password. Use a unique password of 16–72 characters; do not put it in source control or chat. Public password recovery is disabled because it does not verify email ownership.

## Configuration

Runtime settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the site and API |
| `FLOODFLOW_DB_PATH` | `data/floodflow.sqlite` | Location of the SQLite database |
| `DISABLE_DEMO_ACCOUNTS` | unset | Set to `true` to remove seeded development accounts |
| `DISABLE_PASSWORD_RECOVERY` | unset | Set to `true` to disable unauthenticated password resets |
| `ADMIN_EMAIL` | unset | Email for the managed administrator account |
| `ADMIN_PASSWORD` | unset | Managed administrator password; changing it and deploying rotates the password |

Example on Linux or macOS:

```sh
PORT=8080 FLOODFLOW_DB_PATH=./data/dev.sqlite npm start
```

Then open `http://localhost:8080`.

## API documentation and tests

- API documentation: [http://localhost:3000/api-docs/](http://localhost:3000/api-docs/)
- Run the automated tests:

  ```sh
  npm test
  ```

The map uses OpenStreetMap tiles through the server, with a direct OpenStreetMap tile fallback if the proxy fails. Directions use the OSRM routing service; both require internet access. Location sharing also requires browser location permission.

## Deploy to Render

The included [render.yaml](render.yaml) defines a free Render web service from the `frontend` branch. Sign in to Render, create a new Blueprint, and connect this repository. Render will install dependencies with `npm ci` and start the app with `npm start`.

The free service uses an ephemeral filesystem, so SQLite data can be lost when the service restarts or deploys. Use persistent storage before relying on it for real reports or accounts.

## Street data

The included Cagayan de Oro street catalog is derived from OpenStreetMap. See [data/README.md](data/README.md) for its source, attribution, and regeneration instructions.
