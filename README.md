# GHOSTCHAIN

GHOSTCHAIN is a coded-storage simulator demonstrating Reed–Solomon recovery, KZG data availability sampling, adaptive replication, and commit–reveal storage audits.

## Run the project

Use Node 22.12 or newer.

```sh
npm ci
npm run dev
npm run check
npm test
npm run build
```

The browser simulator works without a backend, RPC endpoint, wallet, or account. A same-origin Node.js backend is included for AI assistance and deployment health checks. See [BACKEND.md](BACKEND.md) for local AI configuration and Vercel deployment instructions. Keep AI provider keys in server environment variables; never expose them in client-side `VITE_` variables.

## Explore the demo

1. In Network, set **Fault injection** to 0% and produce a block. Check the 6 MiB block, 128×128 square, and byte-exact recovery.
2. Open **Light client** and wait for WASM to initialize. Run a 16-cell session and then **Test tampered cell**.
3. Return to Network and increase fault injection, withholding, and latency to see the adaptive replication controller respond.
4. Run an audit and expand a slashed event. Open **Benchmarks** and compare experiment profiles.

## Architecture

| Path | Responsibility |
| --- | --- |
| `api/` | Vercel Node.js API functions (`/api/assist` and `/api/health`) |
| `apps/web/assist.ts` | Server-side AI proxy; provider secrets remain on the server |
| `packages/core/src/` | Erasure coding, commitments, sampling, simulation, and audits |
| `apps/web/src/` | React UI, network Worker, and independent WASM verifier Worker |
| `scripts/` | Fixture producer, benchmark configuration, and reproducible sweep |

See [BACKEND.md](BACKEND.md) for backend setup and deployment. Use `npm run experiment` to regenerate the seeded benchmark sweep, and `npm run zk:verify` to verify the bundled Groth16 proof.
