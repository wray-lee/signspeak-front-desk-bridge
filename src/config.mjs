function intEnv(env, key, fallback, { allowZero = false } = {}) {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n)) return fallback;
  if (allowZero ? n < 0 : n <= 0) return fallback;
  return n;
}

export function loadConfig(env = process.env) {
  return {
    mode: env.SIGNSPEAK_MODE === "real" ? "real" : "mock",
    host: env.HOST || "127.0.0.1",
    port: intEnv(env, "PORT", 3847),
    baseUrl: (env.SIGNSPEAK_BASE_URL || "https://api.sign-speak.com/v1").replace(/\/+$/, ""),
    apiKey: env.SIGNSPEAK_API_KEY || "",
    pollIntervalMs: intEnv(env, "SIGNSPEAK_POLL_INTERVAL_MS", 1500),
    pollTimeoutMs: intEnv(env, "SIGNSPEAK_POLL_TIMEOUT_MS", 120000),
    pollMaxAttempts: intEnv(env, "SIGNSPEAK_POLL_MAX_ATTEMPTS", 60),
    slgModel: env.SIGNSPEAK_SLG_MODEL || "slg.2.sm",
    slrModel: env.SIGNSPEAK_SLR_MODEL || "iris.5.glance",
    ttsModel: env.SIGNSPEAK_TTS_MODEL || "tts.1",
    asrModel: env.SIGNSPEAK_ASR_MODEL || "asr.1",
    rateLimitPerMin: intEnv(env, "RATE_LIMIT_PER_MIN", 10, { allowZero: true }),
    dailyRequestCap: intEnv(env, "DAILY_REQUEST_CAP", 200),
    maxMediaBytes: intEnv(env, "MAX_MEDIA_BYTES", 4 * 1024 * 1024),
    trustProxy: env.TRUST_PROXY === "1",
  };
}

export function publicConfigSummary(cfg) {
  return {
    mode: cfg.mode,
    baseUrl: cfg.baseUrl,
    keyConfigured: Boolean(cfg.apiKey),
    limits: {
      rateLimitPerMin: cfg.rateLimitPerMin,
      dailyRequestCap: cfg.dailyRequestCap,
      maxMediaBytes: cfg.maxMediaBytes,
    },
  };
}
