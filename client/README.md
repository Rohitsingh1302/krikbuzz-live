# Krikbuzz Live frontend

The React + Vite client connects to the existing Express API. It loads the `demo`
match automatically after sign-in and uses the logged-in account's server-provided
role to show fan features or admin simulation controls.

## Run locally

Start the backend from `server/`:

```powershell
npm.cmd run dev
```

In another terminal, start the frontend from `client/`:

```powershell
npm.cmd run dev
```

Open the Vite URL shown in the terminal, normally `http://localhost:5173`.
The default API base is `http://localhost:5000`. To use another backend, set
`VITE_API_BASE_URL` before starting Vite. The WebSocket endpoint is derived from
the same URL.

## Production build

```powershell
npm.cmd run build
```

The frontend includes account signup/sign-in, live score and ball feed with socket
replay, over predictions, leaderboard, fan chat with WebSocket delivery and reconnect
replay, event commentary, Ask the Match, and server-authorized admin controls. Gemini
availability is controlled by the backend; an unavailable commentary event does not
affect the live score or fan chat.
