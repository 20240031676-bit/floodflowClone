# FloodFlow CDO

FloodFlow CDO is a community-based flood reporting website and API for Cagayan de Oro City. It provides flood reports, street monitoring, advisories, alternative routes, assistance requests, and notifications.

**Live website:** https://floodflow-cdo.onrender.com

## Requirements

- Node.js 22.13.0 or later
- npm
- Internet access for maps and routing

## Local Setup

```sh
git clone https://github.com/20240031676-bit/floodflowClone.git
cd floodflowClone
npm install
npm start
```

Open http://localhost:3000.

For development with automatic server restarts:

```sh
npm run dev
```

## Database

The application uses SQLite. The database is automatically created at `data/floodflow.sqlite` on first run. Keep the `data` directory writable.

The database stores users, streets, reports, requests, advisories, notifications, and coverage areas. Legacy JSON snapshot tables are migrated automatically. Database files are ignored by Git.

See [Database documentation](docs/database.md) for the table structure, migration, and backup instructions.

MongoDB is part of the academic project documentation and is not integrated into the hosted application.

## Administrator Setup

Configure your own administrator credentials before starting the application. Use a unique password of 16–72 characters.

Example for PowerShell:

```powershell
$env:ADMIN_EMAIL = "admin@example.com"
$env:ADMIN_PASSWORD = Read-Host "Enter administrator password" -MaskInput
$env:DISABLE_DEMO_ACCOUNTS = "true"
$env:DISABLE_PASSWORD_RECOVERY = "true"
npm start
```

Use your configured credentials to sign in. Do not use seeded demo accounts in production. The managed administrator password is synchronized at startup and must be changed through environment settings rather than the application.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Server port |
| `FLOODFLOW_DB_PATH` | `data/floodflow.sqlite` | SQLite database location |
| `DISABLE_DEMO_ACCOUNTS` | unset | Set to `true` to remove seeded demo accounts |
| `DISABLE_PASSWORD_RECOVERY` | unset | Set to `true` to disable unauthenticated password resets |
| `ADMIN_EMAIL` | unset | Managed administrator email |
| `ADMIN_PASSWORD` | unset | Private administrator password (16–72 characters) |

Example for Linux or macOS:

```sh
PORT=8080 FLOODFLOW_DB_PATH=./data/dev.sqlite npm start
```

Open http://localhost:8080.

## API and Testing

- API documentation: http://localhost:3000/api-docs/
- Run automated tests:

```sh
npm test
```

Maps use OpenStreetMap through the server with a direct tile fallback. Directions use OSRM. Both require internet access. Location sharing requires browser permission.

## Deployment on Render

1. Connect the repository to a Render Blueprint using [render.yaml](render.yaml).
2. Use the `frontend` branch.
3. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` privately in the Render Environment settings.
4. Ensure `DISABLE_DEMO_ACCOUNTS` and `DISABLE_PASSWORD_RECOVERY` are set to `true`.
5. Deploy and wait until the service is Live.
6. Sign in using your configured administrator credentials.

Render uses `npm ci` to install dependencies and `npm start` to start the application. Pushes to `frontend` trigger deployments.

To reset the hosted administrator password, update `ADMIN_PASSWORD` in Render, save the change, wait for deployment, and sign in with the new password.

The free Render service uses temporary storage. SQLite data may be lost during restarts or deployments. Use persistent storage and regular backups before relying on real accounts or reports.

## Security

- Never commit passwords, API keys, environment secrets, or private database files.
- Keep administrator credentials private and rotate any exposed passwords.
- Disable demo accounts and unauthenticated password recovery in production.
- Use HTTPS and keep dependencies updated.
- Avoid sharing private user information or real assistance-request data in screenshots and test records.

## Project Deliverables

- [Project write-up](deliverables/FloodFlow_CDO_Project_Writeup.docx)
- [Presentation](deliverables/FloodFlow_CDO_Project_Presentation.pptx)

Before submission, complete the instructor, date, member-profile, and schedule details. Replace MongoDB screenshot placeholders with genuine evidence and update the Word table of contents.

## Street Data

The Cagayan de Oro street catalog is derived from OpenStreetMap. See [Street data documentation](data/README.md) for attribution, sources, and regeneration instructions.

## Disclaimer

FloodFlow CDO is an academic prototype. Community reports and suggested routes may be inaccurate or outdated. The website does not guarantee road safety or replace official emergency services and advisories.
