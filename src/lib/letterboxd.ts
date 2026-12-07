// Yalnızca sunucuda (route handler'larda) kullanılır.
import { promises as fs } from "fs";
import path from "path";
import { enrichFilmRatings, needsRatingEnrichment } from "./externalRatings";
import { findSeededCatalogNeighbors } from "./engine/candidates";
import { buildCorpusStats, buildFilmRepresentation, type FilmRepresentation } from "./engine/features";
import { decodeEntities, filmKey, normalizeTitle, splitNameYear } from "./keys";
import { normalizeLetterboxdRating } from "./ratings";
import {
  collectDiscoveryIds,
  fetchTmdbFilmMeta,
  fetchTmdbMovieDetail,
  hasTmdbConfig,
  searchTmdbMovies,
  selectDiscoveryCandidates,
  type DiscoverDirector,
  type DiscoverSeed,
  type FilmSearchHit,
  type SeedHitInfo,
} from "./tmdb";
import type { FilmLookup, FilmMeta, FilmRef } from "./types";
import { fetchGeminiVibeBatch, hasVibeEnrichmentConfig } from "./vibeEnrichment";

const BASE = "https://letterboxd.com";
const HEADERS = {
  "User-Agent": "next-movie/0.1 (personal two-person film recommender)",
  Accept: "text/html,application/xhtml+xml",
};

export class BlockedError extends Error {
  constructor() {
    super(
      "Letterboxd bu isteği bot doğrulamasıyla (Cloudflare) engelledi. Biraz bekleyip tekrar dene ya da Letterboxd export ZIP dosyasını yükle.",
    );
  }
}

export class NotFoundError extends Error {}

async function fetchHtml(url: string): Promise<{ html: string; finalUrl: string }> {
  const res = await fetch(url, {
    headers: HEADERS,
    redirect: "follow",
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });
  const html = await res.text();
  if (res.status === 403 || res.status === 429 || html.includes("_cf_chl_opt") || html.includes("<title>Just a moment")) {
    throw new BlockedError();
  }
  if (res.status === 404) throw new NotFoundError(`Bulunamadı: ${url}`);
  if (!res.ok) throw new Error(`Letterboxd ${res.status} döndü: ${url}`);
  return { html, finalUrl: res.url };
}

/** Basit eşzamanlılık sınırlayıcı. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------------------------------------------------------------------------
// Kullanıcı profili (izlenenler + izleme listesi)
// ---------------------------------------------------------------------------

export function parseGrid(html: string): FilmRef[] {
  const items: FilmRef[] = [];
  const chunks = html.split(/<li\b[^>]*\bclass="[^"]*\b(?:griditem|poster-container|posteritem)\b[^"]*"/i).slice(1);
  for (const chunk of chunks) {
    const body = chunk.split("</li>")[0];
    const slug =
      body.match(/data-(?:item|film)-slug="([^"]+)"/)?.[1]
      ?? body.match(/data-(?:target|item)-link="\/film\/([^/"]+)\/?"/)?.[1];
    if (!slug) continue;
    const rawName = decodeEntities(
      body.match(/data-item-full-display-name="([^"]+)"/)?.[1]
      ?? body.match(/data-item-name="([^"]+)"/)?.[1]
      ?? body.match(/data-film-name="([^"]+)"/)?.[1]
      ?? body.match(/alt="([^"]+)"/)?.[1]
      ?? slug,
    );
    const parsed = splitNameYear(rawName);
    const name = parsed.name;
    let year = parsed.year;
    const relYear = body.match(/data-film-release-year="(\d{4})"/)?.[1];
    if (!year && relYear) year = Number(relYear);
    const ratedRaw = body.match(/\brated-(\d+)\b/)?.[1];
    const ratedNum = ratedRaw ? Number(ratedRaw) : NaN;
    const rating = Number.isInteger(ratedNum) && ratedNum >= 1 && ratedNum <= 10 ? ratedNum / 2 : undefined;
    items.push({
      key: filmKey(name, year),
      name,
      year,
      slug,
      rating,
      liked: /\bliked-micro\b|icon-liked/.test(body) || undefined,
    });
  }
  return items;
}

export function lastPage(html: string, section: string): number {
  const re = new RegExp(`/${section}/page/(\\d+)/`, "g");
  let max = 1;
  for (const m of html.matchAll(re)) max = Math.max(max, Number(m[1]));
  return max;
}

async function scrapeList(username: string, section: "films" | "watchlist", maxPages: number): Promise<FilmRef[]> {
  const first = await fetchHtml(`${BASE}/${username}/${section}/`);
  const total = Math.min(lastPage(first.html, section), maxPages);
  const pages = Array.from({ length: total - 1 }, (_, i) => i + 2);
  const rest = await mapLimit(pages, 3, async (p) => parseGrid((await fetchHtml(`${BASE}/${username}/${section}/page/${p}/`)).html));
  return [parseGrid(first.html), ...rest].flat();
}

export async function scrapeUser(rawUsername: string, maxPages = 40) {
  const username = rawUsername.trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?letterboxd\.com\//, "").split("/")[0].toLowerCase();
  if (!/^[a-z0-9_]+$/.test(username)) throw new Error("Geçersiz Letterboxd kullanıcı adı.");

  const watched = await scrapeList(username, "films", maxPages);
  let watchlist: FilmRef[] = [];
  try {
    watchlist = await scrapeList(username, "watchlist", maxPages);
  } catch (e) {
    if (e instanceof BlockedError) throw e;
    // Gizli izleme listesi olabilir; boş geç.
  }
  const watchedKeys = new Set(watched.map((f) => f.key));
  return { username, watched, watchlist: watchlist.filter((f) => !watchedKeys.has(f.key)) };
}

// ---------------------------------------------------------------------------
// Film detayları (JSON-LD) + disk önbelleği
// ---------------------------------------------------------------------------

const CACHE_FILE = path.join(process.cwd(), ".cache", "films.json");
const MAX_MEM_CACHE_ENTRIES = 6000;
let memCache: Map<string, FilmMeta> | null = null;
let cacheLoad: Promise<Map<string, FilmMeta>> | undefined;
let writeTimer: NodeJS.Timeout | null = null;
let cacheVersion = 0;
let catalogRepsCache: { version: number; reps: Map<string, FilmRepresentation> } | null = null;
let tmdbRetryAfter = 0;

function pruneMemCache(c: Map<string, FilmMeta>) {
  if (c.size <= MAX_MEM_CACHE_ENTRIES) return;
  // First drop legacy v2/unversioned entries
  for (const key of c.keys()) {
    if (c.size <= MAX_MEM_CACHE_ENTRIES) return;
    if (key.startsWith("tmdb-v2:") || key.startsWith("tmdbid-v2:") || key.startsWith("tmdb:") || key.startsWith("tmdbid:")) {
      c.delete(key);
    }
  }
  // Then evict oldest entries (FIFO/LRU order)
  for (const key of c.keys()) {
    if (c.size <= MAX_MEM_CACHE_ENTRIES) return;
    c.delete(key);
  }
}

async function cache(): Promise<Map<string, FilmMeta>> {
  if (memCache) return memCache;
  cacheLoad ??= fs.readFile(CACHE_FILE, "utf8")
    .then((raw) => {
      const loaded = new Map<string, FilmMeta>(Object.entries(JSON.parse(raw)));
      pruneMemCache(loaded);
      return loaded;
    })
    .catch(() => new Map<string, FilmMeta>());
  memCache = await cacheLoad;
  return memCache;
}

function scheduleWrite() {
  cacheVersion++;
  if (memCache) pruneMemCache(memCache);
  if (writeTimer) return;
  writeTimer = setTimeout(async () => {
    writeTimer = null;
    if (!memCache) return;
    pruneMemCache(memCache);
    try {
      await fs.mkdir(path.dirname(CACHE_FILE), { recursive: true });
      await fs.writeFile(CACHE_FILE, JSON.stringify(Object.fromEntries(memCache)));
    } catch (error) {
      console.warn("Film önbelleği diske yazılamadı.", error);
    }
  }, 1500);
}

function getCatalogRepresentations(c: Map<string, FilmMeta>): Map<string, FilmRepresentation> {
  if (catalogRepsCache && catalogRepsCache.version === cacheVersion) return catalogRepsCache.reps;
  const dedup = new Map<string, { meta: FilmMeta; rank: number }>();
  for (const [k, v] of c.entries()) {
    if (!v?.key || !v.genres?.length) continue;
    const rank = k.startsWith("tmdb-v4:") ? 2 : k.startsWith("tmdb-v3:") ? 1 : 0;
    if (rank === 0) continue;
    const prev = dedup.get(v.key);
    if (!prev || rank > prev.rank) dedup.set(v.key, { meta: v, rank });
  }
  const reps = new Map<string, FilmRepresentation>();
  if (dedup.size >= 10) {
    const metas = [...dedup.values()].map((x) => x.meta);
    const corpus = buildCorpusStats(metas);
    for (const m of metas) reps.set(m.key, buildFilmRepresentation(m, corpus));
  }
  catalogRepsCache = { version: cacheVersion, reps };
  return reps;
}

function findLegacyCacheEntry(c: Map<string, FilmMeta>, lookupKey?: string, tmdbId?: number): FilmMeta | undefined {
  for (const prefix of ["v3", "v2", ""]) {
    const idPrefix = prefix ? `tmdbid-${prefix}:` : "tmdbid:";
    const keyPrefix = prefix ? `tmdb-${prefix}:` : "tmdb:";
    const byId = tmdbId !== undefined ? c.get(`${idPrefix}${tmdbId}`) : undefined;
    if (byId && (tmdbId === undefined || byId.tmdbId === tmdbId)) return byId;
    const byKey = lookupKey ? c.get(`${keyPrefix}${lookupKey}`) : undefined;
    if (byKey && (tmdbId === undefined || byKey.tmdbId === tmdbId)) return byKey;
  }
  return undefined;
}

async function refreshCachedRatings(c: Map<string, FilmMeta>, meta: FilmMeta, keysToSave: string[]): Promise<FilmMeta> {
  if (!needsRatingEnrichment(meta)) return meta;
  const enriched = await enrichFilmRatings(meta);
  if (enriched !== meta) {
    for (const k of keysToSave) c.set(k, enriched);
    scheduleWrite();
  }
  return enriched;
}

async function resolveTmdbCached(
  c: Map<string, FilmMeta>,
  tmdbId: number,
  lookup?: Partial<FilmLookup>,
): Promise<FilmMeta | null> {
  const byIdKey = `tmdbid-v4:${tmdbId}`;
  const keyV4 = lookup?.key ? `tmdb-v4:${lookup.key}` : undefined;
  const cached = c.get(byIdKey) ?? (keyV4 ? c.get(keyV4) : undefined);
  const saveKeys = (meta: FilmMeta) => [...new Set([byIdKey, `tmdb-v4:${meta.key}`, ...(keyV4 ? [keyV4] : [])])];

  if (cached?.tmdbId === tmdbId) {
    return refreshCachedRatings(c, cached, saveKeys(cached));
  }

  if (hasTmdbConfig()) {
    try {
      const fetched = await fetchTmdbMovieDetail(tmdbId, lookup);
      const enriched = await enrichFilmRatings(fetched);
      for (const k of saveKeys(enriched)) c.set(k, enriched);
      scheduleWrite();
      return enriched;
    } catch {
      const fallback = findLegacyCacheEntry(c, lookup?.key, tmdbId);
      if (fallback) {
        return needsRatingEnrichment(fallback) ? enrichFilmRatings(fallback) : fallback;
      }
    }
  }
  return null;
}

type Named = { name?: string };
const names = (v: unknown): string[] =>
  (Array.isArray(v) ? v : v ? [v] : []).map((x: Named | string) => (typeof x === "string" ? x : x?.name ?? "")).filter(Boolean);

export function parseFilmPage(html: string, finalUrl: string, lookup: FilmLookup): FilmMeta {
  const slug = finalUrl.match(/\/film\/([^/]+)\//)?.[1] ?? lookup.slug ?? "";
  const ldRaw = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ld: any = {};
  try {
    ld = JSON.parse(ldRaw.replace(/\/\*\s*<!\[CDATA\[\s*\*\//, "").replace(/\/\*\s*\]\]>\s*\*\//, "").trim());
  } catch {
    /* JSON-LD yoksa aşağıdaki yedeklere düş */
  }

  const ogTitle = decodeEntities(html.match(/<meta property="og:title" content="([^"]+)"/)?.[1] ?? "");
  const fromOg = splitNameYear(ogTitle);
  const year = lookup.year ?? fromOg.year ?? (ld.dateCreated ? Number(String(ld.dateCreated).slice(0, 4)) : undefined);

  let genres: string[] = Array.isArray(ld.genre) ? ld.genre : ld.genre ? [ld.genre] : [];
  if (!genres.length) {
    genres = [...html.matchAll(/href="\/films\/genre\/([^/"]+)\/"/g)].map((m) => m[1].replace(/-/g, " "));
  }

  const runtime = Number(html.match(/(\d+)&nbsp;mins/)?.[1]) || undefined;
  const description = decodeEntities(html.match(/<meta property="og:description" content="([^"]*)"/)?.[1] ?? ld.description ?? "");
  const ratingValue = typeof ld.aggregateRating?.ratingValue === "number" ? ld.aggregateRating.ratingValue : undefined;
  const ratingCount = typeof ld.aggregateRating?.ratingCount === "number" ? ld.aggregateRating.ratingCount : undefined;
  const lbRating = normalizeLetterboxdRating(ratingValue, ratingCount);

  return {
    key: lookup.key,
    slug,
    name: ld.name ?? fromOg.name ?? lookup.name,
    year,
    directors: names(ld.director),
    actors: names(ld.actor ?? ld.actors).slice(0, 8),
    genres: [...new Set(genres.map((g) => g.trim()).filter(Boolean))],
    countries: names(ld.countryOfOrigin),
    runtime,
    avgRating: lbRating?.normalized ?? ratingValue,
    ratings: lbRating ? { letterboxd: lbRating } : undefined,
    poster: typeof ld.image === "string" ? ld.image : undefined,
    url: slug ? `${BASE}/film/${slug}/` : finalUrl,
    description: description || undefined,
  };
}

export async function getFilmMeta(lookup: FilmLookup): Promise<FilmMeta | null> {
  const c = await cache();

  if (hasTmdbConfig()) {
    const tmdbKey = `tmdb-v4:${lookup.key}`;
    const hit = c.get(tmdbKey);
    if (hit && hit.tmdbId) {
      const refreshed = await refreshCachedRatings(c, hit, [tmdbKey]);
      return { ...refreshed, key: lookup.key };
    }

    const legacy = findLegacyCacheEntry(c, lookup.key);
    try {
      if (Date.now() >= tmdbRetryAfter) {
        const meta = legacy?.tmdbId
          ? await fetchTmdbMovieDetail(legacy.tmdbId, lookup)
          : await fetchTmdbFilmMeta(lookup);
        if (meta) {
          const enriched = await enrichFilmRatings(meta);
          c.set(tmdbKey, enriched);
          scheduleWrite();
          return enriched;
        }
      }
    } catch {
      // Dış servis arızasında her film için aynı zaman aşımını bekleme.
      tmdbRetryAfter = Date.now() + 60_000;
    }
    if (legacy) {
      const enrichedLegacy = legacy.imdbId && needsRatingEnrichment(legacy)
        ? await enrichFilmRatings(legacy)
        : legacy;
      return { ...enrichedLegacy, key: lookup.key };
    }
    return null;
  }

  const cacheKey = lookup.slug ? `slug:${lookup.slug}` : lookup.uri ? `uri:${lookup.uri}` : null;
  if (!cacheKey) return null;
  const hit = c.get(cacheKey);
  if (hit) return { ...hit, key: lookup.key };

  const url = lookup.slug ? `${BASE}/film/${lookup.slug}/` : lookup.uri!;
  if (!/^https:\/\/(boxd\.it|letterboxd\.com)\//.test(url)) return null;

  try {
    const { html, finalUrl } = await fetchHtml(url);
    const meta = parseFilmPage(html, finalUrl, lookup);
    c.set(cacheKey, meta);
    if (meta.slug) c.set(`slug:${meta.slug}`, meta);
    scheduleWrite();
    return meta;
  } catch (e) {
    if (e instanceof BlockedError) throw e;
    return null;
  }
}

/**
 * Henuz onbelleklenmis vibe vektoru olmayan filmleri 20'li toplu Gemini cagrisiyla
 * bir kez zenginlestirir ve disk onbellegine (.cache/films.json) kaydeder.
 */
export async function enrichFilmsWithVibe(films: FilmMeta[]): Promise<FilmMeta[]> {
  if (!hasVibeEnrichmentConfig() || !films.length) return films;
  const missing = films.filter((m) => !m.vibe && m.genres.length > 0);
  if (!missing.length) return films;

  const c = await cache();
  const vibeByKey = new Map<string, FilmMeta["vibe"]>();
  for (let i = 0; i < missing.length; i += 20) {
    const batch = await fetchGeminiVibeBatch(missing.slice(i, i + 20));
    for (const [k, v] of batch) vibeByKey.set(k, v);
  }
  if (!vibeByKey.size) return films;

  let dirty = false;
  const updated = films.map((m) => {
    const vibe = vibeByKey.get(m.key);
    if (!vibe) return m;
    const enriched: FilmMeta = { ...m, vibe };
    if (m.tmdbId) {
      const k1 = `tmdb-v4:${m.key}`;
      const k2 = `tmdbid-v4:${m.tmdbId}`;
      const existing1 = c.get(k1);
      if (existing1) c.set(k1, { ...existing1, vibe });
      else c.set(k1, enriched);
      const existing2 = c.get(k2);
      if (existing2) c.set(k2, { ...existing2, vibe });
      dirty = true;
    }
    return enriched;
  });
  if (dirty) scheduleWrite();
  return updated;
}

/** TMDB veya yerel disk onbelleginden film arar (elle "Birlikte izledik" eklemek icin). */
export async function searchFilms(query: string, limit = 8): Promise<FilmSearchHit[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  if (hasTmdbConfig()) {
    try {
      const hits = await searchTmdbMovies(trimmed, limit);
      if (hits.length) return hits;
    } catch {
      /* TMDB ulasilamazsa yerel onbellege dus */
    }
  }

  const c = await cache();
  const needle = normalizeTitle(trimmed);
  if (!needle) return [];
  const bestByKey = new Map<string, { rank: number; hit: FilmSearchHit }>();
  for (const [k, m] of c.entries()) {
    const rank = k.startsWith("tmdb-v4:") ? 4 : k.startsWith("tmdb-v3:") ? 3 : k.startsWith("tmdb-v2:") ? 2 : k.startsWith("tmdb:") ? 1 : 0;
    if (rank === 0 || !m?.name || !m.tmdbId) continue;
    const prev = bestByKey.get(m.key);
    if (prev && prev.rank >= rank) continue;
    const n1 = normalizeTitle(m.name);
    const n2 = m.originalName ? normalizeTitle(m.originalName) : "";
    if (!n1.includes(needle) && !n2.includes(needle)) continue;
    bestByKey.set(m.key, {
      rank,
      hit: {
        key: m.key,
        tmdbId: m.tmdbId,
        name: m.name,
        originalName: m.originalName && m.originalName !== m.name ? m.originalName : undefined,
        year: m.year,
        poster: m.poster,
      },
    });
  }
  return [...bestByKey.values()]
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map((x) => x.hit);
}

/** Verilen TMDB kimligi icin tam FilmMeta getirir (puan + vibe zenginlestirme ve onbellek dahil). */
export async function getFilmMetaByTmdbId(tmdbId: number, lookup?: Partial<FilmLookup>): Promise<FilmMeta | null> {
  const c = await cache();
  const meta = await resolveTmdbCached(c, tmdbId, lookup);
  if (!meta) return null;
  const [enriched] = await enrichFilmsWithVibe([meta]);
  return enriched ?? meta;
}

export async function discoverFilms(params: {
  seeds: DiscoverSeed[];
  directors?: DiscoverDirector[];
  languages?: string[];
  genreIds: number[];
  excludeGenreIds?: number[];
  genrePairs?: [number, number][];
  excludeKeys: string[];
  excludeTmdbIds: number[];
  lovedKeys?: string[];
  dislikedKeys?: string[];
  limit?: number;
}): Promise<{ films: FilmMeta[]; seedMap: Record<string, SeedHitInfo> }> {
  const c = await cache();
  const excludeKeySet = new Set(params.excludeKeys);
  const excludeTmdbSet = new Set(params.excludeTmdbIds);
  const seedMap: Record<string, SeedHitInfo> = {};
  const available: FilmMeta[] = [];

  if (hasTmdbConfig()) {
    const candidates = await collectDiscoveryIds(
      params.seeds,
      params.genreIds,
      excludeKeySet,
      excludeTmdbSet,
      {
        excludeGenreIds: params.excludeGenreIds,
        genrePairs: params.genrePairs,
        directors: params.directors,
        languages: params.languages,
      },
    );

    const picked = selectDiscoveryCandidates(candidates, params.limit ?? 30);
    const films = await mapLimit(picked, 10, async (cand): Promise<FilmMeta | null> => {
      const meta = await resolveTmdbCached(c, cand.tmdbId, { key: cand.key, name: cand.name, year: cand.year });
      if (!meta) return null;
      seedMap[cand.key] = cand.info;
      return { ...meta, key: cand.key, name: cand.name, year: cand.year ?? meta.year };
    });

    for (const m of films) {
      if (!m) continue;
      available.push(m);
      excludeKeySet.add(m.key);
      if (m.tmdbId !== undefined) excludeTmdbSet.add(m.tmdbId);
    }
    if (picked.length && !available.length) throw new Error("TMDB film detayları alınamadı.");
  }

  // Yerel katalog (onbellek) vibe + anlamsal komsu kesfi (memoized + ortak findSeededCatalogNeighbors)
  const lovedKeys = params.lovedKeys ?? [];
  if (lovedKeys.length > 0 && c.size > 0) {
    const reps = getCatalogRepresentations(c);
    if (reps.size >= 10) {
      const lovedReps: FilmRepresentation[] = [];
      for (const k of lovedKeys) {
        const rep = reps.get(k);
        if (rep) lovedReps.push(rep);
        if (lovedReps.length >= 14) break;
      }
      const dislikedReps: FilmRepresentation[] = [];
      for (const k of params.dislikedKeys ?? []) {
        const rep = reps.get(k);
        if (rep) dislikedReps.push(rep);
        if (dislikedReps.length >= 14) break;
      }
      const neighbors = findSeededCatalogNeighbors(lovedReps, dislikedReps, reps.values(), excludeKeySet, excludeTmdbSet, 16);
      for (const n of neighbors) {
        available.push(n.meta);
        excludeKeySet.add(n.meta.key);
        if (n.meta.tmdbId !== undefined) excludeTmdbSet.add(n.meta.tmdbId);
        seedMap[n.meta.key] ??= { fromSeeds: [{ name: n.closestName, owner: "both" }] };
      }
    }
  }

  const enriched = await enrichFilmsWithVibe(available);
  return { films: enriched, seedMap };
}
