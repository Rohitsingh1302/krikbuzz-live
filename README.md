# Krikbuzz Live

A real-time cricket match platform built with React, Vite, Node.js, and Express.

> **Current status:** Milestone 1 (Backend Foundation) — basic Express server with CORS, JSON parsing, environment variable support, and a `/api/health` endpoint. Authentication, MongoDB, WebSockets, and AI features are planned for upcoming milestones.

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
  "status": "ok",
  "message": "Krikbuzz Live backend is running!"
}
```

## Running the Frontend

Open a separate terminal in the `client/` directory:

```bash
cd client
npm run dev
```

Vite will print the local URL (typically `http://localhost:5173`) where you can view the React app.

## Phase 5 — Fan Chat and Match AI

Configure `GEMINI_API_KEY` in the project-root `.env` file to enable AI chat moderation
and asynchronous ball commentary. Do not commit the key. If it is missing, chat returns
HTTP 503 rather than accepting an unmoderated message; commentary failures are logged
and reported per ball without interrupting ball persistence or live delivery. Gemini
requests are concurrency-limited and transient provider/network failures receive at
most two short retries.

To opt in to live Gemini checks from the `server/` directory, run:

```powershell
$env:RUN_GEMINI_INTEGRATION = '1'
node --test tests/gemini.integration.test.js
```

These tests use the key from the root `.env` and consume Gemini API quota.

- `POST /api/matches/:id/chat` — authenticated fans submit `{ "text": "..." }`.
  Accepted messages are stored and broadcast as WebSocket `chat_message` events.
- `POST /api/matches/:id/ask` — submit `{ "question": "..." }`. Answers are derived
  from stored match and ball records; unsupported or unavailable facts are reported
  as unavailable rather than guessed.
- WebSocket `commentary` events contain the match, innings, sequence number, and
  generated line for a persisted ball. Existing `ball` and `leaderboard_update`
  events are unchanged. A `commentary_unavailable` event identifies a ball whose
  commentary could not be generated.
