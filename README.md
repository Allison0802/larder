# Larder

Larder is a self-hosted kitchen inventory shell with receipt scanning, expiry tracking, and AI recipe suggestions.

This public repository is intentionally **not linked to any Cloudflare, Vercel, Firebase, or Google account**. Each user deploys it into their own accounts and supplies their own Gemini API key.

## Architecture

- **Vercel** serves the static mobile-first frontend.
- **Cloudflare Worker** stores inventory/preferences in KV and proxies Gemini requests.
- **Gemini API key** stays in a Cloudflare Worker secret; it is never embedded in the browser bundle.
- **Larder access key** is a user-chosen Cloudflare secret entered once in the browser and stored locally on that device.
- The repository contains no Vercel project IDs, Cloudflare account IDs, KV namespace IDs, access keys, or API keys.

## 1. Deploy the Cloudflare backend

From `worker/`:

```bash
npm install
npx wrangler login
npx wrangler kv namespace create LARDER_STORE
cp wrangler.example.toml wrangler.toml
```

Paste the returned KV namespace ID into `wrangler.toml`, then add your Gemini and Larder access keys and deploy:

```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put LARDER_ACCESS_KEY
npx wrangler deploy
```

## 2. Deploy the frontend to Vercel

Import this repository into your own Vercel account. In the Vercel project settings, add:

```text
LARDER_API_URL=https://your-larder-api.your-subdomain.workers.dev
```

Vercel will run `npm run build` and publish `dist/`. The build writes only the Worker URL into `config.js`; no provider credentials are included.

After Vercel gives you a production domain, you can optionally replace `ALLOWED_ORIGIN = "*"` in your local `worker/wrangler.toml` with that exact origin and redeploy the Worker.

## Local checks

```bash
LARDER_API_URL=https://example.workers.dev npm run build
npm run check
node --check worker/src/index.js
```

## Account ownership

The repository is a shell only. Forking or using the template does not connect the maintainer's Cloudflare, Vercel, KV, or Gemini resources. Every deployment is owned and configured by the user who deploys it.
