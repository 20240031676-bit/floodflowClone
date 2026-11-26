# FloodFlowWorkProgress

Working site and activation guide for FloodFlow CDO. The runnable application source is maintained in [DannRoa/FloodFlowCDO](https://github.com/DannRoa/FloodFlowCDO); this repository currently contains the project README.

## Requirements

- Node.js 22.13.0 or later
- npm (included with Node.js)
- Internet access for OpenStreetMap map tiles and external routing services

## Run locally

1. Clone the application source repository and open its folder:

   ```sh
   git clone https://github.com/DannRoa/FloodFlowCDO.git
   cd FloodFlowCDO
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

The server creates its SQLite database automatically at `data/floodflow.sqlite` on first run. Keep the `data` directory writable. Database files are ignored by Git.

## Demo accounts

On a new database, the seeded accounts are:

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@floodflow.local` | `admin1234` |
| Civilian | `commuter@floodflow.local` | `commuter1234` |

You can also use the demo buttons on the sign-in page. Existing database data takes precedence over the seed accounts, so these credentials may not work if the database has already been initialized or changed.

## Configuration

Both settings are optional:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port for the site and API |
| `FLOODFLOW_DB_PATH` | `data/floodflow.sqlite` | Location of the SQLite database |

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

The map uses OpenStreetMap tiles, with an alternate basemap if the primary tiles fail. Directions use the OSRM routing service; both require internet access. Location sharing also requires browser location permission.

## Deployment note

`npm start` runs the application server; it does not publish the site to GitHub Pages. Deploy the Node.js server to a host that supports Node.js 22.13+ and persistent writable storage for SQLite. Configure `PORT` and `FLOODFLOW_DB_PATH` as needed. Do not expose the demo accounts or the current password-recovery flow to the public internet without replacing them with secure production authentication and verified recovery.

## Street data

The included Cagayan de Oro street catalog is derived from OpenStreetMap. See [data/README.md](data/README.md) for its source, attribution, and regeneration instructions.
