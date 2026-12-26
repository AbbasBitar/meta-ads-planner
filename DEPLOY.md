# Deployment notes

The app is a fully static frontend. It generates a campaign analysis prompt in the browser; the user pastes it into ChatGPT manually. There are no server-side components, no API calls, and no secrets in the repository.

## Local validation

    npm.cmd test
    npm.cmd run build

The build output is `dist/`. GitHub Actions runs the tests and build on changes to `main` and pull requests targeting `main`.

## Deploying

Any static host works. Serve the contents of `dist/` with the root route pointing at `dist/index.html`. No environment variables, bindings, or build step are required on the host.

## Phase 2: Isolated Cloudflare Worker (`meta-ads-planner-api`)

`wrangler.jsonc` deploys an isolated Worker (`meta-ads-planner-api`) that serves the static `dist/` frontend alongside `/api/health`, `/api/plan`, and `/api/daily-tip` using the 3-model Gemini topology (`gemini-4-neon`, `gemini-4-carbon`, `gemini-helium`).

- Build command: `npm run build`
- Required secret: `GEMINI_API_KEY` (stored as an encrypted Worker secret on `meta-ads-planner-api`; never committed to git).

## Legacy Cloudflare resources

The repository previously contained a Cloudflare Worker with Pages Functions, KV namespaces, Durable Objects, and secrets. All of that code and local configuration was removed from the repository in November 2026; the app no longer uses any of it.

Status after the v2 cutover (2026-11-17):

- v2 is live on Cloudflare Pages project `meta-ads-planner`: https://meta-ads-planner.pages.dev and https://ads-planner.teckhub.net (deployed via `wrangler pages deploy dist --project-name meta-ads-planner`).
- The legacy Worker `meta-ads-planner-apicopy` was deleted, along with KV namespace `ADS_PLANNER_KV`. The old `/api/submit` endpoint no longer exists.
- Remaining account-level leftover: the Cloudflare Access application gating `ads-planner.teckhub.net` (AUD `09495c2b…4eae3`). Remove it in the Zero Trust dashboard (**Access → Applications → Delete**) if the site should be public; wrangler's OAuth token has no Zero Trust permissions, so this step is dashboard-only.
