# Sign-Speak Front-Desk Bridge

A minimal, zero-dependency, two-way communication bridge for a clinic, hotel,
or municipal front desk. A visitor signing in ASL is translated to English text
plus spoken audio for desk staff, and desk staff English is turned into a
signing avatar with timed captions for the visitor.

The page and the server ship with no external assets, no third-party fonts or
scripts, no npm dependencies, and no real-person video. Everything runs from
the files in this repository.

## Quick start

One command starts the server:

```bash
npm start
```

Then open <http://localhost:3847> in a browser.

`npm start` runs `node --max-old-space-size=1536 src/server.mjs`. The memory cap
is set in `package.json`, so the server stays within a 1536 MB heap limit.

Self-check (starts an ephemeral server, exercises both directions, then shuts
down):

```bash
npm test
```

Expected output: `self-check ok http://127.0.0.1:<port>`.

Guarded live smoke (makes at most one real 3-word generation; requires
`SIGNSPEAK_MODE=real` and `SIGNSPEAK_API_KEY` in the **process** environment,
never reads `.env`):

```bash
npm run smoke
```

Optional overrides: `SIGNSPEAK_BASE_URL` (default
`https://api.sign-speak.com/v1`), `SIGNSPEAK_SLG_MODEL` (default `slg.2.sm`),
`SIGNSPEAK_POLL_INTERVAL_MS` (default `2000`), `SIGNSPEAK_POLL_MAX_ATTEMPTS`
(default `15`). The script refuses without `SIGNSPEAK_MODE=real` and a
non-blank `SIGNSPEAK_API_KEY`, and never prints the key or Authorization
headers; it prints only the `x-ratelimit-*` response headers.

## Hackathon compliance notes

- Media is synthetic only. The demo shows Sign-Speak avatar placeholder clips
  and a procedurally animated SVG avatar stage. There is no real-person ASL
  footage, and no real person is recorded or uploaded by this page.
- No third-party copyrighted material is bundled: no external CDN assets, no
  third-party fonts, scripts, or images, and no npm dependencies. The only
  media file is a locally generated silent MPEG placeholder
  (`fixtures/mock-tts.mp3`).
- Entries are final once submitted. Nothing in this repository auto-submits.
- There are no payment or card prompts anywhere in the UI or the API.

## How the bridge works

Local bridge endpoints (implemented in `src/server.mjs`):

| Local endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/health` | GET | `{ ok, mode, baseUrl, keyConfigured, endpoints }`. The key itself is never returned. |
| `/api/presets` | GET | `{ mode, signClips, audioClips, avatars }` from `fixtures/mock-data.json` (mock mode) or `GET /v1/avatars` (real mode). |
| `/api/bridge/sign-to-speech` | POST | Body `{ clipId, voice }`. Returns `{ mode, direction: "A", translation, speech }` where `translation` has `text`, `confidence`, `model`, and timed `segments`, and `speech` has `audioId`, `audioUrl`, `mimeType: "audio/mpeg"`, `bytes`, `voice`, and `isMockPlaceholder`. Audio is served at `GET /api/audio/:audioId`. |
| `/api/bridge/english-to-sign` | POST | Body `{ text, avatar }` (`text` required, max 10000 chars). Returns `{ mode, direction: "B", generation }` with `id`, `model`, `avatar`, `segments`, and `output: { url, duration_sec }`. |
| `/api/bridge/audio-to-sign` | POST | Body `{ audioPresetId, avatar }`. Returns `{ mode, direction: "B", transcription, generation }`. |
| `/api/realtime/session` | POST | Stub for the realtime client secret. Returns `{ mode, value, expires_at, ice_servers }` in mock mode. |
| `/api/audio/:audioId` | GET | Serves the cached TTS MP3 (`audio/mpeg`). Cache holds the most recent 32 clips. |

Direction A in the UI: pick a preset sign clip (or note a local file placeholder,
which is never uploaded), pick a voice, then press Translate & Speak. The
English text, confidence, model badge, and timed segments are shown, and the
returned MP3 plays in an `<audio controls>` element. In mock mode that MP3 is a
silent valid MPEG placeholder, so the page says so and offers a Browser Speech
Preview button (`window.speechSynthesis`) when the browser supports it.

Direction B in the UI: type English (or pick a phrase chip, or switch to a
spoken-audio mock preset), pick an avatar, then press Generate Signing Avatar.
In mock mode the result is an animated SVG signing placeholder stage with
Play, Pause, and Replay controls, a progress bar, and a synced caption bar
driven by `generation.segments`, plus the full timed transcript. In real mode,
when the generation output is an `https://` MP4 URL, the page renders a real
`<video controls playsinline>` player next to the captions.

Both directions append to a shared, chronological conversation log for the
session, with a Clear button.

## Sign-Speak API: mock vs. real endpoints

The client in `src/signspeak-client.mjs` implements the v1 contract documented
at <https://docs.sign-speak.com/>. In mock mode every call returns a fixture
from `fixtures/mock-data.json` (or the silent MP3) with no network traffic. In
real mode the same client calls the live API, polling 202 jobs until they
complete (default 1500 ms interval, 120000 ms timeout).

Verified v1 surface used by this repo:

| Sign-Speak v1 endpoint | Mock behavior | Live status (Confirmed vs Assumed) | Model / notes |
| --- | --- | --- | --- |
| `GET /v1/models` | No mock call; lists models from fixtures only indirectly via presets | **Confirmed live (2026-12-20 probe)** | 200; `?modality=slg` filter; ids `iris.5.*`, `slr.4/3/2.*`, `slg.3/2.*`, `asr.1`, `tts.1`. |
| `GET /v1/avatars` | Returns fixture avatars (`default-female`, `default-male`, `v2-subject-1`) | **Confirmed live (2026-12-20 probe)** | 200; ids `default-female`, `default-male`, `v2-subject-1..3`. |
| `POST /v1/sign/generations` + `GET /v1/sign/generations/{id}` | Returns fixture generation with `output.url` / `duration_sec`; no network | **Confirmed live (2026-12-20 probe)** | 202 `queued` -> 200 `completed` in ~3-7s; allowed fields `model`, `input`, `sign_language`, `language`, `avatar`, `size`, `background`, `background_color`, `metadata`; `avatar_id` rejected 400; `model` required `slg.*`, default `slg.2.sm` via `SIGNSPEAK_SLG_MODEL`; `output.{duration_sec, expires_at, file_id, mime_type, url}`; rate headers `x-ratelimit-*`; error `{error:{type,code,message,param}, request_id}`. Poll with `GET /v1/sign/generations/{id}`. |
| `POST /v1/sign/translations` + `GET /v1/sign/translations/{id}` | Returns fixture translation; no network | **Assumed (not yet probed live)** | Default `iris.5.glance` via `SIGNSPEAK_SLR_MODEL`. Poll with `GET /v1/sign/translations/{id}`. |
| `POST /v1/audio/speech` | Returns silent MP3 fixture (`audio/mpeg`); no network | **Assumed (not yet probed live)** | Default `tts.1` via `SIGNSPEAK_TTS_MODEL`; voices `default-female` and `default-male`. |
| `POST /v1/audio/transcriptions` + `GET /v1/audio/transcriptions/{id}` | Returns fixture transcription; no network | **Assumed (not yet probed live)** | Default `asr.1` via `SIGNSPEAK_ASR_MODEL`. Poll with `GET /v1/audio/transcriptions/{id}`. |
| `POST /v1/files` | Stubbed / not exercised in mock mode | **Assumed (not yet probed live)** | 201 `multipart/form-data`; send `purpose` before `file`. |
| `POST /v1/realtime/client_secrets` | Stub client secret in mock mode | **Assumed (not yet probed live)** | Ephemeral client secret for WebRTC. |
| `POST /v1/realtime/calls` | Stubbed in M0; no realtime call opened | **Assumed (not yet probed live)** | WebRTC SDP exchange plus the `sign-speak-events` data channel. Client-secret stubbed in M0. |

## Documented assumptions and probe checklist

Confirmed live by the 2026-12-20 probe (see the table above): `GET /v1/models`,
`GET /v1/avatars`, and `POST /v1/sign/generations` + polling
`GET /v1/sign/generations/{id}`, including the allowed-field list, the
`avatar_id` 400 rejection, the `slg.*` model requirement, the
`output.{duration_sec, expires_at, file_id, mime_type, url}` shape, the
`x-ratelimit-*` headers, and the `{error:{type,code,message,param}, request_id}`
error shape. `npm run smoke` re-checks these with at most one generation.

Remaining items are assumptions, not verified facts. They are checked during
further live probes, before real mode is claimed to work end to end.

- **Translation, speech, and transcription endpoints.** `POST /v1/sign/translations`,
  `POST /v1/audio/speech`, and `POST /v1/audio/transcriptions` (plus their GET
  poll endpoints) are assumed from the documented contract and have not been
  probed live. Defaults: `iris.5.glance` via `SIGNSPEAK_SLR_MODEL`, `tts.1` via
  `SIGNSPEAK_TTS_MODEL`, `asr.1` via `SIGNSPEAK_ASR_MODEL`.
- **Files and realtime payloads.** Exact payload details for `POST /v1/files`,
  `POST /v1/realtime/client_secrets`, and `POST /v1/realtime/calls` (including
  the `sign-speak-events` data channel messages) will be verified during a
  later live probe. M0 stubs the client secret in mock mode and does not open a
  realtime call.
- **Polling shape for unprobed jobs.** Generation polling moves through
  pending states to `completed`, `failed`, or `canceled`; other async jobs are
  assumed to share that shape, plus a `Location` fallback. Field mismatches
  here are the main risk for those endpoints until they are probed.

## What changes when `SIGNSPEAK_API_KEY` arrives

No code rewrite is needed. Set three environment variables (a local `.env`
file works and is loaded by `src/config.mjs`, but shell exports behave the
same):

```bash
SIGNSPEAK_MODE=real
SIGNSPEAK_API_KEY=s8k_sk_...
SIGNSPEAK_BASE_URL=https://api.sign-speak.com/v1
```

`SIGNSPEAK_BASE_URL` is optional; the default above is already
`https://api.sign-speak.com/v1`. `PORT` (default `3847`), `SIGNSPEAK_POLL_INTERVAL_MS`
(default `1500`), and `SIGNSPEAK_POLL_TIMEOUT_MS` (default `120000`) can also be
set if needed. Model overrides: `SIGNSPEAK_SLG_MODEL` (default `slg.2.sm`),
`SIGNSPEAK_SLR_MODEL` (default `iris.5.glance`), `SIGNSPEAK_TTS_MODEL`
(default `tts.1`), `SIGNSPEAK_ASR_MODEL` (default `asr.1`), and
`SIGNSPEAK_POLL_MAX_ATTEMPTS` (default `15`, used by `scripts/live-smoke.mjs`).

What switches automatically:

- `GET /api/health` reports `mode: "real"` and `keyConfigured: true`, and the
  header badge switches from MOCK MODE to REAL API.
- Sign translation, audio transcription, and avatar generation poll the live
  202 endpoints until completion instead of returning fixtures.
- Direction A returns real spoken MP3 audio from `POST /v1/audio/speech`
  (`isMockPlaceholder: false`), still served through `/api/audio/:audioId`.
- Direction B returns a real presigned MP4 (`generation.output.url`), which the
  page plays in a `<video>` player alongside the timed captions.
- `GET /api/presets` lists the avatars the account actually has enabled.

Guardrails that stay in place: in real mode with no key set, the client throws
`401 missing_api_key` before any network call. Never commit `.env`, never print
or log the key, and keep the key server-side only; the browser only ever sees
`keyConfigured: true/false`.

## Project layout

```text
public/
  index.html   Two-way front-desk bridge page (Direction A + Direction B + log)
  styles.css   Self-contained styles, no external assets
  app.js       Bridge client; renders all server data via textContent
src/
  server.mjs           HTTP bridge server and static file serving
  signspeak-client.mjs Mock/real Sign-Speak v1 client
  config.mjs           Env loading (.env aware) and health summary
fixtures/
  mock-data.json       Synthetic avatar clips, audio clips, avatars, translations
  mock-tts.mp3         Silent valid MPEG placeholder for mock TTS
scripts/
  self-check.mjs       npm test entry point
  live-smoke.mjs       npm run smoke; guarded live check (process-env only, never reads .env)
```

Requires Node 18 or newer (developed against Node 26). No `npm install` step is
needed because there are zero dependencies.
