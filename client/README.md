# LedgerLoop client

The React/Vite frontend for LedgerLoop. For project setup and production deployment, see the [root README](../README.md).

## Commands

```sh
npm ci
npm run dev
```

Vite serves the app at `http://localhost:5173` and proxies `/api` to the local Express server at `http://localhost:5000`.

Set `VITE_API_BASE_URL` in the client environment to change the API base URL. For production builds, use the full HTTPS API URL ending in `/api/v1`.

```sh
npm run build
npm run lint
```

The production files are generated in `dist/`. Hosts need to serve `index.html` for client-side routes.
