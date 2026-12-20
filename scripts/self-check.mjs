import { createServer } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";

const cfg = { ...loadConfig(process.env), mode: "mock", port: 0 };
const server = createServer(cfg);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
try {
  const health = await (await fetch(`${base}/api/health`)).json();
  if (!health.ok) throw new Error("health failed");
  const presets = await (await fetch(`${base}/api/presets`)).json();
  if (!presets.signClips?.length) throw new Error("no presets");
  const a = await (await fetch(`${base}/api/bridge/sign-to-speech`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clipId: "clip_checkin" }),
  })).json();
  if (a.direction !== "A" || !a.speech?.audioId) throw new Error("direction A failed");
  const audio = await fetch(`${base}${a.speech.audioUrl}`);
  if (!audio.ok) throw new Error("audio fetch failed");
  const b = await (await fetch(`${base}/api/bridge/english-to-sign`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Hello, where is the meeting room?" }),
  })).json();
  if (b.direction !== "B") throw new Error("direction B failed");
  console.log("self-check ok", base);
} finally {
  server.close();
}
