import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createServer } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";
import { createSignSpeakClient, SignSpeakError } from "../src/signspeak-client.mjs";

const cfg = { ...loadConfig(process.env), mode: "mock", port: 0, apiKey: "" };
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

  // presets
  const presetsRes = await fetch(`${base}/api/presets`);
  const presets = await presetsRes.json();
  assert.equal(presetsRes.status, 200);
  assert.ok(presets.signClips.length >= 3, ">=3 sign clips");
  assert.equal(presets.avatars.object, "list");
  assert.ok(presets.avatars.data.some((a) => a.id === "default-female"), "default-female avatar");
  ok("/api/presets >=3 clips avatars list default-female");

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
  await assertDirectionA({ fileName: "visitor-clip.mp4", mimeType: "video/mp4" }, "direction A uploaded placeholder translation+TTS");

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

  // input validation
  const { res: vRes, json: v } = await post("/api/bridge/english-to-sign", { text: "" });
  assert.equal(vRes.status, 400);
  assert.equal(v.error.code, "invalid_parameter");
  ok("empty english text rejected 400 invalid_parameter");
} finally {
  server.close();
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
