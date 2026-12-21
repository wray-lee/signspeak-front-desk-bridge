// Guarded live probe of the remaining endpoints, chained so no external media is needed:
// text -> /sign/generations (avatar mp4 url) -> /sign/translations; text -> /audio/speech (mp3) -> /audio/transcriptions.
// Requires SIGNSPEAK_MODE=real + SIGNSPEAK_API_KEY in env. Never prints the key.
import { loadConfig } from "../src/config.mjs";
import { createSignSpeakClient } from "../src/signspeak-client.mjs";

const cfg = loadConfig();
if (cfg.mode !== "real" || !cfg.apiKey) {
  console.error("live-probe-io refused: needs SIGNSPEAK_MODE=real and SIGNSPEAK_API_KEY");
  process.exit(1);
}
const c = createSignSpeakClient(cfg);
const TEXT = "Hello, welcome to the front desk. How can I help you?";
let fails = 0;
async function step(name, fn) {
  const t = Date.now();
  try {
    const out = await fn();
    console.log(`OK ${name} ${Date.now() - t}ms ${out}`);
    return true;
  } catch (e) {
    fails++;
    console.log(`FAIL ${name} ${Date.now() - t}ms status=${e.status ?? "?"} ${JSON.stringify(e.body?.error ?? e.message)}`);
    return false;
  }
}

let videoUrl = null;
await step("generate", async () => {
  const g = await c.generateSign({ text: TEXT });
  videoUrl = g.output?.url;
  return `status=${g.status} dur=${g.output?.duration_sec} hasUrl=${Boolean(videoUrl)}`;
});
if (videoUrl) {
  await step("translate(url)", async () => {
    const t = await c.translateSign({ url: videoUrl });
    return `status=${t.status} model=${t.model} text=${JSON.stringify(t.text)} conf=${t.confidence}`;
  });
}

let mp3 = null;
await step("speech", async () => {
  mp3 = await c.textToSpeech({ input: TEXT });
  return `bytes=${mp3.length} head=${mp3.subarray(0, 4).toString("hex")}`;
});
if (mp3) {
  await step("transcribe(data)", async () => {
    const r = await c.transcribeAudio({ dataBase64: mp3.toString("base64"), mimeType: "audio/mpeg" });
    return `status=${r.status} text=${JSON.stringify(r.text)}`;
  });
}
process.exit(fails ? 1 : 0);
