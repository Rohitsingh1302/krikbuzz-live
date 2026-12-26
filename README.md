# Krikbuzz Live

A real-time cricket match platform built with React, Vite, Node.js, and Express.

> **Current status:** Phase 6 — the React frontend connects to the existing authentication, live match, prediction, leaderboard, chat, commentary, and Ask Match APIs.

## Project Structure

```text
krikbuzz/
├── client/          # React + Vite frontend
├── server/          # Node.js + Express backend
│   ├── server.js    # Main Express server entry point
│   └── package.json
├── .env.example     # Environment variable template
├── .gitignore       # Files excluded from Git
└── README.md
```

## Prerequisites

- [Node.js](https://nodejs.org/) (v18 or later recommended)
- `npm` (included with Node.js)

## Environment Setup

1. Copy `.env.example` to `.env` in the root folder (`krikbuzz/`):
   - **PowerShell (Windows):**
     ```powershell
     Copy-Item .env.example .env
     ```
   - **macOS / Linux:**
     ```bash
     cp .env.example .env
     ```
2. Update the values in `.env` as needed (do not commit `.env` to Git).

If `.env` is not created yet, the backend defaults to port `5000`.

## Running the Backend

Open a terminal in the `server/` directory:

```bash
cd server
```

- **Development mode (auto-restarts on file changes with nodemon):**
  ```bash
  npm run dev
  ```
- **Production / standard mode:**
  ```bash
  npm start
  ```

Verify the server is running by opening or requesting:

```text
http://localhost:5000/api/health
```

Expected response (`200 OK`):

```json
{
  "status": "ok"
}
```

## Running the Frontend

Open a separate terminal in the `client/` directory:

```bash
cd client
npm run dev
```

Vite will print the local URL (typically `http://localhost:5173`) where you can view the React app.
The client uses `http://localhost:5000` for the backend by default. To use a different backend,
set `VITE_API_BASE_URL` in the client process environment before running Vite. The frontend
uses the same base URL for REST requests and its authenticated `/ws` connection.

See [client/README.md](client/README.md) for frontend details and build commands.

## Phase 5 — Fan Chat and Match AI

Configure `GEMINI_API_KEY` in the project-root `.env` file to enable asynchronous ball
commentary. Do not commit the key. Chat delivery does not call Gemini: authenticated fans'
messages are validated, persisted in MongoDB, and then broadcast to the matching WebSocket
room. Gemini outages, rate limits, and timeouts therefore do not interrupt chat.
Commentary failures are reported per ball without interrupting score persistence or live
delivery.

Gemini requests share one server-process scheduler. It allows at most 10 requests in any
rolling 60-second window, with commentary limited to 8 requests and one active commentary
request at a time. Persisted deliveries are collected for up to 8 seconds and batched
(up to four balls per request); each response is matched by sequence number, and
queue/provider failures emit `commentary_unavailable` for affected balls.

A Gemini HTTP 429 opens a server-process commentary quota circuit. Its cooldown defaults to
24 hours and can be configured with `GEMINI_QUOTA_COOLDOWN_MS` (milliseconds) in the backend
process environment. Admins can inspect the cooldown with `GET /api/admin/ai/commentary/quota`
and reset it after quota recovery with `POST /api/admin/ai/commentary/quota/reset`; both
endpoints require authentication and the admin role. The circuit pauses Gemini requests only;
ball persistence and live delivery continue.

Chat protects against abusive payloads and automated flooding while allowing sustained
conversation. The default is 60 messages per user per 10 seconds and at most four identical
messages per window. Configure `CHAT_RATE_WINDOW_MS`, `CHAT_MAX_MESSAGES_PER_WINDOW`, and
`CHAT_MAX_IDENTICAL_MESSAGES_PER_WINDOW` in the backend process environment to adjust
these thresholds. The browser sends an idempotency key so retrying an accepted message
does not persist or broadcast it twice. New WebSocket subscriptions receive the latest
100 messages; reconnecting clients pass their last message ID and timestamp to replay
missed messages in chronological order.

To opt in to live Gemini checks from the `server/` directory, run:

```powershell
$env:RUN_GEMINI_INTEGRATION = '1'
node --test tests/gemini.integration.test.js
```

These tests use the key from the root `.env` and consume Gemini API quota.

- `POST /api/matches/:id/chat` — authenticated fans submit `{ "text": "...",
  "clientMessageId": "..." }` (the idempotency key is optional for existing clients).
  Saved messages are broadcast as WebSocket `chat_message` events and replayed from
  MongoDB when fans reconnect.
- `POST /api/matches/:id/ask` — submit `{ "question": "..." }`. Answers are derived
  from stored match and ball records; unsupported or unavailable facts are reported
  as unavailable rather than guessed.
- WebSocket `commentary` events contain the match, innings, sequence number, and
  generated line for a persisted ball. Existing `ball` and `leaderboard_update`
  events are unchanged. A `commentary_unavailable` event identifies a ball whose
  commentary could not be generated.
