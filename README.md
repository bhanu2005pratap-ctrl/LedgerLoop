# LedgerLoop

LedgerLoop is a shared-expense and personal-budget app. It includes a React client and an Express API backed by MongoDB.

## Features

- Create groups, invite members, and track group activity.
- Record expenses with equal, percentage, or custom splits.
- Track non-group expenses in separate participant ledgers.
- View balances, settlement suggestions, and recorded payment history. A recorded settlement does not move money.
- Set monthly budgets and review analytics.
- Use email verification, password reset, invitations, and budget notifications.
- Admin overview and user directory.

## Project layout

```text
client/   React 19, Vite, React Router, Tailwind CSS
server/   Express API, Mongoose models, API tests
```

The client and server have separate `package.json` and lock files. Run package commands from the matching directory.

## Requirements

- Node.js `^20.19` or `>=22.12` (the client uses Vite 8).
- MongoDB configured as a replica set. Financial operations use database transactions; a standalone MongoDB server is not sufficient.
- SMTP credentials to deliver verification and password-reset email.

MongoDB Atlas is a convenient replica-set option. For local MongoDB, configure a replica set before using transaction-based flows.

## Local development

1. Install dependencies and create local environment files:

   ```sh
   cd server
   npm ci
   cp .env.example .env
   ```

   In a second terminal:

   ```sh
   cd client
   npm ci
   cp .env.example .env
   ```

   On PowerShell, use `Copy-Item .env.example .env` instead of `cp` if needed.

2. In `server/.env`, configure `MONGODB_URI`, `JWT_SECRET` (at least 32 characters), and SMTP settings. The example uses local URLs; use a replica-set MongoDB connection string. Never commit `.env` files.

3. Start the API:

   ```sh
   cd server
   npm run dev
   ```

4. Start the client in another terminal:

   ```sh
   cd client
   npm run dev
   ```

   Open `http://localhost:5173`. Vite proxies `/api` to the local API at `http://localhost:5000`.

## Checks

Run the API tests:

```sh
cd server
npm test
```

Build and lint the client:

```sh
cd client
npm run build
npm run lint
```

