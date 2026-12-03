# Deploying budgIT

budgIT is a static single-page app. The production build is a folder of HTML, CSS, JavaScript and
assets in `dist/`. There is **no server, database, client secret or paid backend** to deploy.

Local financial data lives in the user's browser (IndexedDB). Google Sheets sync is optional and
uses the user's own Google account. A deployment therefore only needs to serve static files over
HTTPS and provide an SPA fallback.

---

## 1. Requirements

- **Node.js 22 LTS** recommended. Vite 8 requires Node `^20.19.0` or `>=22.12.0`.
- npm 10 or newer.
- A free static host: Vercel, Netlify, Cloudflare Pages, or any equivalent.
- Optional: a Google OAuth **client ID** for Sheets sync (see
  [GOOGLE_SHEETS.md](GOOGLE_SHEETS.md)).

Check your versions:

```bash
node --version
npm --version
```

On Windows, if PowerShell blocks `npm.ps1`, use `npm.cmd` instead of `npm` (for example
`npm.cmd run build`).

---

## 2. Build commands

From the repository root:

```bash
# 1. Install exactly the locked dependency versions
npm ci

# 2. Verify types, tests and the production bundle
npm run typecheck
npm test
npm run build

# 3. Check that the deployable artifacts exist
npm run check:deploy

# 4. Optional: preview the exact production build locally
npm run preview -- --port 4173 --strictPort
```

`npm run build` does three things:

1. Typechecks the project with `tsc -b`.
2. Builds the static bundle with Vite into `dist/`.
3. Runs `scripts/postbuild.mjs`, which adds `404.html`, `200.html` and `.nojekyll` for static
   hosts that need an SPA fallback.

The preview is served at `http://localhost:4173`.

### What ends up in `dist/`

```text
dist/
├── index.html
├── 404.html              # SPA fallback for GitHub Pages / custom 404 hosts
├── 200.html              # SPA fallback for Surge and similar hosts
├── .nojekyll             # GitHub Pages: serve files beginning with "_"
├── _redirects            # Netlify / Cloudflare Pages SPA fallback
├── _headers              # Netlify / Cloudflare Pages security + cache headers
├── manifest.webmanifest
├── sw.js                 # offline app-shell service worker
├── favicon.svg
├── icons/                # PWA / Apple touch icons
└── assets/               # hashed JS, CSS and other build assets
```

Do not upload the repository root or `node_modules`. Upload only `dist/`.

---

## 3. Environment variables

Google Sheets sync is optional. The only production variable is:

```dotenv
VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

Set it in the host's **build environment** (not just at runtime). Vite embeds `VITE_*` values at
build time, so changing the variable requires a new deployment.

- Omit it to deploy a fully functional local-only app. The Google card explains that sync is not
  configured.
- Never add a Google client **secret** to a Vite variable. budgIT does not use one.
- The client ID is public by design. Do not commit a `.env.local` file.

If you prefer to build locally with the variable, create `.env.production` (or export it in your
shell) before `npm run build`:

```dotenv
VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

---

## 4. Deploy to a host

The repository includes ready-to-use configuration:

- `vercel.json` — Vercel build, rewrites, security headers and cache headers.
- `netlify.toml` — Netlify build command, publish directory and Node version.
- `public/_redirects` and `public/_headers` — SPA fallback and headers for Netlify and Cloudflare
  Pages. Vite copies them into `dist/`.

### Vercel

**Dashboard:** import the GitHub repository, keep the detected Vite settings, add
`VITE_GOOGLE_CLIENT_ID` under **Settings → Environment Variables**, and deploy.

**CLI:**

```bash
npm ci
npm run build
npx vercel --prod
```

`vercel.json` sets the build command and output directory, so no manual overrides are needed.

### Netlify

**Dashboard:** connect the repository. `netlify.toml` sets:

- build command: `npm run build`
- publish directory: `dist`
- Node version: `22`

Add `VITE_GOOGLE_CLIENT_ID` under **Site configuration → Environment variables**, then deploy.

**CLI:**

```bash
npm ci
npm run build
npx netlify deploy --prod --dir=dist
```

### Cloudflare Pages

**Dashboard:** connect the repository and use:

- Framework preset: **Vite**
- Build command: `npm run build`
- Build output directory: `dist`
- Environment variable: `VITE_GOOGLE_CLIENT_ID` (optional)
- Optional: `NODE_VERSION=22`

`public/_redirects` provides the SPA fallback and `public/_headers` provides the security and
cache headers.

**CLI (Wrangler):**

```bash
npm ci
npm run build
npx wrangler pages deploy dist --project-name budgit
```

### Any other static host

Upload the contents of `dist/` and configure:

1. **SPA fallback:** serve `index.html` for any path that is not a real file.
2. **HTTPS:** required for service workers, PWA install and Google OAuth.
3. **Cache headers:** long-lived immutable caching for `/assets/*`, no-cache for `/index.html`
   and `/sw.js`.

An nginx example:

```nginx
server {
  listen 443 ssl;
  server_name budgit.example.com;
  root /var/www/budgit/dist;
  index index.html;

  location / {
    try_files $uri $uri/ /index.html;
  }

  location /assets/ {
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
  }

  location = /sw.js {
    add_header Cache-Control "no-cache";
  }

  location = /index.html {
    add_header Cache-Control "no-cache";
  }
}
```

### GitHub Pages

GitHub Pages works for a **user/organisation site** (`https://name.github.io/`) or a custom
domain. The included `404.html` provides the SPA fallback and `.nojekyll` keeps underscore files.
For a **project site** such as `https://name.github.io/budgIT/`, the app must be built with a
matching base path and router basename; that is not the default configuration. Prefer Vercel,
Netlify or Cloudflare Pages for a project deployment, or use a custom domain.

---

## 5. Google OAuth production setup

After the first deploy, add the exact production origin to the OAuth client:

1. Open **Google Cloud Console → APIs & Services → Credentials**.
2. Edit the Web application OAuth client.
3. Under **Authorized JavaScript origins**, add the origin only:
   - `https://budgit.example.com`
   - no path, no trailing slash, no wildcard.
4. Save. Changes can take a few minutes to propagate.

No redirect URI is needed. `localhost` origins are for development; add
`http://localhost:4173` only if you test OAuth against `npm run preview`.

Full Google Cloud setup: [GOOGLE_SHEETS.md](GOOGLE_SHEETS.md).

---

## 6. Post-deployment checklist

- [ ] The home page loads over HTTPS with no console errors.
- [ ] A deep link such as `/transactions` or `/reports/annual` loads directly and on refresh.
- [ ] An unknown path shows the in-app **Page not found** screen, not a host error page.
- [ ] The browser can install the PWA and the icon looks correct.
- [ ] The service worker registers in production (DevTools → Application → Service Workers).
- [ ] Reloading while offline shows the cached shell and the local data still works.
- [ ] Lighthouse reports 100 Accessibility, Best Practices and SEO on the main routes in both
      light and dark themes (performance is not part of this target).
- [ ] If Google is configured: sign in, create/select a spreadsheet, preview migration, sync,
      reload and reconnect. Test with a dedicated spreadsheet, not your only copy.
- [ ] If Google is not configured: the app remains usable and the Google card shows setup steps.
- [ ] Backup export/import works and downloaded JSON opens correctly.
- [ ] The app is usable at phone width, and toasts are visible above the bottom navigation.
- [ ] `Content-Security-Policy` is present and does not block the Google Identity Services script.
      If you use a different host, copy the CSP from `public/_headers` or `vercel.json`.

---

## 7. Caching, offline and updates

- Hashed files under `/assets/` can be cached forever; their names change on every build.
- `index.html` and `sw.js` must be revalidated so users receive new deployments.
- The service worker caches the app shell. `public/sw.js` contains `CACHE_VERSION`; bump it when
  changing the offline shell strategy so old caches are removed.
- After a deploy, a user with the app already open may need one reload to pick up the new shell.
  If a stale build is stuck, use DevTools → Application → Service Workers → **Unregister**, then
  hard reload. In production, do not ask users to clear all site data unless local data has been
  exported first.

---

## 8. Rollback

- **Host rollback:** Vercel, Netlify and Cloudflare Pages keep previous deployments. Promote the
  previous one. No data migration is required.
- **Local data:** IndexedDB is tied to the browser origin. Changing domains creates a new origin
  and therefore a new local database. Export a JSON backup before changing the production origin.
- **Google Sheets:** the spreadsheet remains in the user's Drive and is not deleted by a rollback.
- **Service worker:** if a bad shell is cached, redeploy the previous build and bump
  `CACHE_VERSION` if necessary.

---

## 9. Troubleshooting

| Symptom | Fix |
| --- | --- |
| Blank page after deploy | Check the SPA fallback and confirm `dist/index.html` was uploaded. Open DevTools → Console. |
| Deep link returns 404 | Configure the fallback (`_redirects`, `vercel.json`, or `try_files ... /index.html`). |
| `origin_mismatch` during Google sign-in | Add the exact production origin to Authorized JavaScript origins. |
| Google script blocked by CSP | Allow `https://accounts.google.com` in `script-src`, `frame-src` and `connect-src`; see `public/_headers`. |
| Old version keeps loading | Bump `CACHE_VERSION`, redeploy, unregister the old service worker and reload. |
| PWA does not offer install | Serve over HTTPS, confirm the manifest and 192/512 icons load, and check the browser install criteria. |
| Build fails on the host | Use Node 22 LTS and `npm ci`; do not use a Node version below 20.19. |
| `npm.ps1 cannot be loaded` on Windows | Run `npm.cmd run build` or adjust the PowerShell execution policy. |

---

## 10. CI

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests:

```text
npm ci → npm run typecheck → npm test → npm run build → npm run check:deploy
```

It uploads the built `dist/` as a short-lived workflow artifact. Deployment itself is left to the
host so no credentials need to live in the repository.
