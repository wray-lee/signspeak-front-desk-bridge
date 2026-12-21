# Sign-Speak IRIS 5 Hackathon Submission

## 1. Project Name

Sign-Speak Front-Desk Bridge

## 2. One-Line Pitch

Sign-Speak Front-Desk Bridge lets a Deaf visitor who signs in ASL check in at a clinic, hotel, or office reception desk while hearing staff read and hear English replies, and lets staff reply in typed or spoken English that the visitor watches as a signing avatar video with timed captions.

## 3. Description

### What was built

Sign-Speak Front-Desk Bridge is a two-way communication page for a reception desk. It runs in the browser against a single Node server process. The page has two columns that keep one conversation in one view, plus a shared chronological conversation log below them.

Direction A (visitor signing to desk staff): the visitor plays or uploads a sign video clip. The bridge sends the clip for ASL-to-English translation. The desk sees the English text with a confidence score and a model label, and can play a spoken MP3 version of that English text.

Direction B (desk staff English to visitor): desk staff type an English reply, or speak, upload audio, or pick a preset spoken clip. The bridge transcribes spoken audio to English text when audio is used, then generates a signing avatar MP4 from the English text. The visitor watches the avatar video with timed caption segments that change during playback.

Every completed turn is appended to a shared chronological conversation log in the order it happened, so both sides can follow the thread on one screen.

### The problem it solves

A Deaf visitor arriving at a clinic, hotel, or office reception desk needs to communicate with hearing front-desk staff who, in the common case, do not know ASL. Without a shared channel, check-in depends on writing notes back and forth, lip reading, gestures, or a personal phone passed across the desk. This bridge gives the desk a fixed page for the same exchange: sign video in one direction, typed or spoken English in the other, with the whole exchange kept in one log.

### Who it is for

The primary users are Deaf visitors signing in ASL at a reception desk, and hearing front-desk staff at clinics, hotels, and offices who receive their messages and send replies. The desk side needs no ASL knowledge and no extra device setup beyond this page.

### Accessibility features

- Touch targets are at least 44px.
- Keyboard focus is shown with a thick visible outline (focus-visible indicators) so Tab navigation is easy to follow.
- Status and result regions use ARIA live regions so changes are announced to assistive technology.
- Signing avatar videos carry timed captions, and the demo video has captions burned in for viewing without sound.
- Results are shown as text as well as audio or video, so no turn depends on a single sense.

### Architecture

The server is one Node process with zero npm dependencies. There are no external assets, no third-party fonts or scripts, and no build step. The same process serves the static page, holds the Sign-Speak API key, calls the Sign-Speak v1 API, caches avatar lists and spoken-audio results, and enforces limits. A zero-network mock mode runs the same page and flows from local fixture data, which is how the automated test suite runs.

## 4. How It Uses the Sign-Speak API

The bridge uses four Sign-Speak workflows plus the avatar lookup. Async jobs are polled with a bounded poll interval and timeout until they complete, then the result is returned to the browser.

Avatar lookup:

- `GET /v1/avatars`: returns the avatar list used for Direction B avatar selection. Results are cached for 10 minutes on the server, so avatar selection in Direction B does not refetch on every reply.

Direction A, ASL to English, then English to spoken audio:

- `POST /v1/sign/translations` with `GET /v1/sign/translations/{id}` (default model `iris.5.glance`): submits the visitor sign video clip and polls the translation job until the English text and confidence score are ready.
- `POST /v1/audio/speech` (default model `tts.1`): sends the resulting English text and returns a spoken MP3 that the desk can play. The MP3 is cached on the server and served to the browser from the bridge.

Direction B, spoken audio to English (when the desk reply starts as speech):

- `POST /v1/audio/transcriptions` with `GET /v1/audio/transcriptions/{id}` (default model `asr.1`): transcribes recorded, uploaded, or preset spoken audio to English text. The transcript is shown on the page before generation finishes.

Direction B, English to signing avatar video:

- `POST /v1/sign/generations` with `GET /v1/sign/generations/{id}` (default model `slg.2.sm`): submits the English reply text (typed directly, or the transcript from the step above) and polls the generation job until the signing avatar MP4 is ready. The returned timed caption segments are shown under the video so the caption line changes as the avatar signs.

`/v1/realtime` is intentionally omitted. The bridge uses request and poll calls only, which keeps each turn deterministic: one submit, bounded polling, one result, then the next turn in the log.

## 5. How to Try It

### Live public demo (free through 2027-01-05)

Open http://192.236.240.51:3847

Notes for the hosted demo:

- It runs in real Sign-Speak API mode (the page badge reads REAL API and Server key active).
- Limits on this hosted instance: 10 requests per minute per IP, and a 60 requests per day global cap. If the daily cap is reached, the page returns a rate-limit error until the next UTC day.
- The demo is served over plain HTTP on a temporary host, so browser microphone capture is unavailable there. Audio presets and file uploads work on the hosted demo. Microphone recording works when the same code is served over HTTPS or from localhost.
- No real person was filmed for the demo clips. Every demo sign clip is synthetic avatar output (see Honest Limitations).

### Local install and run

Requires Node 20 or newer. There is no `npm install` step: the project has zero npm dependencies.

Mock mode (default, makes no network calls):

```bash
npm start
```

Then open http://127.0.0.1:3847

Automated self-checks (33 checks):

```bash
npm test
```

Expected final line:

```text
self-check ok http://127.0.0.1:<port> (33 checks passed)
```

Real mode (key passed through the process environment only):

```bash
SIGNSPEAK_MODE=real SIGNSPEAK_API_KEY=<key> npm start
```

The server never reads a `.env` file from disk, never sends the key to the browser, and never logs the key. Log lines are scrubbed of the key value before printing.

## 6. Technical Verification

### Hosted live demo

The live demo at http://192.236.240.51:3847 was exercised end to end in real API mode, and the capture manifest from that run (2026-12-21) records four completed bridge turns in order: two Direction A translations, one Direction B typed reply, and one Direction B spoken-audio reply.

Observed live results from that capture (quoted exactly as recorded):

- Health badge: `REAL API`, key status `Server key active`.
- Turn 1, Direction A, front desk check-in clip: English text `Hello, I'm here to check in.`, meta line `Confidence 95% iris.5.glance Mode: real`, status `Translation and speech ready.`, spoken audio played back successfully (audio duration 1.824 s).
- Turn 2, Direction A, ask for the restroom clip: English text `Excuse me, where is it?`, meta line `Confidence 97% iris.5.glance Mode: real`, status `Translation and speech ready.`, spoken audio played back successfully (audio duration 1.608 s).
- Turn 3, Direction B, typed reply: generation job model `slg.2.sm`, avatar `default-female`, video duration `3.4 s`, status `Signing video generated. Press play on the video to watch.`, timed caption `Welcome! Please have a seat; someone will assist you in 5 minutes.` for the segment `0.0-3.4 s`.
- Turn 4, Direction B, spoken audio preset: transcript `The elevators are down the hall on your left.`, generation job model `slg.2.sm`, avatar `default-female`, video duration `3.4 s`, status `Audio transcribed and avatar signing generated.`, timed caption `The elevators are down the hall on your left.` for the segment `0.0-3.4 s`.
- Conversation log after all four turns lists the turns in chronological order: the two Direction A translations, then the typed Direction B reply, then the spoken Direction B reply.
- Keyboard check in the same capture: pressing Tab moved focus through the controls in sequence, including the sign clip select, the clip preview, the sign file input, the voice select, and the `Translate Sign to Speech` button.

### Automated tests

`npm test` runs `scripts/self-check.mjs`. It starts an ephemeral mock-mode server, exercises both directions and the limit and error paths, then shuts down. Result: 33 checks passed, final line `self-check ok http://127.0.0.1:<port> (33 checks passed)`.

### Security and hardening summary

Applied on the bridge endpoints of the hosted server:

- Per-IP rate limit: 10 requests per minute per client IP on the hosted demo. Over-limit requests return 429 with a `Retry-After` header.
- Daily global cap: 60 requests per UTC day on the hosted demo (server default is 200 per day per instance; the hosted instance is configured lower). Over-cap requests return 429.
- Media size limit: decoded media is capped at 4 MB (`MAX_MEDIA_BYTES` default 4194304 bytes). Typed text is limited to 10000 characters, JSON bodies to 64 KB for typed text and 6 MB for media requests.
- MIME allowlists: video `video/mp4`, `video/webm`, `video/quicktime`; audio `audio/mpeg`, `audio/mp3`, `audio/wav`, `audio/wave`, `audio/x-wav`, `audio/webm`, `audio/ogg`, `audio/mp4`, `audio/m4a`, `audio/x-m4a`. Other types are rejected with 415.
- Security headers on every response: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and a Content-Security-Policy limited to `self` (plus `https:` and `blob:` for media, `data:` for images).
- API key handling: the key is read from the process environment only, the server does not read `.env` files, the browser only sees whether a key is configured, and log lines are scrubbed of the key value before printing.
- Unexpected server failures return a generic 500 error body with no stack trace or internal detail.

## 7. New-Work Statement

The entire project was created from scratch during the Sign-Speak IRIS 5 Hackathon. Registration was on 2026-12-19, the repository was started on 2026-12-20, and the project was verified live against the Sign-Speak API on 2026-12-21. No part of this codebase, page, or demo material existed before the hackathon.

## 8. Honest Limitations

- Demo inputs are synthetic: the sign clips used for Direction A demos are `slg.2.sm` avatar clips generated by the Sign-Speak API. No real person was filmed, recorded, or uploaded for the demo.
- Recognition confidence varies with signing style, lighting, and camera framing. The confidence score shown for each translation is the model-reported value for that clip, not a guarantee for other clips.
- This bridge is not a replacement for certified human ASL interpreters, especially for medical, legal, or complex conversations where accuracy and accountability matter. It is a front-desk communication aid for short, everyday exchanges such as check-in, directions, and waiting instructions.
- The temporary public demo is served over plain HTTP, which disables browser microphone capture there. Audio presets and file uploads work on the hosted demo; microphone recording needs HTTPS or localhost.
- The hosted demo has a daily request cap, so it can return rate-limit errors after the cap is reached. Run the project locally in mock mode or with your own key for unrestricted testing.
- Rate limits, the daily cap, and caches are in-memory per server instance and reset on restart.

## 9. Demo Video Narration Script

The demo video narration script below is copied verbatim from the final narration script used to record the demo video. Captions are burned into the demo video itself, chunked to short lines, so the full narration is readable with the sound off.

```text
Sign-Speak Front-Desk Bridge narration script (verbatim as spoken; final video adds the real Direction A TTS sample).

Scene 1 (intro_card, scene_01.wav)
This is Sign-Speak Front-Desk Bridge. A Deaf visitor signing in ASL needs to check in with hearing front desk staff, without waiting for setup or a shared device. This page translates both ways, right in the browser.

Scene 2 (overview, scene_02.wav)
This is the live public page. The badge at the top shows the real Sign-Speak API is active, with the server key configured. The notice below it states plainly that every demo clip is synthetic avatar output. No real person was filmed. The two columns keep the conversation in one view.

Scene 3 (dir_a_1, scene_03.wav)
Direction A. The visitor signs, the desk reads and hears. We play the Front desk check-in clip in the preview player, then submit it to the sign translation endpoint, model iris.5.glance. English text appears with a confidence score, and a spoken audio player from the speech endpoint.

Scene 4 (dir_a_2, scene_04.wav)
Second Direction A example. Ask for the restroom. Same flow. Play the synthetic avatar clip, translate it, read the English result, and hear the spoken reply for the desk.

Scene 5 (dir_b_typed, scene_05.wav)
Direction B. The desk types, the visitor watches signing. The default reply welcomes the visitor and asks them to take a seat. We click Generate Signing Video. The generation endpoint returns a real avatar video with timed captions synced to playback. Watch the caption line change as the avatar signs.

Scene 6 (dir_b_audio, scene_06.wav)
Direction B by voice. We switch to spoken audio and pick the directions preset to the elevators. The bridge transcribes the speech first and shows the transcript, then generates the signing video from that text. The same avatar and timed captions appear.

Scene 7 (log_and_a11y, scene_07.wav)
The conversation log now lists all four completed turns in order. Two translations for the desk, one typed reply, and one spoken reply. Then keyboard access. Pressing Tab moves through the controls, and the thick focus outline stays easy to see at every stop.

Scene 8 (closing_card, scene_08.wav)
Under the hood, a zero dependency Node server calls four Sign-Speak endpoints, with rate limits, a daily cap, and strict size and type checks on every upload. Honest limits. Demo inputs use synthetic avatar clips, confidence varies, and this does not replace a certified human interpreter. Judges can try the live demo free through January 5th, 2027.

[Spoken TTS output sample]: "Hello, I am here to check in."
```
