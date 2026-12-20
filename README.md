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

| Sign-Speak v1 endpoint | Status | Model / notes |
| --- | --- | --- |
| `POST /v1/sign/translations` | 202 async job | `iris.5.glance`. Poll with `GET /v1/sign/translations/{id}`. |
| `POST /v1/sign/generations` | 202 async job | `slg.3.md`, `720p` MP4 output (`output.url`). Poll with `GET /v1/sign/generations/{id}`. |
| `POST /v1/audio/speech` | 200 synchronous | `audio/mpeg` MP3, model `tts.1`, voices `default-female` and `default-male`. |
| `POST /v1/audio/transcriptions` | 202 async job | `asr.1`. Poll with `GET /v1/audio/transcriptions/{id}`. |
| `GET /v1/avatars` | 200 list | `default-female`, `default-male`, `v2-subject-1`. |
| `POST /v1/files` | 201 `multipart/form-data` | Send `purpose` before `file`. |
| `POST /v1/realtime/client_secrets` | 200 | Ephemeral client secret for WebRTC. |
| `POST /v1/realtime/calls` | 200 | WebRTC SDP exchange plus the `sign-speak-events` data channel. Client-secret stubbed in M0. |

## Documented assumptions and probe checklist

These items are assumptions, not verified facts. They are checked during the
live key probe, before real mode is claimed to work end to end.

- **Env var name.** The documentation curl examples show `$SIGN_SPEAK_API_KEY`,
  while this repo standardizes on `SIGNSPEAK_API_KEY` (with `SIGNSPEAK_MODE`
  and `SIGNSPEAK_BASE_URL`). The live probe confirms which name the account
  expects; only the env var name changes, never the code path.
- **Model snapshots.** Exact dated model snapshots are confirmed from
  `GET /v1/models` during the probe. The repo currently sends the documented
  short names: `iris.5.glance`, `slg.3.md`, `tts.1`, `asr.1`.
- **Avatar availability.** Account-enabled avatar IDs are confirmed from
  `GET /v1/avatars` during the probe. The repo ships with `default-female`,
  `default-male`, and `v2-subject-1`.
- **Realtime payloads.** Exact `asyncapi.json` payload details for
  `POST /v1/realtime/client_secrets` and `POST /v1/realtime/calls` (including
  the `sign-speak-events` data channel messages) will be verified during the
  live key probe. M0 stubs the client secret in mock mode and does not open a
  realtime call.
- **Polling shape.** Real-mode polling assumes the documented 202 job shape:
  a `status` field that moves through pending states to `completed`, `failed`,
  or `canceled`, plus a `Location` fallback. Field mismatches here are the
  main risk until the probe runs.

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
set if needed.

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
```

Requires Node 18 or newer (developed against Node 26). No `npm install` step is
needed because there are zero dependencies.
