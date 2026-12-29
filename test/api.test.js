import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { invalidateProductsCache } from '../src/cache.js';
import { closeRedis, connectToMongo, connectToRedis } from '../src/clients.js';
import { loadConfig } from '../src/config.js';

const MONGO_URI = process.env.TEST_MONGODB_URI ?? 'mongodb://127.0.0.1:27017';
const REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/15';
const DB_NAME = `products_api_test_${process.pid}_${Date.now()}`;
const TTL_SECONDS = 30;

const upstreamProducts = Array.from({ length: 5 }, (_, index) => ({
  id: index + 1,
  title: `Produit ${index + 1}`,
  description: `Description du produit ${index + 1}`,
  price: (index + 1) * 10,
  category: 'test',
  tags: ['test', `tag-${index + 1}`],
}));

let fakeUpstream = null;
let app = null;
let mongo = null;
let redis = null;
let config = null;
const upstreamQueries = [];

before(async () => {
  fakeUpstream = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const limit = Number(url.searchParams.get('limit') ?? 30);
    const skip = Number(url.searchParams.get('skip') ?? 0);

    upstreamQueries.push({
      limit: url.searchParams.get('limit'),
      skip: url.searchParams.get('skip'),
    });

    const products =
      limit === 0
        ? upstreamProducts.slice(skip)
        : upstreamProducts.slice(skip, skip + limit);

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        products,
        total: upstreamProducts.length,
        skip,
        limit,
      }),
    );
  });

  await new Promise((resolve) => fakeUpstream.listen(0, '127.0.0.1', resolve));
  const { port } = fakeUpstream.address();

  config = loadConfig({
    MONGODB_URI: MONGO_URI,
    MONGODB_DB: DB_NAME,
    REDIS_URL,
    CACHE_TTL_SECONDS: String(TTL_SECONDS),
    DUMMYJSON_URL: `http://127.0.0.1:${port}/products`,
    DUMMYJSON_TIMEOUT_MS: '5000',
    SEED_PAGE_SIZE: '2',
  });

  mongo = await connectToMongo(config);
  redis = await connectToRedis(config);

  await mongo.db.dropDatabase();
  await invalidateProductsCache(redis);

  app = createApp({
    products: mongo.products,
    redis,
    config,
  });
});

after(async () => {
  try {
    if (redis) await invalidateProductsCache(redis);
  } finally {
    await closeRedis(redis).catch(() => {});
    if (mongo) {
      await mongo.db.dropDatabase().catch(() => {});
      await mongo.client.close().catch(() => {});
    }
    if (fakeUpstream) {
      await new Promise((resolve) => fakeUpstream.close(resolve));
    }
  }
});

test('GET /products sur une base vide : MISS puis HIT, avec cache et duration', async () => {
  const first = await request(app).get('/products');

  assert.equal(first.status, 200);
  assert.deepEqual(first.body.products, []);
  assert.equal(first.body.total, 0);
  assert.equal(first.body.limit, 30);
  assert.equal(first.body.skip, 0);
  assert.equal(first.body.cache, 'MISS');
  assert.equal(typeof first.body.duration, 'number');
  assert.ok(first.body.duration >= 0);

  assert.equal(await redis.exists('/products'), 1);
  const ttl = await redis.ttl('/products');
  assert.ok(ttl > 0 && ttl <= TTL_SECONDS);

  const cachedPayload = JSON.parse(await redis.get('/products'));
  assert.deepEqual(cachedPayload, {
    products: [],
    total: 0,
    skip: 0,
    limit: 30,
  });

  const second = await request(app).get('/products');

  assert.equal(second.status, 200);
  assert.deepEqual(second.body.products, []);
  assert.equal(second.body.cache, 'HIT');
  assert.equal(typeof second.body.duration, 'number');
  assert.ok(second.body.duration >= 0);
});

test('GET /seed/products importe tous les produits en paginant et invalide le cache', async () => {
  const startIndex = upstreamQueries.length;
  const response = await request(app).get('/seed/products');

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    message: 'Seed terminé.',
    fetched: 5,
    inserted: 5,
    existing: 0,
  });

  assert.deepEqual(upstreamQueries.slice(startIndex), [
    { limit: '2', skip: '0' },
    { limit: '2', skip: '2' },
    { limit: '2', skip: '4' },
  ]);

  assert.equal(await mongo.products.countDocuments(), 5);

  const stored = await mongo.products.findOne({ _id: 1 });
  assert.equal(stored.id, 1);
  assert.equal(stored.title, 'Produit 1');
  assert.equal(stored.price, 10);
  assert.deepEqual(stored.tags, ['test', 'tag-1']);

  // La réponse vide mise en cache avant le seed ne doit plus exister.
  assert.equal(await redis.exists('/products'), 0);

  const list = await request(app).get('/products');
  assert.equal(list.status, 200);
  assert.equal(list.body.total, 5);
  assert.equal(list.body.cache, 'MISS');
  assert.deepEqual(
    list.body.products.map((product) => product.id),
    [1, 2, 3, 4, 5],
  );
  assert.ok(list.body.products.every((product) => !('_id' in product)));
});

test('POST /seed/products est idempotent : aucun doublon créé', async () => {
  const startIndex = upstreamQueries.length;
  const response = await request(app).post('/seed/products');

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    message: 'Seed terminé.',
    fetched: 5,
    inserted: 0,
    existing: 5,
  });

  assert.equal(upstreamQueries.length - startIndex, 3);
  assert.equal(await mongo.products.countDocuments(), 5);
});

test('GET /products?limit&skip : pagination MongoDB puis HIT sur la même URL', async () => {
  const path = '/products?limit=2&skip=1';
  const first = await request(app).get(path);

  assert.equal(first.status, 200);
  assert.equal(first.body.cache, 'MISS');
  assert.equal(typeof first.body.duration, 'number');
  assert.ok(first.body.duration >= 0);
  assert.equal(first.body.total, 5);
  assert.equal(first.body.limit, 2);
  assert.equal(first.body.skip, 1);
  assert.deepEqual(
    first.body.products.map((product) => product.id),
    [2, 3],
  );
  assert.ok(first.body.products.every((product) => !('_id' in product)));

  assert.equal(await redis.exists(path), 1);
  const ttl = await redis.ttl(path);
  assert.ok(ttl > 0 && ttl <= TTL_SECONDS);

  const cachedPayload = JSON.parse(await redis.get(path));
  assert.equal(cachedPayload.cache, undefined);
  assert.equal(cachedPayload.duration, undefined);

  const second = await request(app).get(path);

  assert.equal(second.status, 200);
  assert.equal(second.body.cache, 'HIT');
  assert.equal(typeof second.body.duration, 'number');
  assert.ok(second.body.duration >= 0);
  assert.deepEqual(second.body.products, first.body.products);
  assert.equal(second.body.total, first.body.total);
  assert.equal(second.body.limit, first.body.limit);
  assert.equal(second.body.skip, first.body.skip);
});

test("la clé de cache est l'URL exacte : un autre ordre des paramètres est un MISS", async () => {
  const reversedPath = '/products?skip=1&limit=2';
  const first = await request(app).get(reversedPath);

  assert.equal(first.status, 200);
  assert.equal(first.body.cache, 'MISS');
  assert.deepEqual(
    first.body.products.map((product) => product.id),
    [2, 3],
  );
  assert.equal(await redis.exists(reversedPath), 1);

  const second = await request(app).get(reversedPath);
  assert.equal(second.body.cache, 'HIT');
});

test('les paramètres limit et skip invalides renvoient 400 avec cache MISS et duration', async () => {
  const invalidPaths = [
    '/products?limit=0',
    '/products?limit=101',
    '/products?limit=abc',
    '/products?limit=1.5',
    '/products?limit=',
    '/products?skip=-1',
    '/products?skip=1.5',
    '/products?skip=abc',
    '/products?limit=1&limit=2',
  ];

  for (const path of invalidPaths) {
    const response = await request(app).get(path);

    assert.equal(response.status, 400, path);
    assert.equal(typeof response.body.error, 'string', path);
    assert.equal(response.body.cache, 'MISS', path);
    assert.equal(typeof response.body.duration, 'number', path);
    assert.ok(response.body.duration >= 0, path);
    assert.equal(await redis.exists(path), 0, path);
  }

  const valid = await request(app).get('/products?limit=100&skip=0');
  assert.equal(valid.status, 200);
  assert.equal(valid.body.products.length, 5);
});

test('un nouveau seed invalide toutes les URL /products en cache', async () => {
  const path = '/products?limit=3&skip=0';

  assert.equal((await request(app).get(path)).body.cache, 'MISS');
  assert.equal((await request(app).get(path)).body.cache, 'HIT');

  const seed = await request(app).get('/seed/products');
  assert.equal(seed.status, 200);
  assert.equal(seed.body.inserted, 0);
  assert.equal(seed.body.existing, 5);

  assert.equal(await redis.exists(path), 0);

  const afterSeed = await request(app).get(path);
  assert.equal(afterSeed.body.cache, 'MISS');
  assert.deepEqual(
    afterSeed.body.products.map((product) => product.id),
    [1, 2, 3],
  );
});

test('une URL inconnue sous /products renvoie 404 avec cache et duration, sans être mise en cache', async () => {
  const path = '/products/inconnu';
  const response = await request(app).get(path);

  assert.equal(response.status, 404);
  assert.equal(response.body.error, 'Route introuvable.');
  assert.equal(response.body.cache, 'MISS');
  assert.equal(typeof response.body.duration, 'number');
  assert.equal(await redis.exists(path), 0);
});

test('une entrée de cache expire après le TTL configuré', async () => {
  const shortLivedApp = createApp({
    products: mongo.products,
    redis,
    config: { ...config, cacheTtlSeconds: 1 },
  });
  const path = '/products?limit=1&skip=0';

  assert.equal((await request(shortLivedApp).get(path)).body.cache, 'MISS');
  assert.equal((await request(shortLivedApp).get(path)).body.cache, 'HIT');

  await sleep(1150);

  assert.equal((await request(shortLivedApp).get(path)).body.cache, 'MISS');
});

test("une erreur DummyJSON renvoie 502 sans modifier les produits déjà stockés", async () => {
  const failingApp = createApp({
    products: mongo.products,
    redis,
    config,
    fetchImpl: async () => {
      throw new Error('panne simulée');
    },
  });

  const response = await request(failingApp).get('/seed/products');

  assert.equal(response.status, 502);
  assert.match(response.body.error, /panne simulée/);
  assert.equal(await mongo.products.countDocuments(), 5);
});
