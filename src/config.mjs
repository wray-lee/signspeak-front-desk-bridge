import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadDotEnvFile() {
  const envPath = join(rootDir, ".env");
  if (!existsSync(envPath)) return;
  let text;
  try {
    text = readFileSync(envPath, "utf8");
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

export function loadConfig(env = process.env) {
  if (env === process.env) loadDotEnvFile();
  const mode = env.SIGNSPEAK_MODE === "real" ? "real" : "mock";
  const port = Number.parseInt(env.PORT || "3847", 10);
  const pollIntervalMs = Number.parseInt(env.SIGNSPEAK_POLL_INTERVAL_MS || "1500", 10);
  const pollTimeoutMs = Number.parseInt(env.SIGNSPEAK_POLL_TIMEOUT_MS || "120000", 10);
  const pollMaxAttempts = Number.parseInt(env.SIGNSPEAK_POLL_MAX_ATTEMPTS || "60", 10);
  return {
    mode,
    baseUrl: (env.SIGNSPEAK_BASE_URL || "https://api.sign-speak.com/v1").replace(/\/+$/, ""),
    apiKey: env.SIGNSPEAK_API_KEY || "",
    port: Number.isFinite(port) && port > 0 ? port : 3847,
    pollIntervalMs: Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 1500,
    pollTimeoutMs: Number.isFinite(pollTimeoutMs) && pollTimeoutMs > 0 ? pollTimeoutMs : 120000,
    pollMaxAttempts: Number.isFinite(pollMaxAttempts) && pollMaxAttempts > 0 ? pollMaxAttempts : 60,
    slgModel: env.SIGNSPEAK_SLG_MODEL || "slg.2.sm",
    slrModel: env.SIGNSPEAK_SLR_MODEL || "iris.5.glance",
    ttsModel: env.SIGNSPEAK_TTS_MODEL || "tts.1",
    asrModel: env.SIGNSPEAK_ASR_MODEL || "asr.1",
  };
}

export function publicConfigSummary(cfg) {
  return {
    mode: cfg.mode,
    baseUrl: cfg.baseUrl,
    keyConfigured: Boolean(cfg.apiKey),
  };
}
