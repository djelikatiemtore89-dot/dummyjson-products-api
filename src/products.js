import { HttpError } from './errors.js';

export const DEFAULT_LIMIT = 30;
export const MAX_LIMIT = 100;
export const DEFAULT_SKIP = 0;

function readNonNegativeInteger(raw, name, message) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new HttpError(400, message);
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new HttpError(400, message);
  }

  return value;
}

export function parsePagination(query = {}) {
  const limitMessage = `Le paramètre "limit" doit être un entier compris entre 1 et ${MAX_LIMIT}.`;
  const skipMessage = 'Le paramètre "skip" doit être un entier supérieur ou égal à 0.';

  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    limit = readNonNegativeInteger(query.limit, 'limit', limitMessage);
    if (limit < 1 || limit > MAX_LIMIT) {
      throw new HttpError(400, limitMessage);
    }
  }

  let skip = DEFAULT_SKIP;
  if (query.skip !== undefined) {
    skip = readNonNegativeInteger(query.skip, 'skip', skipMessage);
  }

  return { limit, skip };
}

export function createProductsHandler({ products }) {
  return async function getProducts(req, res, next) {
    try {
      const { limit, skip } = parsePagination(req.query);

      const [total, documents] = await Promise.all([
        products.countDocuments({}),
        products
          .find({}, { projection: { _id: 0 } })
          .sort({ id: 1 })
          .skip(skip)
          .limit(limit)
          .toArray(),
      ]);

      res.json({
        products: documents,
        total,
        skip,
        limit,
      });
    } catch (error) {
      next(error);
    }
  };
}
