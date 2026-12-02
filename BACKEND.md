# GHOSTCHAIN backend

GHOSTCHAIN includes a standalone Node.js backend (`@ghostchain/api` in `apps/api/`) that runs alongside Vite during development, serves the built frontend in production (`npm run build && npm start`), and exposes Vercel Node.js functions under `api/`.

## Endpoints

### Health, protocol & benchmarks
- `GET /api/health` — Readiness, KZG engine status, persistence mode (`disk` or `memory`), active session count, and AI provider configuration status.
- `GET /api/protocol` — Protocol constants (`K`, `WIDTH`, `CELLS`, `BLOCK_BYTES`, `NODE_COUNT`, `DEMO_BLOCKS`, `DEFAULT_CONTROLS`).
- `GET /api/benchmarks?profile=&strategy=` — Benchmark sweep rows from `apps/web/public/results/sweep.json`.

### Persistent simulation sessions
- `GET /api/sim/sessions` — List persisted simulation sessions.
- `POST /api/sim/sessions` — Create a simulation session (`{ id?, seed?, controls? }`) and execute round 1.
- `GET /api/sim/sessions/:id` — Fetch a persisted session snapshot, audit ledger, and round history.
- `DELETE /api/sim/sessions/:id` — Delete a simulation session.
- `POST /api/sim/sessions/:id/tick` — Advance one network round with `{ controls? }`.
- `POST /api/sim/sessions/:id/publish` — Advance height with either the next demo block or a custom payload (`{ text? | payloadBase64?, controls? }`), generating Reed–Solomon shards and BLS12-381 KZG commitments/proofs server-side via `@crate-crypto/node-eth-kzg`.
- `POST /api/sim/sessions/:id/audit` — Run a commit–reveal storage audit and persist updated balances.
- `POST /api/sim/sessions/:id/reset` — Reset a session to `{ seed?, controls? }`.
- `POST /api/sim/sessions/:id/openings` — Fetch serialized KZG cell openings (`{ indices, fixture? }`).
- `POST /api/sim/sessions/:id/sample` — Run a Light Client DAS sampling + server-side KZG verification session (`{ count?, rounds?, tamper? }`).

### Verification & AI
- `POST /api/verify/kzg` — Verify a batch of serialized KZG cell openings (`{ commitments, openings }`).
- `POST /api/verify/zk` — Verify a Groth16 membership proof with `snarkjs` (`{ verificationKey?, publicSignals?, proof?, tamper? }`).
- `POST /api/assist` — Server-side AI proxy (`gemini`, `openai`, `groq`). Credentials remain server-side.

## Local development

Run `npm ci` and `npm run dev` to start Vite with the full `/api/*` backend middleware mounted, or run the standalone Node server directly:

```sh
npm run build
npm start
```

During development with auto-reload on backend edits:

```sh
npm run server:dev
```

In the web UI's **Network** footer, switch **Execution engine** from `Browser worker` to `Backend API` to run simulations and DAS verification against the Node.js backend with disk persistence.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` / `GHOSTCHAIN_PORT` | `3001` | Port for standalone server (`npm start` / `npm run server`) |
| `GHOSTCHAIN_HOST` | `0.0.0.0` | Bind host for standalone server |
| `GHOSTCHAIN_DATA_DIR` | `.ghostchain-data` | Directory for persisted sessions and custom block proof books |
| `GHOSTCHAIN_AI_PROVIDER` | auto | `gemini`, `openai`, or `groq` |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` / `GROQ_API_KEY` | — | Server-side AI provider secret (never expose via `VITE_`) |
| `GHOSTCHAIN_ALLOW_REMOTE_AI` | `false` | Set `true` to allow non-loopback callers on `/api/assist` (enforces same-origin `Origin`) |
| `GHOSTCHAIN_RATE_LIMIT_WINDOW_MS` | `60000` | Sliding rate-limit window in milliseconds |
| `GHOSTCHAIN_RATE_LIMIT_MAX` | `60` | Max rate-limited requests per IP per window |
| `GHOSTCHAIN_LOG_LEVEL` | `info` | `silent`, `info`, or `debug` |

## Deploy on Vercel

Deploy using `vercel.json`. Vercel discovers `api/health.ts`, `api/assist.ts`, and `api/[...slug].ts` alongside the Vite static output. Configure AI provider keys and `GHOSTCHAIN_ALLOW_REMOTE_AI=true` in Vercel Environment Variables if remote AI access is desired. Note that serverless filesystems outside `/tmp` are read-only, so `api/[...slug].ts` stores ephemeral session state in `/tmp/ghostchain-data` when running on Vercel.

## Verify

```sh
npm run check
npm test
npm run build
```
