import { performance } from 'node:perf_hooks';

export const PRODUCTS_CACHE_PREFIX = '/products';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function withoutRequestMeta(body) {
  if (!isPlainObject(body)) return body;
  const payload = { ...body };
  delete payload.cache;
  delete payload.duration;
  return payload;
}

function withRequestMeta(body, cache, duration) {
  if (!isPlainObject(body)) return body;
  return { ...body, cache, duration };
}

function elapsedMs(startedAt) {
  return Number((performance.now() - startedAt).toFixed(3));
}

/**
 * Cache HTTP basé sur l'URL d'origine de la requête.
 *
 * Pour toute URL commençant par /products :
 * - un GET dont la réponse 200 est déjà dans Redis est renvoyé avec cache: "HIT" ;
 * - sinon la requête continue vers Express/MongoDB, la réponse 200 est écrite
 *   dans Redis puis renvoyée avec cache: "MISS" ;
 * - les réponses non mises en cache (erreurs 400/404/500, autres méthodes)
 *   reçoivent également cache: "MISS" et duration.
 */
export function createProductsCache({ redis, ttlSeconds, logger = console }) {
  return async function productsCache(req, res, next) {
    const key = req.originalUrl;
    if (!key.startsWith(PRODUCTS_CACHE_PREFIX)) {
      return next();
    }

    const startedAt = performance.now();
    const canReadCache = req.method === 'GET';

    if (canReadCache) {
      let cached = null;

      try {
        cached = await redis.get(key);
      } catch (error) {
        logger.error(`[cache] Lecture impossible pour ${key} : ${error.message}`);
      }

      if (cached !== null) {
        let payload = null;

        try {
          payload = JSON.parse(cached);
        } catch {
          logger.warn(`[cache] Entrée corrompue supprimée pour ${key}.`);
          redis.unlink(key).catch((error) => {
            logger.error(`[cache] Suppression impossible pour ${key} : ${error.message}`);
          });
        }

        if (isPlainObject(payload)) {
          res.json(withRequestMeta(payload, 'HIT', elapsedMs(startedAt)));
          return;
        }
      }
    }

    const originalJson = res.json.bind(res);
    let finalized = false;

    res.json = (body) => {
      if (finalized) return res;
      finalized = true;

      const cacheable =
        canReadCache && res.statusCode === 200 && isPlainObject(body);

      if (!cacheable) {
        originalJson(withRequestMeta(body, 'MISS', elapsedMs(startedAt)));
        return res;
      }

      const payload = withoutRequestMeta(body);

      redis
        .set(key, JSON.stringify(payload), {
          expiration: { type: 'EX', value: ttlSeconds },
        })
        .catch((error) => {
          logger.error(`[cache] Écriture impossible pour ${key} : ${error.message}`);
        })
        .finally(() => {
          originalJson(withRequestMeta(payload, 'MISS', elapsedMs(startedAt)));
        });

      return res;
    };

    next();
  };
}

/**
 * Supprime toutes les entrées dont la clé commence par /products.
 * SCAN est utilisé à la place de KEYS pour ne pas bloquer Redis.
 */
export async function invalidateProductsCache(redis) {
  let deleted = 0;

  for await (const keys of redis.scanIterator({
    MATCH: `${PRODUCTS_CACHE_PREFIX}*`,
    COUNT: 100,
  })) {
    if (keys.length > 0) {
      await redis.unlink(keys);
      deleted += keys.length;
    }
  }

  return deleted;
}
