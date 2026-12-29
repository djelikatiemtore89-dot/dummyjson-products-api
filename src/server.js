import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createApp } from './app.js';
import { closeRedis, connectToMongo, connectToRedis } from './clients.js';
import { loadConfig } from './config.js';

if (existsSync('.env')) {
  loadEnvFile('.env');
}

const config = loadConfig(process.env);

let mongo = null;
let redis = null;
let server = null;

try {
  mongo = await connectToMongo(config);
  redis = await connectToRedis(config);

  const app = createApp({
    products: mongo.products,
    redis,
    config,
  });

  server = await new Promise((resolve, reject) => {
    const httpServer = app.listen(config.port, () => resolve(httpServer));
    httpServer.once('error', reject);
  });

  console.log(`API disponible sur http://localhost:${config.port}`);
} catch (error) {
  console.error("Impossible de démarrer l'API :", error);

  await closeRedis(redis).catch(() => {});
  await mongo?.client.close().catch(() => {});
  process.exit(1);
}

let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  console.log(`\n${signal} reçu, arrêt en cours...`);

  const forceExit = setTimeout(() => {
    console.error('Arrêt forcé après expiration du délai.');
    process.exit(1);
  }, 10000);
  forceExit.unref();

  try {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await closeRedis(redis);
    await mongo.client.close();
    clearTimeout(forceExit);
    process.exit(0);
  } catch (error) {
    console.error("Erreur pendant l'arrêt :", error);
    process.exit(1);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
