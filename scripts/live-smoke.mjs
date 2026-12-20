// Guarded live smoke: requires SIGNSPEAK_MODE=real and SIGNSPEAK_API_KEY in process env.
// Never reads .env, never prints the key or Authorization header.
const apiKey = process.env.SIGNSPEAK_API_KEY;
if (process.env.SIGNSPEAK_MODE !== "real" || !Boolean(apiKey && apiKey.trim())) {
  process.stderr.write(
    "live-smoke refused: set SIGNSPEAK_MODE=real and SIGNSPEAK_API_KEY in the process environment first.\n",
  );
  process.exit(1);
}

const baseUrl = (process.env.SIGNSPEAK_BASE_URL || "https://api.sign-speak.com/v1").replace(/\/+$/, "");
const model = process.env.SIGNSPEAK_SLG_MODEL || "slg.2.sm";
const pollIntervalMs = Number(process.env.SIGNSPEAK_POLL_INTERVAL_MS) > 0
  ? Number(process.env.SIGNSPEAK_POLL_INTERVAL_MS) : 2000;
const pollMaxAttempts = Number(process.env.SIGNSPEAK_POLL_MAX_ATTEMPTS) > 0
  ? Math.floor(Number(process.env.SIGNSPEAK_POLL_MAX_ATTEMPTS)) : 15;

const headers = { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" };
const RATE_HEADERS = ["x-ratelimit-limit-requests", "x-ratelimit-remaining-requests", "x-ratelimit-reset-requests"];

function rateHeaders(res) {
  return RATE_HEADERS.map((name) => `${name}=${res.headers.get(name) ?? "null"}`).join(" ");
}

async function jsonOrNull(res) {
  return res.json().catch(() => null);
}

function idsOf(json) {
  const list = Array.isArray(json) ? json : json?.data;
  if (!Array.isArray(list)) return [];
  return list.map((x) => (typeof x === "string" ? x : x?.id)).filter(Boolean);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a) GET /models
{
  const res = await fetch(baseUrl + "/models", { headers });
  const json = await jsonOrNull(res);
  console.log(`GET /models status=${res.status} ids=${JSON.stringify(idsOf(json))} ${rateHeaders(res)}`);
}

// b) GET /avatars
{
  const res = await fetch(baseUrl + "/avatars", { headers });
  const json = await jsonOrNull(res);
  console.log(`GET /avatars status=${res.status} ids=${JSON.stringify(idsOf(json))} ${rateHeaders(res)}`);
}

// c) At most one POST /sign/generations
const postRes = await fetch(baseUrl + "/sign/generations", {
  method: "POST",
  headers,
  body: JSON.stringify({ model, input: { text: "hello front desk" }, avatar: "default-female" }),
});
const postJson = await jsonOrNull(postRes);
const generationId = postJson?.id || postJson?.generation_id;
console.log(
  `POST /sign/generations status=${postRes.status} id=${generationId ?? "null"} ` +
  `status=${postJson?.status ?? "null"} ${rateHeaders(postRes)}`,
);
if (!postRes.ok || !generationId) {
  const err = postJson?.error;
  console.error(
    `generation failed error code=${err?.code ?? "null"} type=${err?.type ?? "null"} message=${err?.message ?? "null"}`,
  );
  process.exit(1);
}

// d) Bounded poll until completed/failed/canceled
let finalStatus = null;
for (let attempt = 0; attempt < pollMaxAttempts; attempt++) {
  if (attempt > 0) await sleep(pollIntervalMs);
  const res = await fetch(`${baseUrl}/sign/generations/${encodeURIComponent(generationId)}`, { headers });
  const json = await jsonOrNull(res);
  finalStatus = json?.status ?? null;
  if (attempt === pollMaxAttempts - 1 || finalStatus === "completed" || finalStatus === "failed" || finalStatus === "canceled") {
    console.log(
      `GET /sign/generations/${generationId} status=${res.status} id=${json?.id ?? generationId} ` +
      `status=${finalStatus ?? "null"} duration_sec=${json?.output?.duration_sec ?? null} ${rateHeaders(res)}`,
    );
    break;
  }
}
if (finalStatus !== "completed") {
  console.error(`poll did not complete: final status=${finalStatus ?? "null"} attempts=${pollMaxAttempts}`);
  process.exit(1);
}
