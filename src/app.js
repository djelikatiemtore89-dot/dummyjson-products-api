import express from 'express';
import { createProductsCache, PRODUCTS_CACHE_PREFIX } from './cache.js';
import { HttpError } from './errors.js';
import { createProductsHandler } from './products.js';
import { createSeedHandler } from './seed.js';

export function createApp({
  products,
  redis,
  config,
  fetchImpl = fetch,
  logger = console,
}) {
  const app = express();
  app.disable('x-powered-by');

  const productsCache = createProductsCache({
    redis,
    ttlSeconds: config.cacheTtlSeconds,
    logger,
  });

  const productsHandler = createProductsHandler({ products });

  const seedHandler = createSeedHandler({
    products,
    redis,
    config,
    fetchImpl,
  });

  // Le middleware s'applique à toute URL commençant par /products et utilise
  // l'URL complète (chemin + query string) comme clé de cache.
  app.use(PRODUCTS_CACHE_PREFIX, productsCache);

  app.get('/products', productsHandler);

  // GET est pratique depuis un navigateur/curl, POST est également accepté.
  app.get('/seed/products', seedHandler);
  app.post('/seed/products', seedHandler);

  app.use((req, res) => {
    res.status(404).json({ error: 'Route introuvable.' });
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) {
      return next(error);
    }

    if (error instanceof HttpError) {
      return res.status(error.status).json({ error: error.message });
    }

    logger.error(error);
    return res.status(500).json({ error: 'Erreur interne du serveur.' });
  });

  return app;
}
