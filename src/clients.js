import { MongoClient } from 'mongodb';
import { createClient } from 'redis';

export async function connectToMongo({ mongoUri, mongoDb }) {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 10000 });

  try {
    await client.connect();
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }

  const db = client.db(mongoDb);
  return { client, db, products: db.collection('products') };
}

export async function connectToRedis({ redisUrl }) {
  const client = createClient({
    url: redisUrl,
    // Les commandes échouent immédiatement quand Redis est hors ligne :
    // l'API peut ainsi se rabattre sur MongoDB au lieu de rester bloquée.
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (retries) => {
        if (retries >= 5) return new Error('Redis est indisponible.');
        return Math.min((retries + 1) * 200, 1000);
      },
    },
  });

  client.on('error', (error) => {
    console.error(`[redis] ${error.message}`);
  });

  await client.connect();
  return client;
}

export async function closeRedis(client) {
  if (client?.isOpen) {
    await client.close();
  }
}
