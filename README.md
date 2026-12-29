# DummyJSON Products API

API REST développée avec **Express**, **MongoDB** et **Redis**. Elle importe le catalogue de produits de [DummyJSON](https://dummyjson.com/products) dans MongoDB, puis le sert via un endpoint paginé dont les réponses sont mises en cache dans Redis en se basant sur l'URL.

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Prérequis](#prérequis)
- [Installation et démarrage](#installation-et-démarrage)
- [Endpoints](#endpoints)
- [Cache Redis](#cache-redis)
- [Configuration](#configuration)
- [Tests](#tests)
- [Structure du projet](#structure-du-projet)
- [Choix techniques](#choix-techniques)
- [Licence](#licence)

## Fonctionnalités

- `GET /seed/products` (et `POST /seed/products`) : récupère **tous** les produits de DummyJSON, les insère dans MongoDB uniquement s'ils n'existent pas déjà, puis invalide le cache des produits.
- `GET /products?limit=...&skip=...` : récupère les produits stockés dans MongoDB avec pagination.
- Cache Redis basé sur l'URL complète de la requête (`/products?limit=2&skip=10`, etc.).
- Champs `cache` (`"HIT"` ou `"MISS"`) et `duration` (durée de traitement en millisecondes) ajoutés aux réponses de `/products`.
- Seed idempotent : relancer le seed ne crée aucun doublon.
- Validation stricte des paramètres `limit` et `skip`.
- Arrêt propre du serveur (fermeture des connexions HTTP, MongoDB et Redis).

## Prérequis

- [Node.js](https://nodejs.org/) **>= 22.24.0** (imposé par le pilote MongoDB 8 ; testé avec Node 24).
- [Docker](https://www.docker.com/) et Docker Compose pour lancer MongoDB et Redis localement.
- `npm` (fourni avec Node.js).

## Installation et démarrage

```bash
git clone https://github.com/djelikatiemtore89-dot/dummyjson-products-api.git
cd dummyjson-products-api
npm install
docker compose up -d
cp .env.example .env   # facultatif : les valeurs par défaut correspondent à docker-compose.yml
npm start
```

L'API écoute sur [http://localhost:3000](http://localhost:3000).

> Sur Windows PowerShell, `cp .env.example .env` fonctionne aussi (alias de `Copy-Item`).  
> Le fichier `.env` est optionnel : sans lui, l'application utilise les valeurs par défaut documentées dans [Configuration](#configuration).

Pour le développement avec rechargement automatique :

```bash
npm run dev
```

## Endpoints

### `GET /seed/products`

Importe tous les produits de DummyJSON dans la collection MongoDB `products`.

- La source est paginée automatiquement (`SEED_PAGE_SIZE`, 100 produits par page par défaut) jusqu'à récupérer l'intégralité du catalogue.
- Chaque produit est enregistré avec `_id` égal à son `id` DummyJSON (clé naturelle), ainsi que tous les autres champs renvoyés par DummyJSON.
- L'écriture utilise des opérations `updateOne` avec `upsert: true` et `$setOnInsert` : un produit déjà présent n'est **jamais** réinséré ni modifié.
- Après un seed réussi, toutes les clés Redis commençant par `/products` sont supprimées pour éviter de servir des données obsolètes (notamment une liste vide mise en cache avant le premier seed).
- `POST /seed/products` est également accepté et se comporte exactement de la même façon (aucun corps de requête n'est nécessaire).

```bash
curl "http://localhost:3000/seed/products"
```

Premier appel (le nombre de produits dépend du catalogue DummyJSON du moment) :

```json
{
  "message": "Seed terminé.",
  "fetched": 194,
  "inserted": 194,
  "existing": 0
}
```

Appel suivant :

```json
{
  "message": "Seed terminé.",
  "fetched": 194,
  "inserted": 0,
  "existing": 194
}
```

| Champ | Description |
| --- | --- |
| `message` | Message de confirmation. |
| `fetched` | Nombre de produits récupérés depuis DummyJSON. |
| `inserted` | Nombre de produits réellement ajoutés à MongoDB. |
| `existing` | Nombre de produits déjà présents dans MongoDB. |

En cas d'échec de DummyJSON (statut HTTP d'erreur, réponse invalide, timeout, réseau), l'endpoint répond `502` avec `{ "error": "..." }` et les produits déjà stockés ne sont pas modifiés.

### `GET /products`

Récupère les produits présents dans MongoDB, triés par `id` croissant.

| Paramètre (query) | Type | Défaut | Contraintes |
| --- | --- | --- | --- |
| `limit` | entier | `30` | Entre `1` et `100` inclus |
| `skip` | entier | `0` | Supérieur ou égal à `0` |

Les valeurs doivent être des entiers décimaux non signés (`limit=abc`, `limit=1.5`, `limit=-1`, `skip=1.5`, paramètre répété, etc. renvoient `400`). Si `skip` dépasse le nombre total de produits, la réponse contient simplement `products: []`.

```bash
curl "http://localhost:3000/products?limit=2&skip=10"
```

Exemple abrégé de réponse (les produits sont tronqués ici, l'API renvoie tous leurs champs) :

```json
{
  "products": [
    {
      "id": 11,
      "title": "Annibale Colombo Bed",
      "description": "...",
      "category": "furniture",
      "price": 1899.99,
      "...": "autres champs DummyJSON"
    },
    {
      "id": 12,
      "title": "Annibale Colombo Sofa",
      "description": "...",
      "category": "furniture",
      "price": 2499.99,
      "...": "autres champs DummyJSON"
    }
  ],
  "total": 194,
  "skip": 10,
  "limit": 2,
  "cache": "MISS",
  "duration": 5.853
}
```

Extrait de la même requête immédiatement après (les champs `products`, `total`, `skip` et `limit` sont inchangés) :

```json
{
  "cache": "HIT",
  "duration": 1.342
}
```

| Champ | Description |
| --- | --- |
| `products` | Produits de la page courante, sans le champ interne `_id`. |
| `total` | Nombre total de produits stockés dans MongoDB. |
| `skip` | Décalage appliqué (valeur effective, après valeur par défaut). |
| `limit` | Taille de page appliquée (valeur effective, après valeur par défaut). |
| `cache` | `"HIT"` si la réponse provient de Redis, `"MISS"` si elle provient de MongoDB. |
| `duration` | Durée de la requête côté serveur, en millisecondes (nombre décimal). |

> Les durées ci-dessus sont des exemples mesurés localement : elles varient selon la machine et la charge. `duration` mesure le temps de traitement serveur (lecture/écriture Redis, requête MongoDB, sérialisation de la réponse), hors temps de transit réseau. La valeur est recalculée à chaque requête : elle n'est jamais figée dans le cache.

#### Réponses d'erreur

Toutes les réponses rattachées au préfixe `/products` incluent `cache` et `duration`. Seuls les `GET` répondant `200` sont écrits dans Redis ; les erreurs ne sont pas mises en cache et portent `"cache": "MISS"`.

```bash
curl "http://localhost:3000/products?limit=999"
```

```json
{
  "error": "Le paramètre \"limit\" doit être un entier compris entre 1 et 100.",
  "cache": "MISS",
  "duration": 1.776
}
```

Une URL inconnue sous `/products` (par exemple `/products/inconnu`) renvoie `404` avec `{ "error": "Route introuvable.", "cache": "MISS", "duration": ... }`.

## Cache Redis

Le middleware de cache est monté sur le préfixe `/products`. Pour chaque requête dont l'URL d'origine (`req.originalUrl`) commence par `/products` :

1. **Lecture** : pour un `GET`, l'API cherche la clé Redis égale à l'URL d'origine complète, query string incluse (par exemple `/products?limit=2&skip=10`).
2. **HIT** : si la clé existe, le contenu JSON est renvoyé tel quel avec `cache: "HIT"` et une nouvelle valeur `duration`.
3. **MISS** : sinon la requête continue vers MongoDB. Si la réponse est un `200`, le corps (sans `cache` ni `duration`) est stocké dans Redis avec un TTL (`CACHE_TTL_SECONDS`), puis la réponse est envoyée avec `cache: "MISS"` et `duration`. L'écriture Redis est terminée **avant** l'envoi de la réponse, ce qui garantit qu'une requête suivante identique sera un `HIT`.
4. **Invalidation** : après chaque seed réussi, les clés correspondant au motif `/products*` sont supprimées avec `SCAN` + `UNLINK` (pas de `KEYS`, qui bloque Redis).

Points importants :

- La clé est l'URL **exacte** : `/products?limit=2&skip=1` et `/products?skip=1&limit=2` produisent deux entrées distinctes. C'est le comportement attendu par une mise en cache basée sur l'URL.
- Le TTL par défaut est de `60` secondes (`CACHE_TTL_SECONDS`).
- Les réponses d'erreur et les méthodes autres que `GET` ne sont pas mises en cache.
- Si Redis devient momentanément indisponible, les erreurs de lecture/écriture sont journalisées et `/products` continue de répondre depuis MongoDB avec `cache: "MISS"` (le client Redis est configuré avec `disableOfflineQueue: true` pour éviter de bloquer les requêtes).
- Les entrées sont stockées sous la forme `clé = /products...`, `valeur = JSON de la réponse sans cache/duration`. Exemple :

```bash
docker compose exec redis redis-cli TTL "/products?limit=2&skip=10"
# 59

docker compose exec redis redis-cli --scan --pattern "/products*"
# /products?limit=2&skip=10
```

## Configuration

Les variables suivantes peuvent être définies dans un fichier `.env` à la racine du projet ou directement dans l'environnement.

| Variable | Valeur par défaut | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port HTTP de l'API (entier entre 1 et 65535). |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017` | URI de connexion MongoDB. |
| `MONGODB_DB` | `products_api` | Nom de la base de données MongoDB. |
| `REDIS_URL` | `redis://127.0.0.1:6379` | URL de connexion Redis. |
| `CACHE_TTL_SECONDS` | `60` | Durée de vie des entrées `/products` dans Redis, en secondes (entier >= 1). |
| `DUMMYJSON_URL` | `https://dummyjson.com/products` | URL de base du catalogue DummyJSON. |
| `DUMMYJSON_TIMEOUT_MS` | `10000` | Délai maximal d'une requête HTTP vers DummyJSON, en millisecondes. |
| `SEED_PAGE_SIZE` | `100` | Nombre de produits demandés par page lors du seed (entier entre 1 et 100). |

Une valeur numérique invalide provoque une erreur explicite au démarrage.

## Tests

Les tests d'intégration utilisent le lanceur de tests natif de Node.js, `supertest`, une base MongoDB dédiée et un faux serveur DummyJSON local (aucun appel réseau vers dummyjson.com n'est effectué).

```bash
docker compose up -d
npm test
```

Résultat attendu : **10 tests réussis**. Ils couvrent notamment :

- le premier appel `/products` en `MISS` puis le second en `HIT` ;
- la pagination `limit`/`skip` et l'ordre des produits ;
- la présence de `cache` et `duration` dans les réponses, y compris les erreurs ;
- le seed paginé, l'import des produits de test et l'idempotence (`GET` puis `POST`) ;
- l'invalidation du cache après un nouveau seed ;
- la séparation des clés selon l'URL exacte ;
- la validation des paramètres (`400`) ;
- l'expiration d'une entrée selon le TTL ;
- le comportement en cas d'erreur DummyJSON (`502`).

Les tests se connectent par défaut à :

- MongoDB : `TEST_MONGODB_URI` ou `mongodb://127.0.0.1:27017`, avec une base temporaire `products_api_test_<pid>_<timestamp>` supprimée à la fin ;
- Redis : `TEST_REDIS_URL` ou `redis://127.0.0.1:6379/15` (base Redis 15). Seules les clés commençant par `/products` y sont supprimées.

Pour utiliser d'autres instances :

```bash
TEST_MONGODB_URI="mongodb://127.0.0.1:27017" \
TEST_REDIS_URL="redis://127.0.0.1:6379/15" \
npm test
```

## Structure du projet

```text
.
├── src/
│   ├── app.js          # Application Express (routes, middleware, gestion d'erreurs)
│   ├── cache.js        # Cache Redis basé sur l'URL + invalidation SCAN/UNLINK
│   ├── clients.js      # Connexions MongoDB et Redis
│   ├── config.js       # Lecture et validation des variables d'environnement
│   ├── errors.js       # Classe HttpError
│   ├── products.js     # Validation limit/skip et handler GET /products
│   ├── seed.js         # Récupération DummyJSON, upsert MongoDB et handler de seed
│   └── server.js       # Point d'entrée HTTP et arrêt propre
├── test/
│   └── api.test.js     # Tests d'intégration
├── .env.example
├── docker-compose.yml  # MongoDB 8 + Redis 7 pour le développement local
├── LICENSE
├── package.json
└── README.md
```

## Choix techniques

- **Express 5**, **mongodb 8** et **redis 6** (client officiel `redis`), sans ORM ni couche d'abstraction superflue.
- **`_id` = identifiant DummyJSON** : l'unicité est garantie par MongoDB lui-même, ce qui rend le seed naturellement idempotent. `_id` est exclu des réponses de `/products` pour conserver la forme des objets DummyJSON (`id` reste présent).
- **`$setOnInsert`** : un produit existant n'est pas écrasé ; seuls les produits absents sont ajoutés, conformément à la demande.
- **Invalidation par `SCAN` + `UNLINK`** : Suppression des clés `/products*` sans bloquer Redis.
- **Cache au niveau HTTP** : le middleware intercepte `res.json`, ce qui permet d'ajouter `cache` et `duration` à toutes les réponses du préfixe `/products` sans polluer les handlers métier.
- **Tests isolés** : base MongoDB temporaire, base Redis 15 par défaut et faux serveur DummyJSON local.

> Note de déploiement : `docker-compose.yml` lance MongoDB et Redis sans authentification pour le développement local. En production, utilisez des instances sécurisées (authentification, TLS, réseau privé) et protégez `/seed/products` (authentification ou restriction d'accès), car l'endpoint déclenche des appels sortants et des écritures en base.

## Licence

[MIT](LICENSE)
