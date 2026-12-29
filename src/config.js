const DEFAULTS = Object.freeze({
  port: 3000,
  mongoUri: 'mongodb://127.0.0.1:27017',
  mongoDb: 'products_api',
  redisUrl: 'redis://127.0.0.1:6379',
  cacheTtlSeconds: 60,
  dummyJsonUrl: 'https://dummyjson.com/products',
  dummyJsonTimeoutMs: 10000,
  seedPageSize: 100,
});

function readString(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  return String(raw).trim();
}

function readInteger(env, name, fallback, { min, max }) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = String(raw).trim();

  if (!/^\d+$/.test(value)) {
    throw new Error(`La variable ${name} doit être un entier.`);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`La variable ${name} doit être comprise entre ${min} et ${max}.`);
  }

  return parsed;
}

function readHttpUrl(env, name, fallback) {
  const value = readString(env, name, fallback);

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`La variable ${name} doit être une URL valide.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`La variable ${name} doit utiliser le protocole http ou https.`);
  }

  return value;
}

export function loadConfig(env = process.env) {
  return Object.freeze({
    port: readInteger(env, 'PORT', DEFAULTS.port, { min: 1, max: 65535 }),
    mongoUri: readString(env, 'MONGODB_URI', DEFAULTS.mongoUri),
    mongoDb: readString(env, 'MONGODB_DB', DEFAULTS.mongoDb),
    redisUrl: readString(env, 'REDIS_URL', DEFAULTS.redisUrl),
    cacheTtlSeconds: readInteger(env, 'CACHE_TTL_SECONDS', DEFAULTS.cacheTtlSeconds, {
      min: 1,
      max: 31536000,
    }),
    dummyJsonUrl: readHttpUrl(env, 'DUMMYJSON_URL', DEFAULTS.dummyJsonUrl),
    dummyJsonTimeoutMs: readInteger(env, 'DUMMYJSON_TIMEOUT_MS', DEFAULTS.dummyJsonTimeoutMs, {
      min: 1,
      max: 120000,
    }),
    seedPageSize: readInteger(env, 'SEED_PAGE_SIZE', DEFAULTS.seedPageSize, {
      min: 1,
      max: 100,
    }),
  });
}
