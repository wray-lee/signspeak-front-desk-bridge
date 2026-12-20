import assert from "node:assert/strict";
import { createServer } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";
import { createSignSpeakClient } from "../src/signspeak-client.mjs";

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

console.log(`self-check ok ${base} (${passed} checks passed)`);
