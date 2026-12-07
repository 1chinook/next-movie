// Yalnızca sunucuda (Node.js ortamında) kullanılır.
import { createReadStream, promises as fs } from "fs";
import path from "path";
import readline from "readline";
import zlib from "zlib";
import {
  computeConsensusRating,
  normalizeImdbRating,
  parseMdblistRatings,
  parseOmdbRatings,
} from "./ratings";
import type { FilmMeta, FilmRatings } from "./types";

const IMDB_DATASET_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz";
const IMDB_CACHE_FILE = path.join(process.cwd(), ".cache", "imdb-ratings.tsv.gz");
const IMDB_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const IMDB_IDLE_EVICT_MS = 15 * 60 * 1000;
const RETRY_COOLDOWN_MS = 10 * 60 * 1000;

let imdbMap: Map<string, number> | null = null;
let imdbLoad: Promise<Map<string, number> | null> | null = null;
let imdbLoadedAt = 0;
let imdbEvictTimer: NodeJS.Timeout | null = null;
let imdbRetryAfter = 0;

function touchImdbIdleEviction() {
  if (imdbEvictTimer) clearTimeout(imdbEvictTimer);
  imdbEvictTimer = setTimeout(() => {
    imdbMap = null;
    imdbLoadedAt = 0;
    imdbEvictTimer = null;
  }, IMDB_IDLE_EVICT_MS);
  imdbEvictTimer.unref?.();
}

let mdblistRetryAfter = 0;
let omdbRetryAfter = 0;

function packImdbEntry(rating: number, votes: number): number {
  return Math.round(rating * 10) * 100_000_000 + Math.min(Math.round(votes), 99_999_999);
}

function unpackImdbEntry(packed: number): { rating: number; votes: number } {
  return {
    rating: Math.floor(packed / 100_000_000) / 10,
    votes: packed % 100_000_000,
  };
}

function hasMdblistConfig(): boolean {
  return Boolean(process.env.MDBLIST_API_KEY?.trim());
}

function hasOmdbConfig(): boolean {
  return Boolean(process.env.OMDB_API_KEY?.trim());
}

function canTryImdbDataset(): boolean {
  return imdbMap !== null || Date.now() >= imdbRetryAfter;
}

function canTryMdblist(): boolean {
  return hasMdblistConfig() && Date.now() >= mdblistRetryAfter;
}

function canTryOmdb(): boolean {
  return hasOmdbConfig() && Date.now() >= omdbRetryAfter;
}

async function ensureImdbDiskCache(): Promise<boolean> {
  let hasDiskCache = false;
  let isFresh = false;
  try {
    const stat = await fs.stat(IMDB_CACHE_FILE);
    hasDiskCache = stat.size > 0;
    isFresh = hasDiskCache && Date.now() - stat.mtimeMs < IMDB_MAX_AGE_MS;
  } catch {
    hasDiskCache = false;
  }

  if (isFresh) return true;
  if (Date.now() < imdbRetryAfter) return hasDiskCache;

  const tmpFile = `${IMDB_CACHE_FILE}.tmp`;
  try {
    const res = await fetch(IMDB_DATASET_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`IMDb dataset ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    await fs.mkdir(path.dirname(IMDB_CACHE_FILE), { recursive: true });
    await fs.writeFile(tmpFile, buffer);
    await fs.rename(tmpFile, IMDB_CACHE_FILE);
    return true;
  } catch {
    imdbRetryAfter = Date.now() + RETRY_COOLDOWN_MS;
    await fs.unlink(tmpFile).catch(() => {});
    return hasDiskCache;
  }
}

async function parseImdbGzip(filePath: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const fileStream = createReadStream(filePath);
  const gunzip = zlib.createGunzip();
  const rl = readline.createInterface({ input: fileStream.pipe(gunzip), crlfDelay: Infinity });

  const streamError = new Promise<never>((_, reject) => {
    fileStream.once("error", reject);
    gunzip.once("error", reject);
  });

  const readLines = (async () => {
    let isHeader = true;
    for await (const line of rl) {
      if (isHeader) {
        isHeader = false;
        continue;
      }
      const tab1 = line.indexOf("\t");
      if (tab1 <= 0) continue;
      const tab2 = line.indexOf("\t", tab1 + 1);
      if (tab2 <= tab1 + 1) continue;

      const tconst = line.slice(0, tab1);
      const rating = Number(line.slice(tab1 + 1, tab2));
      const votes = Number(line.slice(tab2 + 1));
      if (!Number.isFinite(rating) || !Number.isFinite(votes) || votes < 50 || rating <= 0 || rating > 10) {
        continue;
      }
      map.set(tconst, packImdbEntry(rating, votes));
    }
    return map;
  })();

  try {
    return await Promise.race([readLines, streamError]);
  } finally {
    rl.close();
    gunzip.destroy();
    fileStream.destroy();
  }
}

async function getImdbMap(): Promise<Map<string, number> | null> {
  if (imdbMap && Date.now() - imdbLoadedAt < IMDB_MAX_AGE_MS) {
    touchImdbIdleEviction();
    return imdbMap;
  }
  if (imdbLoad) return imdbLoad;

  imdbLoad = (async () => {
    try {
      const available = await ensureImdbDiskCache();
      if (!available) return null;
      const loaded = await parseImdbGzip(IMDB_CACHE_FILE);
      imdbMap = loaded;
      imdbLoadedAt = Date.now();
      touchImdbIdleEviction();
      return loaded;
    } catch {
      imdbRetryAfter = Date.now() + RETRY_COOLDOWN_MS;
      return null;
    } finally {
      imdbLoad = null;
    }
  })();

  return imdbLoad;
}

async function lookupImdbDataset(imdbId: string) {
  const map = await getImdbMap();
  const packed = map?.get(imdbId);
  if (packed === undefined) return undefined;
  const { rating, votes } = unpackImdbEntry(packed);
  return normalizeImdbRating(rating, votes);
}

async function fetchMdblistRatings(tmdbId: number): Promise<FilmRatings> {
  const key = process.env.MDBLIST_API_KEY?.trim();
  if (!key || !canTryMdblist()) return {};
  try {
    const res = await fetch(`https://api.mdblist.com/tmdb/movie/${tmdbId}?apikey=${encodeURIComponent(key)}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
      mdblistRetryAfter = Date.now() + RETRY_COOLDOWN_MS;
      return {};
    }
    if (!res.ok) return {};
    return parseMdblistRatings(await res.json());
  } catch {
    mdblistRetryAfter = Date.now() + RETRY_COOLDOWN_MS;
    return {};
  }
}

async function fetchOmdbRatings(imdbId: string): Promise<FilmRatings> {
  const key = process.env.OMDB_API_KEY?.trim();
  if (!key || !canTryOmdb()) return {};
  try {
    const res = await fetch(
      `https://www.omdbapi.com/?i=${encodeURIComponent(imdbId)}&apikey=${encodeURIComponent(key)}`,
      {
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
      omdbRetryAfter = Date.now() + RETRY_COOLDOWN_MS;
      return {};
    }
    if (!res.ok) return {};
    return parseOmdbRatings(await res.json());
  } catch {
    omdbRetryAfter = Date.now() + RETRY_COOLDOWN_MS;
    return {};
  }
}

function mergeRatings(base: FilmRatings, incoming: FilmRatings): FilmRatings {
  const next: FilmRatings = { ...base };
  for (const id of ["tmdb", "imdb", "letterboxd", "metacritic", "rottenTomatoes"] as const) {
    const inc = incoming[id];
    if (!inc) continue;
    const prev = next[id];
    if (!prev) {
      next[id] = inc;
    } else if (id === "imdb" && (inc.votes ?? 0) > (prev.votes ?? 0)) {
      next[id] = inc;
    }
  }
  return next;
}

export function needsRatingEnrichment(meta: FilmMeta): boolean {
  if (!meta.ratings) return Boolean(meta.tmdbId || meta.imdbId);
  if (meta.imdbId && !meta.ratings.imdb && canTryImdbDataset()) return true;
  if (hasMdblistConfig() && meta.tmdbId && !meta.ratings.letterboxd && !meta.ratings.metacritic && canTryMdblist()) {
    return true;
  }
  if (hasOmdbConfig() && meta.imdbId && !meta.ratings.metacritic && !meta.ratings.rottenTomatoes && canTryOmdb()) {
    return true;
  }
  return false;
}

export async function enrichFilmRatings(meta: FilmMeta): Promise<FilmMeta> {
  let ratings: FilmRatings = { ...(meta.ratings ?? {}) };

  const [imdbFromDataset, mdblistRatings] = await Promise.all([
    meta.imdbId && !ratings.imdb && canTryImdbDataset() ? lookupImdbDataset(meta.imdbId) : Promise.resolve(undefined),
    meta.tmdbId && hasMdblistConfig() && !ratings.letterboxd && !ratings.metacritic && canTryMdblist()
      ? fetchMdblistRatings(meta.tmdbId)
      : Promise.resolve<FilmRatings>({}),
  ]);

  if (imdbFromDataset) ratings = mergeRatings(ratings, { imdb: imdbFromDataset });
  ratings = mergeRatings(ratings, mdblistRatings);

  if (meta.imdbId && hasOmdbConfig() && (!ratings.metacritic || !ratings.rottenTomatoes) && canTryOmdb()) {
    const omdbRatings = await fetchOmdbRatings(meta.imdbId);
    ratings = mergeRatings(ratings, omdbRatings);
  }

  const hasAny = Object.keys(ratings).length > 0;
  if (!hasAny) return meta;

  const { avgRating } = computeConsensusRating(ratings);
  return {
    ...meta,
    ratings,
    avgRating: avgRating ?? meta.avgRating,
  };
}
