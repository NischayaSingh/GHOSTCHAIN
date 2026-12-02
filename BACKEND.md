# GHOSTCHAIN backend

GHOSTCHAIN provides same-origin Node.js API functions alongside the Vite app:

- `GET /api/health` returns a readiness response.
- `POST /api/assist` exposes the existing AI explain/generate service. Provider credentials remain server-side.

## Local development

Run `npm ci` and `npm run dev` as usual. Vite serves `/api/assist` locally. Set `GEMINI_API_KEY`, `OPENAI_API_KEY`, or `GROQ_API_KEY` in your local environment; optionally choose a provider with `GHOSTCHAIN_AI_PROVIDER=gemini|openai|groq`.

## Deploy on Vercel

Deploy the repository using the existing `vercel.json` settings. Vercel discovers functions in `api/` alongside the Vite static output. Configure the provider key in **Settings → Environment Variables** and set `GHOSTCHAIN_ALLOW_REMOTE_AI=true` to enable AI requests from remote browsers. Optionally configure a provider or model. Redeploy after changing environment variables.

The AI endpoint keeps the local-only default. When remote access is enabled, it requires a same-origin `Origin` header matching the request host. This blocks cross-origin browser requests but is not a substitute for authentication or durable rate limiting; for a public deployment, use Vercel Firewall/rate limiting or put the endpoint behind authenticated access. Never expose provider credentials using `VITE_` variables.

## Verify

```sh
npm test
npm run check
npm run build
```
