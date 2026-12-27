# Kakshagram — Agent Working Rules

Repository root (static GitHub Pages PWA deployed at `/Kakshagram/` with hash routing and Supabase backend).

## Environment Constraints
- **No local Node / npm / npx / Supabase CLI** are guaranteed in this environment.
  - Deploy Edge Functions (`supabase/functions/cr-ai/index.ts`) by pasting the single file into **Supabase Dashboard -> Edge Functions -> Code -> Deploy**.
  - Keep Edge Function imports **HTTPS URL-based ONLY** (`https://esm.sh/@supabase/supabase-js@2`). Never add local `./` or `../` imports or npm/Node packages.
  - Serve locally with `python -m http.server 5500` (or VS Code Live Server).
- VS Code TypeScript diagnostics inside `supabase/functions/**` (`ts(2307)` on esm.sh, `ts(2304)` on `Deno`, `ts(7006)` implicit `any`) are local editor typing errors, not Supabase runtime bugs. Never rewrite `Deno.serve` / `Deno.env` to appease Node TS checks.

## Subpath & PWA Caching Rules
- Keep brand name **`Kakshagram`**, cursive `Grand Hotel` logo, and `/Kakshagram/` subpath unchanged.
- **Zero root-relative asset paths** (`/css/...`, `/js/...`, `/assets/...`). Always use relative paths (`./css/...`, `./js/...`, `./assets/...`).
- Whenever frontend HTML/CSS/JS files change, **bump `CACHE_NAME` in `sw.js`** (e.g. `kakshagram-v36` -> `kakshagram-v37`) and ensure every new JS/CSS file is listed in `APP_SHELL_ASSETS`.

## Language & Terminology Rules
- **User-facing UI** (CR AI responses, student notices, error/lock banners, Reports, `#inbox` DMs, Notes): use **`CR`** / **`CR (Class Representative)`**, `ACR • Assistant Class Representative`, `BR • Batch Representative`.
- **Password / authority / Switch accounts interfaces only:** keep strict Pāṇinian IAST (`Kakṣānāyakaḥ`, `Upakakṣānāyakaḥ`, `Gaṇanāyakaḥ`, `Nāyakaḥ`, `Nāyakāḥ`, `Nāyakamaṇḍalam`, `Upasthiti`).
- Never reintroduce removed legacy terms (`Amātya`, `Mūla-Tantra`, `Sabhya`).
- Never hardcode any person's name for CR/ACR/BR — always resolve dynamically from Supabase.

## Responsive & Parity Rules
- Every new feature, badge, modal, or nav item must work on **both** Desktop (`>= 1024px`) and Mobile (`< 1024px`).
- Never hide core user features (like `CR AI` or `Notifications`) solely behind `.kg-desktop-only`.
- Respect `100dvh`, `env(safe-area-inset-top/bottom)`, `overflow-x: hidden`, `>= 44px` tap targets on mobile, and `16px` input font-size on mobile to prevent iOS zoom.

## Security & Production Boundaries
- **NEVER** commit, print, or expose secrets (`GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `AIza...`, `AQ....`, `client_secret`).
- Pass Gemini API keys strictly via the `x-goog-api-key` header inside the Supabase Edge Function (never `?key=` in URL, never in client JS).
- Do **NOT** touch, drop, or alter any election/poll tables (`poll_options`, `poll_votes`) or `.poll-*` CSS without explicit user approval.
- Do **NOT** commit directly to `main`, push to remote, run destructive SQL, or deploy to production without explicit user approval.
- Never touch files outside the repository root and task artifacts directory.
