# Sign-Speak Front-Desk Bridge

Two-way communication bridge for a front desk, built for the Sign-Speak
IRIS 5 Hackathon (Direction A). A visitor signing in ASL is translated to
English text with spoken audio for desk staff. Desk staff reply with typed
English, a recording, an upload, or a preset spoken clip, and the visitor
sees a signing avatar video with timed captions.

- Direction A: ASL sign video to `POST /v1/sign/translations`, then the
  English text to `POST /v1/audio/speech` for spoken MP3 playback.
- Direction B: typed English, or spoken audio (recorded, uploaded, or preset)
  to `POST /v1/audio/transcriptions`, then the text to
  `POST /v1/sign/generations` for an avatar MP4 with timed caption segments.

The server is one Node process with zero npm dependencies. No external
assets, no third-party fonts or scripts, and no payment or card prompts
anywhere in the UI or the API.

## Demo fixtures and compliance

All sign inputs in the demo are synthetic. No real person was filmed,
recorded, or uploaded.

Sign clips in `fixtures/clips/` are Sign-Speak `slg.2.sm` avatar MP4 output:

| File | Bytes | Demo line |
| --- | --- | --- |
| `checkin.mp4` | 201055 | Front desk check-in |
| `restroom.mp4` | 161703 | Ask for the restroom |
| `help.mp4` | 335027 | Request front-desk help |
| `thankyou.mp4` | 233015 | Say thank you |

Audio clips in `fixtures/audio/` are Sign-Speak `tts.1` spoken English MP3s:

| File | Bytes | Demo line |
| --- | --- | --- |
| `welcome.mp3` | 14256 | Spoken welcome at reception |
| `directions.mp3` | 13968 | Spoken directions to elevators |

`fixtures/mock-data.json` holds the mock-mode translations, transcriptions,
avatars, and generations for these clips. `fixtures/mock-tts.mp3` (16680
bytes) is a silent valid MPEG placeholder served as mock-mode speech.
Avatar preview URLs in the fixture data are `placeholder.invalid` strings
and are never fetched.

## Local run

Requires Node 20 or newer. No `npm install` step: there are zero
dependencies.

Mock mode is the default and makes no network calls:

```bash
npm start
```

Open <http://127.0.0.1:3847>. The start script runs
`node --max-old-space-size=1536 src/server.mjs` (host `127.0.0.1`, port
`3847` by default).

```bash
npm test
```

runs `scripts/self-check.mjs`, which starts an ephemeral server, exercises
both directions and the limit and error paths, then shuts down. Expected
final line: `self-check ok http://127.0.0.1:<port> (33 checks passed)`.

Real mode: pass the key through the process environment only.

```bash
SIGNSPEAK_MODE=real SIGNSPEAK_API_KEY=<key> npm start
```

The server never reads a `.env` file from disk, never sends the key to the
browser (the browser only sees `keyConfigured: true/false` in
`GET /api/health`), and never logs the key. Log lines are scrubbed of the
key value before printing.

Live checks, both guarded so they refuse to run without
`SIGNSPEAK_MODE=real` and a non-blank `SIGNSPEAK_API_KEY` in the process
environment:

```bash
npm run smoke   # scripts/live-smoke.mjs, at most one small generation
npm run e2e     # scripts/live-e2e.mjs, full Direction A and B through src/server.mjs
```

Other optional environment variables: `HOST` (default `127.0.0.1`), `PORT`
(default `3847`), `SIGNSPEAK_BASE_URL` (default
`https://api.sign-speak.com/v1`), `SIGNSPEAK_POLL_INTERVAL_MS` (default
`1500`), `SIGNSPEAK_POLL_TIMEOUT_MS` (default `120000`), and the model
overrides in the endpoint table below.

## Sign-Speak v1 endpoints used

Confirmed live on 2026-12-21, exercised end to end through `src/server.mjs`
by `scripts/live-e2e.mjs`:

| Endpoint | Default model | Used for |
| --- | --- | --- |
| `GET /v1/avatars` | n/a | Avatar list for Direction B |
| `POST /v1/sign/generations` + `GET /v1/sign/generations/{id}` | `slg.2.sm` | Direction B signing avatar MP4 |
| `POST /v1/sign/translations` + `GET /v1/sign/translations/{id}` | `iris.5.glance` | Direction A sign video to English text |
| `POST /v1/audio/speech` | `tts.1` | Direction A English text to spoken MP3 |
| `POST /v1/audio/transcriptions` + `GET /v1/audio/transcriptions/{id}` | `asr.1` | Direction B spoken audio to English text |

Model overrides: `SIGNSPEAK_SLG_MODEL`, `SIGNSPEAK_SLR_MODEL`,
`SIGNSPEAK_TTS_MODEL`, `SIGNSPEAK_ASR_MODEL`. Async jobs are polled until
they complete. `/v1/realtime` is intentionally omitted from the demo path;
the bridge uses request and poll calls only.

Local bridge endpoints in `src/server.mjs`: `GET /api/health`,
`GET /api/presets`, `POST /api/bridge/sign-to-speech` (Direction A, preset
`clipId` or base64 video), `POST /api/bridge/english-to-sign` (Direction B
typed text), `POST /api/bridge/audio-to-sign` (Direction B preset
`audioPresetId` or base64 audio), `GET /api/audio/:audioId` (cached TTS
MP3), and `GET /api/fixtures/sign/:id` / `GET /api/fixtures/audio/:id`
(fixture previews with Range support).

## Server hardening and limits

Applied to the bridge POST endpoints unless noted:

- Per-IP rate limit: `RATE_LIMIT_PER_MIN`, default 10 requests per minute
  per client IP (0 disables). Over-limit requests get 429
  `rate_limit_exceeded` with a `Retry-After` header. Set `TRUST_PROXY=1`
  only behind a proxy that sets `X-Forwarded-For`.
- Daily global cap: `DAILY_REQUEST_CAP`, default 200 requests per UTC day
  per server instance. Over-cap requests get 429 `daily_cap_exceeded`.
- Body size limits: 64 KB JSON for typed text, 6 MB JSON for media
  requests, and decoded media capped by `MAX_MEDIA_BYTES` (default
  4194304 bytes, 4 MB). Typed text is also limited to 10000 characters.
- MIME allowlists: video `video/mp4`, `video/webm`, `video/quicktime`;
  audio `audio/mpeg`, `audio/mp3`, `audio/wav`, `audio/wave`,
  `audio/x-wav`, `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/m4a`,
  `audio/x-m4a`. Other types get 415.
- Avatar list caching: `GET /v1/avatars` results are cached for 10 minutes.
- Security headers on every response: `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and a
  Content-Security-Policy limited to `self` (plus `https:` and `blob:` for
  media, `data:` for images).
- Generic 500 errors: unexpected failures return
  `{error:{type:"api_error",code:"internal_error",message:"Internal server error"}}`
  with no stack trace or internal detail in the response body.
- TTS audio cache holds the most recent 32 clips in memory.

Rate limit, daily cap, and caches are in-memory per instance, so they reset
on restart.

## Deploy on a plain Linux VPS

Node 20 or newer, no Docker. The kit is `deploy/signspeak.service` and
`deploy/signspeak.env.example`. The unit runs as user `signspeak` from
`/opt/signspeak`, reads its environment from `/etc/signspeak/signspeak.env`,
caps memory at 1800M, and restarts on failure.

```bash
# 1. Node 20+, then copy the project to /opt/signspeak (adjust paths if needed)
sudo useradd --system --home /opt/signspeak signspeak || true
sudo mkdir -p /opt/signspeak
sudo cp -r . /opt/signspeak/        # from the signspeak/ project directory
sudo chown -R signspeak:signspeak /opt/signspeak

# 2. Configure the key (never commit this file)
sudo install -d /etc/signspeak
sudo cp /opt/signspeak/deploy/signspeak.env.example /etc/signspeak/signspeak.env
sudo chmod 600 /etc/signspeak/signspeak.env
sudoedit /etc/signspeak/signspeak.env   # set SIGNSPEAK_API_KEY, HOST, PORT, limits

# 3. Install and start the service
sudo cp /opt/signspeak/deploy/signspeak.service /etc/systemd/system/signspeak.service
sudo systemctl daemon-reload
sudo systemctl enable --now signspeak
sudo systemctl status signspeak
```

Check `journalctl -u signspeak` for the listening line. The example env
file sets `HOST=0.0.0.0` and `PORT=3847`; change `HOST` if a reverse proxy
in front of the server should be the only entry point.

## Project layout

```text
public/
  index.html    Two-way front-desk bridge page (Direction A + B + shared log)
  styles.css    Self-contained styles, no external assets
  app.js        Bridge client; renders server data via textContent
src/
  server.mjs           HTTP bridge server, limits, static file serving
  signspeak-client.mjs Mock/real Sign-Speak v1 client
  config.mjs           Process-env config and public health summary
fixtures/
  mock-data.json       Mock translations, transcriptions, avatars, generations
  mock-tts.mp3         Silent valid MPEG placeholder for mock speech
  clips/               4 synthetic slg.2.sm avatar MP4 clips
  audio/               2 synthetic tts.1 spoken MP3 clips
scripts/
  self-check.mjs       npm test; mock-mode checks on an ephemeral server
  live-e2e.mjs         npm run e2e; full live Direction A and B checks
  live-smoke.mjs       npm run smoke; guarded live generation check
  live-probe-io.mjs    Live probe helper
  generate-fixtures.mjs  Regenerates fixtures/clips and fixtures/audio
deploy/
  signspeak.service       systemd unit (Node 20+, no Docker)
  signspeak.env.example   Example /etc/signspeak/signspeak.env contents
```
