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

## Using Larder

- **Inventory** shows up to three groceries due today through four days ahead in local time. Choose **Review dates** for past dates. Undated groceries have a separate filter. Tap **Finished** to remove an item or **Undo** to restore the last one. Use the pencil for free-text quantities.
- **Add** supports recent groceries, manual entry and simple pasted lists without AI. Choose the AI action for messy receipt text or scan a photo. Review names, quantities, storage and dates before adding. Different dates stay in separate batches. Changing storage clears a suggested date.
- **Cook with these** starts with up to three priority groceries. Cook lets you change that selection and cuisine. One request includes the selected groceries and up to eight supporting ingredients. Past dates are excluded. **Suggest more** requests fresh ideas. **Cooked** opens a review with every item initially unchanged.

Inventory refreshes on open, return to the foreground and manual refresh. Each save checks the last confirmed inventory against a fresh read before replacing the array. Save retries reuse the pending inventory. When a conflict is visible, review both versions before deciding which to keep. KV still replaces the whole array. Two devices writing simultaneously can overwrite each other.

The browser remembers up to 24 recent groceries, 20 completed receipt extractions keyed by a local image fingerprint and scanner version, 100 added receipt fingerprints, and eight sets of recipe ideas. Photos aren't stored in the cache. Add reviews and the last Undo are kept in session storage. After reloading, check the restored review against Inventory and reselect any batch combinations. Keep the page open until a pending save finishes.

For a one-week check, reset the counters in **Settings** and compare one shelf with Inventory at the start and end. Record missing or stale groceries alongside full-form edits, failed saves, inventory reads, receipt requests and recipe requests. Counts stay on the device. AI counts measure requests from the browser. The Worker can retry once for a transient service failure, so these counts cannot establish provider billing.

## Local checks

Use Node 22. The shell, inventory and Worker tests use built-in Node modules and mocked services.

```bash
npm run check
node --check worker/src/index.js
```

Run the phone-sized browser test in a disposable checkout with Google Chrome installed. The build replaces `dist/`. The test intercepts the app, library and API requests locally.

```bash
npm ci
LARDER_API_URL=https://placeholder.workers.dev npm run build
npm run check:mobile
```

## Account ownership

The repository is a shell only. Forking or using the template does not connect the maintainer's Cloudflare, Vercel, KV, or Gemini resources. Every deployment is owned and configured by the user who deploys it.
