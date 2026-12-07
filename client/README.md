# LedgerLoop React frontend patch

This patch replaces the default Vite React starter UI with the first connected LedgerLoop application experience.

## Included

- Responsive dashboard and workspace shell
- Login and registration wired to the existing JWT auth endpoints
- Session-scoped token handling (cleared when the browser session ends)
- Protected and guest-only routes
- Group list, group creation, group detail and add-member flow
- Expense creation with equal, percentage (basis points), and custom paise splits
- Group balances and settlement suggestions
- Payment-recording flow for the authenticated debtor
- Expense and settlement activity lists
- Loading, validation, empty, error and toast states
- Vite `/api` development proxy to `http://localhost:5000`

## Assumptions about the current backend

The frontend calls these existing endpoints:

- `POST /api/v1/auth/register`
- `POST /api/v1/auth/login`
- `GET /api/v1/auth/me`
- `GET, POST /api/v1/groups`
- `GET /api/v1/groups/:groupId`
- `POST /api/v1/groups/:groupId/members` with `{ email }`
- `GET, POST /api/v1/groups/:groupId/expenses`
- `GET /api/v1/groups/:groupId/balances`
- `GET /api/v1/groups/:groupId/settlements/suggestions`
- `GET, POST /api/v1/groups/:groupId/settlements`

Expense and settlement creation includes an `Idempotency-Key` header. Expense amounts and splits are sent in integer paise.

The settlement UI only lets the logged-in debtor record a suggested settlement. It explicitly tells the user this records a payment in LedgerLoop and does not transfer money.

## Apply to the existing Vite project

1. Stop Vite with `Ctrl+C`.
2. Back up your current `client/src` folder.
3. Copy this patch's `src` folder into `C:\LedgerLoop\client\src`, replacing the default starter files and merging folders.
4. Copy `vite.config.js` to `C:\LedgerLoop\client\vite.config.js`, replacing the current config. It retains React and Tailwind plugins and adds an `/api` proxy to the Express server.
5. Replace `C:\LedgerLoop\client\index.html` with this patch's `index.html`.
6. Optionally copy `.env.example` to `.env`. The default API base URL is `/api/v1`, so the Vite proxy is used in local development.
7. Confirm the client dependencies exist:

```powershell
npm install axios react-router-dom recharts lucide-react
npm install -D tailwindcss @tailwindcss/vite
```

8. Start the backend in one terminal:

```powershell
cd C:\LedgerLoop\server
npm run dev
```

9. Start the frontend in another terminal:

```powershell
cd C:\LedgerLoop\client
npm run dev
```

Open `http://localhost:5173`.

## Notes / security boundaries

- The backend currently issues bearer JWTs and does not expose refresh-token or HttpOnly-cookie auth. This frontend stores the access token in `sessionStorage`, which is cleared when the tab's session ends. It is still accessible to JavaScript and therefore is not a substitute for HttpOnly, Secure, SameSite cookies in a higher-assurance production deployment.
- For production deployment, build with Node `^20.19` or `>=22.12`. Set `VITE_API_BASE_URL` to the HTTPS API URL ending in `/api/v1`, configure the backend `CLIENT_ORIGIN` to the exact deployed frontend origin, and configure `APP_BASE_URL` to that frontend's HTTPS origin for verification, reset, and invitation links. Never expose backend secrets in frontend environment variables.
- Set the backend's `NODE_ENV=production`, `MONGODB_URI`, a unique `JWT_SECRET` of at least 32 characters, and `SMTP_USER`/`SMTP_PASS`. Registration verification and password-reset links depend on SMTP delivery. See `server/.env.example` for the full variable list.
- Use a MongoDB replica set (MongoDB Atlas supports this); the financial write flows rely on database transactions and will not run on a standalone MongoDB server.
- If the API is behind one trusted reverse proxy, set `TRUST_PROXY=1` so the server applies its rate limits per client IP; leave it unset when the API is directly exposed.
- API rate limits use in-memory storage. For multiple API instances, configure a shared rate-limit store before scaling horizontally.
- Configure the frontend host to serve `client/dist` and rewrite app routes to `index.html` so direct visits to paths such as `/reset-password` work. Keep the API host on HTTPS and allow the frontend origin in `CLIENT_ORIGIN`.
- The dashboard's group-spend chart uses the latest 100 expenses returned per group. A dedicated aggregate analytics endpoint with server-side date filters should be added before relying on this chart for large groups.
- Email invitations and budget alerts also use the configured SMTP account. Delivery failures are logged without rolling back the corresponding in-app records.
- Receipt upload, profile settings, and export are not implemented.
