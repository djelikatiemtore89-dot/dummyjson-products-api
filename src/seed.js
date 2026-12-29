import { invalidateProductsCache } from './cache.js';
import { HttpError } from './errors.js';

const MAX_PAGES = 1000;

async function fetchDummyJsonPage({ apiUrl, limit, skip, timeoutMs, fetchImpl }) {
  const url = new URL(apiUrl);
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('skip', String(skip));

  let response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason =
      error?.name === 'TimeoutError'
        ? 'délai dépassé'
        : (error?.message ?? 'erreur réseau');
    throw new HttpError(502, `Impossible de récupérer les produits DummyJSON : ${reason}.`);
  }

  if (!response.ok) {
    throw new HttpError(502, `DummyJSON a répondu avec le statut HTTP ${response.status}.`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new HttpError(502, 'DummyJSON a renvoyé une réponse JSON invalide.');
  }

  if (
    payload === null ||
    typeof payload !== 'object' ||
    !Array.isArray(payload.products) ||
    !Number.isInteger(payload.total) ||
    payload.total < 0
  ) {
    throw new HttpError(502, 'La réponse de DummyJSON est inattendue.');
  }

  return payload;
}

/**
 * Récupère l'intégralité du catalogue DummyJSON en paginant sur son API.
 */
export async function fetchAllDummyJsonProducts({
  apiUrl,
  pageSize,
  timeoutMs,
  fetchImpl = fetch,
}) {
  const products = [];
  let skip = 0;
  let total = Infinity;
  let pages = 0;

  while (skip < total) {
    if (pages >= MAX_PAGES) {
      throw new HttpError(502, 'La pagination de DummyJSON semble sans fin.');
    }

    const payload = await fetchDummyJsonPage({
      apiUrl,
      limit: pageSize,
      skip,
      timeoutMs,
      fetchImpl,
    });

    pages += 1;
    total = payload.total;

    if (payload.products.length === 0) break;

    products.push(...payload.products);
    skip += payload.products.length;
  }

  return products;
}

function buildUpsertOperations(fetchedProducts) {
  return fetchedProducts.map((product, index) => {
    if (product === null || typeof product !== 'object' || Array.isArray(product)) {
      throw new HttpError(502, `Produit DummyJSON invalide à l'index ${index}.`);
    }

    const { _id, ...fields } = product;
    const id = fields.id;
    const hasValidId =
      (typeof id === 'number' && Number.isFinite(id)) ||
      (typeof id === 'string' && id.length > 0);

    if (!hasValidId) {
      throw new HttpError(
        502,
        `Le produit DummyJSON à l'index ${index} n'a pas d'identifiant valide.`,
      );
    }

    return {
      updateOne: {
        // L'identifiant DummyJSON sert de clé naturelle : un produit déjà
        // présent n'est jamais réinséré ni modifié.
        filter: { _id: id },
        update: { $setOnInsert: { ...fields, id } },
        upsert: true,
      },
    };
  });
}

/**
 * Insère uniquement les produits absents de la collection.
 */
export async function seedProducts({ products, fetchedProducts }) {
  const operations = buildUpsertOperations(fetchedProducts);

  if (operations.length === 0) {
    return { fetched: 0, inserted: 0, existing: 0 };
  }

  const result = await products.bulkWrite(operations, { ordered: false });
  const inserted = result.upsertedCount;

  return {
    fetched: fetchedProducts.length,
    inserted,
    existing: fetchedProducts.length - inserted,
  };
}

export function createSeedHandler({ products, redis, config, fetchImpl = fetch }) {
  return async function seedProductsHandler(req, res, next) {
    try {
      const fetchedProducts = await fetchAllDummyJsonProducts({
        apiUrl: config.dummyJsonUrl,
        pageSize: config.seedPageSize,
        timeoutMs: config.dummyJsonTimeoutMs,
        fetchImpl,
      });

      const summary = await seedProducts({ products, fetchedProducts });

      // Le seed peut avoir ajouté des produits : les réponses /products
      // mises en cache auparavant (y compris une liste vide) sont obsolètes.
      await invalidateProductsCache(redis);

      res.json({
        message: 'Seed terminé.',
        ...summary,
      });
    } catch (error) {
      next(error);
    }
  };
}
