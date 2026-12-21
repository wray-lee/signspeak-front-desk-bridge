// Real-mode end-to-end check through src/server.mjs.
// Guard: requires SIGNSPEAK_MODE=real and SIGNSPEAK_API_KEY in env (injected by
// tmp/signspeak-run-smoke.mjs). Never reads .env, never prints/logs the key.
// Counts every outbound fetch to the Sign-Speak API by method; counts only.
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";
import { createServer } from "../src/server.mjs";

if (process.env.SIGNSPEAK_MODE !== "real" || !process.env.SIGNSPEAK_API_KEY?.trim()) {
  process.stderr.write("live-e2e refused: SIGNSPEAK_MODE=real and SIGNSPEAK_API_KEY required in env.\n");
  process.exit(1);
}

const cfg0 = loadConfig(process.env);
const apiBase = cfg0.baseUrl;
const counts = { POST: 0, GET: 0, other: 0 };
const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || "";
  const method = String(init?.method || input?.method || "GET").toUpperCase();
  if (url.startsWith(apiBase)) {
    if (method === "POST") counts.POST++;
    else if (method === "GET") counts.GET++;
    else counts.other++;
  }
  return origFetch(input, init);
};
const avatarGets = () => counts.GET; // avatars fetched via GET /avatars; cache check compares totals

const cfg = { ...cfg0, mode: "real", pollIntervalMs: 3000, pollTimeoutMs: 120000, rateLimitPerMin: 0, dailyRequestCap: 100000 };
const server = createServer(cfg);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

async function post(path, body) {
  const res = await origFetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { res, json: await res.json().catch(() => null) };
}

try {
  // 1. health
  {
    const res = await origFetch(`${base}/api/health`);
    const text = await res.text();
    assert.equal(res.status, 200, "health 200");
    const health = JSON.parse(text);
    assert.equal(health.mode, "real", "health mode real");
    assert.equal(health.keyConfigured, true, "health keyConfigured");
    assert.ok(!text.includes(process.env.SIGNSPEAK_API_KEY), "health leaks key");
    console.log("live-e2e health ok mode=real keyConfigured=true");
  }

  // 2. presets (twice; second call must hit avatar cache, adding no upstream GET)
  let presets;
  {
    const res = await origFetch(`${base}/api/presets`);
    assert.equal(res.status, 200, "presets 200");
    presets = await res.json();
    assert.ok(Array.isArray(presets.avatars?.data) && presets.avatars.data.length >= 1, "avatars >=1");
    assert.ok(presets.signClips.length >= 4, "signClips >=4");
    assert.ok(presets.audioClips.length >= 2, "audioClips >=2");
    const getsAfterFirst = counts.GET;
    const res2 = await origFetch(`${base}/api/presets`);
    assert.equal(res2.status, 200, "presets 2nd 200");
    await res2.json();
    assert.equal(counts.GET, getsAfterFirst, "second presets call must not fetch /avatars again (cache)");
    console.log(`live-e2e presets ok avatars=${presets.avatars.data.length} signClips=${presets.signClips.length} audioClips=${presets.audioClips.length} cacheHits=true`);
  }

  // 3. Direction A: preset sign clip -> translation + TTS speech
  {
    const t0 = Date.now();
    const { res, json } = await post("/api/bridge/sign-to-speech", { clipId: "clip_checkin", voice: "default-female" });
    const ms = Date.now() - t0;
    assert.equal(res.status, 200, `direction A status=${res.status} code=${json?.error?.code ?? "null"} message=${json?.error?.message ?? "null"}`);
    assert.equal(json.translation?.status, "completed", "translation completed");
    assert.ok(json.translation.text?.trim(), "translation text non-empty");
    assert.equal(json.speech?.isMockPlaceholder, false, "speech not mock placeholder");
    const audioRes = await origFetch(new URL(json.speech.audioUrl, base));
    assert.equal(audioRes.status, 200, "speech audio 200");
    assert.match(audioRes.headers.get("content-type") || "", /audio\/mpeg/);
    const audio = Buffer.from(await audioRes.arrayBuffer());
    assert.ok(audio.length > 1000, `speech bytes ${audio.length}`);
    console.log(`live-e2e directionA ok ms=${ms} model=${json.translation.model ?? "null"} confidence=${json.translation.confidence ?? "null"} text=${JSON.stringify(json.translation.text)} mp3_bytes=${audio.length}`);
  }

  // 4. Direction B typed: English -> signing generation
  {
    const t0 = Date.now();
    const { res, json } = await post("/api/bridge/english-to-sign", { text: "Welcome to the front desk.", avatar: "default-female" });
    const ms = Date.now() - t0;
    assert.equal(res.status, 200, `direction B typed status=${res.status} code=${json?.error?.code ?? "null"} message=${json?.error?.message ?? "null"}`);
    assert.equal(json.generation?.status, "completed", "generation completed");
    assert.ok(String(json.generation.output?.url || "").startsWith("https://"), "generation output.url https");
    console.log(`live-e2e directionB-typed ok ms=${ms} model=${json.generation.model ?? "null"} duration_sec=${json.generation.output.duration_sec ?? "null"} hasUrl=true`);
  }

  // 5. Direction B audio: spoken preset -> transcription -> signing generation
  {
    const t0 = Date.now();
    const { res, json } = await post("/api/bridge/audio-to-sign", { audioPresetId: "audio_welcome", avatar: "default-female" });
    const ms = Date.now() - t0;
    assert.equal(res.status, 200, `direction B audio status=${res.status} code=${json?.error?.code ?? "null"} message=${json?.error?.message ?? "null"}`);
    assert.equal(json.transcription?.status, "completed", "transcription completed");
    assert.ok(json.transcription.text?.trim(), "transcription text non-empty");
    assert.equal(json.generation?.status, "completed", "generation completed");
    assert.ok(String(json.generation.output?.url || "").startsWith("https://"), "generation output.url https");
    console.log(`live-e2e directionB-audio ok ms=${ms} text=${JSON.stringify(json.transcription.text)} duration_sec=${json.generation.output.duration_sec ?? "null"}`);
  }
} finally {
  server.close();
  console.log(`live-e2e ok api_calls post=${counts.POST} get=${counts.GET} total=${counts.POST + counts.GET + counts.other}`);
}
