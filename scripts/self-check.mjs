import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createServer } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";
import { createSignSpeakClient, SignSpeakError } from "../src/signspeak-client.mjs";

const cfg = { ...loadConfig(process.env), mode: "mock", port: 0, apiKey: "", rateLimitPerMin: 0, dailyRequestCap: 100000 };
const server = createServer(cfg);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

let passed = 0;
const ok = (name) => console.log(`ok ${++passed} - ${name}`);

async function post(path, body) {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { res, json: await res.json().catch(() => null) };
}

try {
  // static UI
  const rootRes = await fetch(`${base}/`);
  const rootText = await rootRes.text();
  assert.equal(rootRes.status, 200);
  assert.match(rootRes.headers.get("content-type") || "", /text\/html/);
  assert.ok(rootText.includes("Sign-Speak Front-Desk Bridge"), "index title");
  ok("GET / serves bridge app html");
  for (const p of ["/app.js", "/styles.css"]) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, p);
    await r.text();
  }
  ok("GET /app.js and /styles.css return 200");

  // health
  const healthRes = await fetch(`${base}/api/health`);
  const healthText = await healthRes.text();
  const health = JSON.parse(healthText);
  assert.equal(healthRes.status, 200);
  assert.equal(health.ok, true);
  assert.equal(health.mode, "mock");
  assert.equal(health.keyConfigured, false);
  assert.ok(!/s8k_(sk|admin)_/.test(healthText), "health leaks a key");
  ok("/api/health ok mock no-key no-secret-leak");

  // health limits + no realtime endpoint
  assert.ok(health.limits && typeof health.limits.rateLimitPerMin === "number" && typeof health.limits.dailyRequestCap === "number" && typeof health.limits.maxMediaBytes === "number", "health limits");
  assert.ok(!(health.endpoints || []).includes("/api/realtime/session"), "health must not list realtime session");
  ok("/api/health includes limits and no /api/realtime/session");
  {
    const r = await fetch(`${base}/api/realtime/session`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(r.status, 404, "realtime session 404");
    await r.text();
  }
  ok("POST /api/realtime/session returns 404");

  // security headers
  assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(healthRes.headers.get("x-frame-options"), "DENY");
  assert.ok((healthRes.headers.get("content-security-policy") || "").includes("default-src"), "CSP present");
  ok("security headers nosniff DENY CSP present");

  // presets
  const presetsRes = await fetch(`${base}/api/presets`);
  const presets = await presetsRes.json();
  assert.equal(presetsRes.status, 200);
  assert.ok(presets.signClips.length >= 3, ">=3 sign clips");
  assert.equal(presets.avatars.object, "list");
  assert.ok(presets.avatars.data.some((a) => a.id === "default-female"), "default-female avatar");
  ok("/api/presets >=3 clips avatars list default-female");

  // presets previewUrl + fixture serving + Range
  assert.ok(presets.signClips.filter((c) => c.previewUrl).length >= 4, ">=4 signClips with previewUrl");
  assert.ok(presets.audioClips.filter((c) => c.previewUrl).length >= 2, ">=2 audioClips with previewUrl");
  ok("presets >=4 signClips and >=2 audioClips carry previewUrl");
  {
    const signPrev = presets.signClips.find((c) => c.previewUrl);
    const r = await fetch(new URL(signPrev.previewUrl, base));
    assert.equal(r.status, 200, "sign preview 200");
    assert.match(r.headers.get("content-type") || "", /video\/mp4/);
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.equal(bytes.subarray(4, 8).toString("ascii"), "ftyp", "mp4 ftyp");
    const rr = await fetch(new URL(signPrev.previewUrl, base), { headers: { Range: "bytes=0-99" } });
    assert.equal(rr.status, 206, "sign preview Range 206");
    assert.match(rr.headers.get("content-range") || "", /bytes 0-99\//);
    await rr.arrayBuffer();
  }
  ok("sign previewUrl 200 video/mp4 ftyp and Range 206");
  {
    const audioPrev = presets.audioClips.find((c) => c.previewUrl);
    const r = await fetch(new URL(audioPrev.previewUrl, base));
    assert.equal(r.status, 200, "audio preview 200");
    assert.match(r.headers.get("content-type") || "", /audio\/mpeg/);
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.ok(bytes.length > 0 && (bytes[0] === 0xff || bytes.subarray(0, 3).toString("ascii") === "ID3"), "mp3 bytes");
    const rr = await fetch(new URL(audioPrev.previewUrl, base), { headers: { Range: "bytes=0-99" } });
    assert.equal(rr.status, 206, "audio preview Range 206");
    await rr.arrayBuffer();
  }
  ok("audio previewUrl 200 audio/mpeg and Range 206");

  // Direction A: preset clip -> translation + TTS
  const assertDirectionA = async (body, label) => {
    const { res, json } = await post("/api/bridge/sign-to-speech", body);
    assert.equal(res.status, 200, label);
    const t = json.translation;
    assert.equal(t.object, "sign.translation", label);
    assert.equal(t.status, "completed", label);
    assert.equal(t.sign_language, "ase", label);
    assert.equal(t.language, "en", label);
    assert.ok(t.text?.length > 0, label);
    assert.ok(t.segments?.length > 0, label);
    for (const s of t.segments) {
      assert.equal(typeof s.start, "number", label);
      assert.equal(typeof s.end, "number", label);
    }
    assert.equal(json.speech.mimeType, "audio/mpeg", label);
    assert.ok(json.speech.bytes > 0, label);
    const audioRes = await fetch(new URL(json.speech.audioUrl, base));
    assert.equal(audioRes.status, 200, label);
    assert.match(audioRes.headers.get("content-type") || "", /audio\/mpeg/);
    const bytes = Buffer.from(await audioRes.arrayBuffer());
    assert.equal(bytes[0], 0xff, label);
    assert.equal(bytes[1], 0xfb, label);
    ok(label);
    return json;
  };
  await assertDirectionA({ clipId: "clip_checkin", voice: "default-female" }, "direction A preset clip translation+TTS mp3 sync");
  await assertDirectionA({ dataBase64: Buffer.from("mock-video-bytes").toString("base64"), mimeType: "video/mp4; codecs=avc1" }, "direction A uploaded base64 video/mp4 translation+TTS");
  {
    const { res } = await post("/api/bridge/sign-to-speech", { dataBase64: Buffer.from("png-bytes").toString("base64"), mimeType: "image/png" });
    assert.equal(res.status, 415, "disallowed video mime 415");
  }
  ok("direction A disallowed mime image/png rejected 415");
  {
    const { res, json } = await post("/api/bridge/sign-to-speech", {});
    assert.equal(res.status, 400, "missing clipId and dataBase64 400");
    assert.equal(json.error.code, "invalid_parameter");
  }
  ok("direction A missing clipId and dataBase64 rejected 400");
  {
    const { res, json } = await post("/api/bridge/sign-to-speech", { url: "https://example.invalid/clip.mp4", mimeType: "video/mp4" });
    assert.equal(res.status, 400, "url field rejected 400");
    assert.equal(json.error.code, "invalid_parameter");
  }
  ok("direction A url field ignored/rejected 400");

  // Direction B: typed English -> avatar signing + captions
  const bInput = "Welcome! Please wait here for five minutes.";
  const { res: bRes, json: b } = await post("/api/bridge/english-to-sign", { text: bInput, avatar: "default-female" });
  assert.equal(bRes.status, 200);
  const gen = b.generation;
  assert.equal(gen.object, "sign.generation");
  assert.equal(gen.status, "completed");
  assert.equal(gen.avatar, "default-female");
  assert.ok(gen.output?.file_id, "output.file_id");
  assert.ok(gen.output?.url, "output.url");
  assert.equal(gen.output.mime_type, "video/mp4");
  assert.ok(gen.output.duration_sec > 0);
  assert.ok(gen.segments?.length > 0);
  const covered = gen.segments.map((s) => s.text || "").join(" ");
  assert.ok(covered.includes("Welcome") && covered.includes("five minutes"), "segments cover input");
  ok("direction B typed english-to-sign generation+captions");

  // Direction B: spoken audio -> transcription -> avatar signing
  const { res: cRes, json: c } = await post("/api/bridge/audio-to-sign", { audioPresetId: "audio_welcome" });
  assert.equal(cRes.status, 200);
  assert.equal(c.transcription.object, "audio.transcription");
  assert.equal(c.transcription.status, "completed");
  assert.equal(c.generation.object, "sign.generation");
  assert.ok(c.generation.segments?.length > 0);
  ok("direction B audio-to-sign transcription+generation");

  // Direction B audio: valid base64 succeeds; disallowed mime rejected
  {
    const { res: res2, json: j2 } = await post("/api/bridge/audio-to-sign", { dataBase64: Buffer.from("mock-audio").toString("base64"), mimeType: "audio/webm;codecs=opus", avatar: "default-female" });
    assert.equal(res2.status, 200, "audio base64 200");
    assert.equal(j2.transcription.status, "completed");
    assert.equal(j2.generation.status, "completed");
  }
  ok("direction B audio base64 audio/webm succeeds");
  {
    const { res: res3 } = await post("/api/bridge/audio-to-sign", { dataBase64: Buffer.from("plain").toString("base64"), mimeType: "text/plain" });
    assert.equal(res3.status, 415, "disallowed audio mime 415");
  }
  ok("direction B disallowed mime text/plain rejected 415");

  // body size limit on english-to-sign (64KB)
  {
    const bigRes = await fetch(`${base}/api/bridge/english-to-sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(70000) }),
    });
    const bigJson = await bigRes.json().catch(() => null);
    assert.equal(bigRes.status, 413, "oversized body 413");
    assert.equal(bigJson?.error?.code, "body_too_large");
  }
  ok("body >64KB to english-to-sign rejected 413 body_too_large");

  // 500 leak check: malformed percent-encoding throws inside handler; response must be generic
  {
    const r = await fetch(`${base}/%E0%A4%A`);
    const text = await r.text();
    assert.equal(r.status, 500, "malformed url 500");
    assert.ok(text.includes("Internal server error"), "generic 500 message");
    assert.ok(!text.includes("stack") && !text.includes("URIError") && !text.includes("malformed"), "no stack/internal leak");
  }
  ok("unexpected error returns generic 500 without stack leak");

  // input validation
  const { res: vRes, json: v } = await post("/api/bridge/english-to-sign", { text: "" });
  assert.equal(vRes.status, 400);
  assert.equal(v.error.code, "invalid_parameter");
  ok("empty english text rejected 400 invalid_parameter");

  // static UI compliance (files on disk)
  for (const rel of ["../public/index.html", "../public/app.js", "../public/styles.css"]) {
    const text = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.ok(!text.includes("\u2014"), `${rel} em dash`);
    for (const bad of ["Get Started", "Learn More", "Try Now"]) assert.ok(!text.includes(bad), `${rel} generic CTA ${bad}`);
    assert.ok(!/(?:href|src)\s*=\s*["']https?:\/\//.test(text), `${rel} external asset url`);
    assert.ok(!/@import\s+url\(\s*["']?https?:\/\//.test(text), `${rel} external css import`);
  }
  {
    const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
    assert.ok(html.includes("<title>Sign-Speak Front-Desk Bridge</title>"), "index title");
  }
  ok("static UI: zero em dash/CTA/external assets, title ok");

  // deploy kit present, no real key patterns
  {
    const svc = await readFile(new URL("../deploy/signspeak.service", import.meta.url), "utf8");
    const envEx = await readFile(new URL("../deploy/signspeak.env.example", import.meta.url), "utf8");
    assert.ok(!/s8k_(sk|admin)_[A-Za-z0-9_-]{8,}/.test(svc + envEx), "deploy files contain a real key pattern");
  }
  ok("deploy/signspeak.service and .env.example exist, no real key patterns");
} finally {
  server.close();
}

// Per-IP rate limit on an ephemeral server (limit 2/min): 3rd request -> 429 + Retry-After
{
  const limited = createServer({ ...cfg, rateLimitPerMin: 2, dailyRequestCap: 100000 });
  await new Promise((r) => limited.listen(0, "127.0.0.1", r));
  const limitedBase = `http://127.0.0.1:${limited.address().port}`;
  try {
    const send = () => fetch(`${limitedBase}/api/bridge/english-to-sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello front desk" }),
    });
    assert.equal((await send()).status, 200, "rate req1 200");
    assert.equal((await send()).status, 200, "rate req2 200");
    const third = await send();
    assert.equal(third.status, 429, "rate req3 429");
    const thirdJson = await third.json();
    assert.equal(thirdJson.error.code, "rate_limit_exceeded");
    assert.ok(third.headers.get("retry-after"), "Retry-After present");
  } finally {
    limited.close();
  }
  ok("per-IP rate limit: 3rd request 429 rate_limit_exceeded with Retry-After");
}

// Daily global cap on an ephemeral server (cap 1): 2nd request -> 429 daily_cap_exceeded
{
  const capped = createServer({ ...cfg, rateLimitPerMin: 0, dailyRequestCap: 1 });
  await new Promise((r) => capped.listen(0, "127.0.0.1", r));
  const cappedBase = `http://127.0.0.1:${capped.address().port}`;
  try {
    const send = () => fetch(`${cappedBase}/api/bridge/english-to-sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hello front desk" }),
    });
    assert.equal((await send()).status, 200, "cap req1 200");
    const second = await send();
    assert.equal(second.status, 429, "cap req2 429");
    const secondJson = await second.json();
    assert.equal(secondJson.error.code, "daily_cap_exceeded");
  } finally {
    capped.close();
  }
  ok("daily cap: 2nd request 429 daily_cap_exceeded");
}

// Real-mode missing-key guard (no network: requireKey throws before fetch)
const real = createSignSpeakClient({ mode: "real", baseUrl: "https://api.sign-speak.com/v1", apiKey: "" });
const expectMissingKey = async (label, promise) => {
  await assert.rejects(promise, (e) => e.status === 401 && e.code === "missing_api_key", label);
};
await expectMissingKey("translateSign", real.translateSign({ url: "https://example.invalid/clip.mp4" }));
await expectMissingKey("generateSign", real.generateSign({ text: "hello" }));
await expectMissingKey("textToSpeech", real.textToSpeech({ input: "hello" }));
await expectMissingKey("transcribeAudio", real.transcribeAudio({ url: "https://example.invalid/audio.mp3" }));
ok("real-mode missing key: 4 methods reject 401 missing_api_key");

// --- Live-shape alignment checks ---
const LIVE_KEYS = ["object", "id", "model", "avatar", "size", "background", "background_color", "status", "created_at", "started_at", "completed_at", "error", "metadata", "output", "segments", "usage"].sort();
const sortedKeys = (o) => Object.keys(o).sort();
const mockGen = await createSignSpeakClient(cfg).generateSign({ text: "hello front desk" });
assert.equal(mockGen.object, "sign.generation");
assert.ok(mockGen.id.startsWith("slggen_"), mockGen.id);
assert.equal(mockGen.model, "slg.2.sm");
assert.equal(mockGen.avatar, "default-female");
assert.equal(mockGen.size, "720p");
assert.equal(mockGen.status, "completed");
assert.deepEqual(sortedKeys(mockGen.output), ["duration_sec", "expires_at", "file_id", "mime_type", "url"]);
assert.equal(mockGen.output.mime_type, "video/mp4");
assert.ok(Array.isArray(mockGen.segments));
assert.ok(!("gloss_hint" in mockGen) && !("avatar_id" in mockGen));
assert.deepEqual(sortedKeys(mockGen), LIVE_KEYS);
ok("mock generateSign matches live 200 shape");

const fixtures = JSON.parse(await readFile(new URL("../fixtures/mock-data.json", import.meta.url), "utf8"));
const q = fixtures.generationFixtures.queued;
const c = fixtures.generationFixtures.completed;
assert.deepEqual(sortedKeys(q), LIVE_KEYS);
assert.deepEqual(sortedKeys(c), LIVE_KEYS);
assert.equal(q.object, "sign.generation"); assert.ok(q.id.startsWith("slggen_"));
assert.equal(q.model, "slg.2.sm"); assert.equal(q.avatar, "default-female"); assert.equal(q.size, "720p");
assert.equal(q.background, "original"); assert.equal(q.background_color, null); assert.equal(q.status, "queued");
assert.equal(q.started_at, null); assert.equal(q.completed_at, null); assert.equal(q.error, null);
assert.equal(q.metadata, null); assert.equal(q.output, null); assert.deepEqual(q.segments, []); assert.equal(q.usage, null);
assert.equal(c.status, "completed"); assert.ok(c.started_at && c.completed_at);
assert.deepEqual(sortedKeys(c.output), ["duration_sec", "expires_at", "file_id", "mime_type", "url"]);
assert.equal(c.output.mime_type, "video/mp4");
assert.ok(Array.isArray(c.segments)); assert.deepEqual(sortedKeys(c.usage), ["input_seconds"]);
assert.ok(!("gloss_hint" in c) && !("avatar_id" in c) && !("gloss_hint" in q));
const avatarIds = fixtures.avatars.map((a) => a.id);
for (const id of ["default-female", "default-male", "v2-subject-1", "v2-subject-2", "v2-subject-3"]) assert.ok(avatarIds.includes(id), id);
ok("fixtures generationFixtures queued/completed + 5 avatars match live");

// --- Loopback real-mode checks (no external network) ---
function genShape(status, id) {
  return { object: "sign.generation", id, model: "slg.2.sm", avatar: "default-female", size: "720p", background: "original", background_color: null, status, created_at: "2026-01-01T00:00:00.000Z", started_at: status === "completed" ? "2026-01-01T00:00:00.000Z" : null, completed_at: status === "completed" ? "2026-01-01T00:00:01.000Z" : null, error: null, metadata: null, output: status === "completed" ? { duration_sec: 1.8, expires_at: "2026-01-02T00:00:00.000Z", file_id: "file_1", mime_type: "video/mp4", url: "https://placeholder.invalid/x.mp4" } : null, segments: status === "completed" ? [{ id: "seg_1", start: 0, end: 1.8, text: "hello front desk" }] : [], usage: status === "completed" ? { input_seconds: 1.8 } : null };
}
const captured = [];
let genPolls = 0;
let stuckPolls = 0;
const fake = createHttpServer(async (req, res) => {
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks).toString("utf8");
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch {}
  captured.push({ method: req.method, url: req.url, body });
  const json = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  if (req.method === "POST" && req.url === "/sign/generations") {
    if (body?.input?.text === "__stuck__") return json(202, genShape("queued", "slggen_stuck"));
    return json(202, genShape("queued", "slggen_loop1"));
  }
  if (req.method === "GET" && req.url === "/sign/generations/slggen_stuck") { stuckPolls++; return json(200, genShape("queued", "slggen_stuck")); }
  if (req.method === "GET" && req.url === "/sign/generations/slggen_loop1") { genPolls++; return json(200, genPolls >= 1 ? genShape("completed", "slggen_loop1") : genShape("queued", "slggen_loop1")); }
  if (req.method === "POST" && req.url === "/sign/translations") return json(200, { id: "slrtx_1", object: "sign.translation", status: "completed", input: body?.input });
  if (req.method === "POST" && req.url === "/audio/speech") { res.writeHead(200, { "Content-Type": "audio/mpeg" }); return res.end(Buffer.from([0xff, 0xfb, 1, 2])); }
  if (req.method === "POST" && req.url === "/audio/transcriptions") return json(200, { id: "asrtx_1", object: "audio.transcription", status: "completed", input: body?.input });
  return json(404, { error: { type: "api_error", code: "not_found", message: "nf", param: null }, request_id: "fake" });
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const fakeBase = `http://127.0.0.1:${fake.address().port}`;
try {
  captured.length = 0; genPolls = 0;
  const realClient = createSignSpeakClient({ mode: "real", baseUrl: fakeBase, apiKey: "test-dummy-key", pollIntervalMs: 5, pollMaxAttempts: 3 });
  const done = await realClient.generateSign({ text: "hello front desk" });
  assert.equal(done.status, "completed");
  const post = captured.find((x) => x.method === "POST" && x.url === "/sign/generations");
  assert.deepEqual(sortedKeys(post.body), ["avatar", "input", "model"]);
  assert.equal(post.body.model, "slg.2.sm");
  assert.deepEqual(post.body.input, { text: "hello front desk" });
  assert.equal(post.body.avatar, "default-female");
  assert.ok(!("avatar_id" in post.body));
  assert.ok(captured.some((x) => x.method === "GET" && x.url === "/sign/generations/slggen_loop1"));
  ok("real generateSign sends {model,input,avatar} and polls to completed");

  assert.equal(loadConfig({ SIGNSPEAK_SLG_MODEL: "slg.3.md" }).slgModel, "slg.3.md");
  captured.length = 0; genPolls = 0;
  const custom = createSignSpeakClient({ mode: "real", baseUrl: fakeBase, apiKey: "test-dummy-key", pollIntervalMs: 5, pollMaxAttempts: 3, slgModel: loadConfig({ SIGNSPEAK_SLG_MODEL: "slg.3.md" }).slgModel });
  await custom.generateSign({ text: "hello front desk" });
  assert.equal(captured.find((x) => x.url === "/sign/generations").body.model, "slg.3.md");
  ok("SIGNSPEAK_SLG_MODEL configures slgModel and is sent");

  captured.length = 0; stuckPolls = 0;
  const stuckClient = createSignSpeakClient({ mode: "real", baseUrl: fakeBase, apiKey: "test-dummy-key", pollIntervalMs: 5, pollMaxAttempts: 3 });
  await assert.rejects(stuckClient.generateSign({ text: "__stuck__" }), (e) => e instanceof SignSpeakError && e.status === 504 && e.code === "poll_timeout");
  assert.equal(stuckPolls, 3);
  ok("bounded polling rejects 504 poll_timeout after pollMaxAttempts GETs");

  captured.length = 0;
  await realClient.translateSign({ url: "https://example.invalid/c.mp4" });
  await realClient.textToSpeech({ input: "hello" });
  await realClient.transcribeAudio({ url: "https://example.invalid/a.mp3" });
  assert.equal(captured.find((x) => x.url === "/sign/translations").body.model, "iris.5.glance");
  assert.equal(captured.find((x) => x.url === "/audio/speech").body.model, "tts.1");
  assert.equal(captured.find((x) => x.url === "/audio/transcriptions").body.model, "asr.1");
  ok("translateSign/textToSpeech/transcribeAudio send default models");
} finally {
  fake.close();
}

console.log(`self-check ok ${base} (${passed} checks passed)`);
