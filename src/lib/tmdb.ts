import { filmKey, normalizeTitle } from "./keys";
import { AUDIENCES, audienceOf, audienceReach } from "./moviePreferences";
import { normalizeTmdbRating } from "./ratings";
import type { FilmLookup, FilmMeta } from "./types";

const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_IMG = "https://image.tmdb.org/t/p/w500";

const regionNames = new Intl.DisplayNames(["tr"], { type: "region" });

export function hasTmdbConfig(): boolean {
  return Boolean(process.env.TMDB_READ_TOKEN || process.env.TMDB_API_KEY);
}

async function tmdbGet<T>(endpoint: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
  const token = process.env.TMDB_READ_TOKEN;
  const apiKey = process.env.TMDB_API_KEY;
  if (!token && !apiKey) throw new Error("TMDB_API_KEY veya TMDB_READ_TOKEN tanımlı değil.");

  const url = new URL(`${TMDB_BASE}${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  if (!token && apiKey) url.searchParams.set("api_key", apiKey);

  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(url.toString(), { headers, cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`TMDB ${res.status} döndü: ${endpoint}`);
  return res.json() as Promise<T>;
}

interface TmdbMovieSummary {
  id: number;
  title: string;
  original_title: string;
  release_date?: string;
  genre_ids?: number[];
  popularity?: number;
  vote_average?: number;
  vote_count?: number;
  poster_path?: string | null;
}

export interface FilmSearchHit {
  key: string;
  tmdbId: number;
  name: string;
  originalName?: string;
  year?: number;
  poster?: string;
}

interface TmdbListResponse {
  results: TmdbMovieSummary[];
}

interface TmdbPersonSearchResponse {
  results: { id: number; name: string; known_for_department?: string; popularity?: number }[];
}

interface TmdbPersonCreditsResponse {
  crew?: (TmdbMovieSummary & { job?: string })[];
}

const MAX_PERSON_CACHE = 2000;
const personIdCache = new Map<string, number | null>();

async function resolveDirectorId(name: string): Promise<number | null> {
  const cacheKey = name.trim().toLowerCase();
  if (!cacheKey) return null;
  if (personIdCache.has(cacheKey)) return personIdCache.get(cacheKey) ?? null;
  try {
    const res = await tmdbGet<TmdbPersonSearchResponse>("/search/person", {
      query: name,
      include_adult: "false",
      language: "en-US",
    });
    const target = normalizeTitle(name);
    const best = res.results
      .map((person) => {
        let score = normalizeTitle(person.name) === target ? 100 : 0;
        if (person.known_for_department === "Directing") score += 40;
        score += Math.min(20, (person.popularity ?? 0) / 2);
        return { id: person.id, score };
      })
      .sort((a, b) => b.score - a.score)[0];
    const resolved = best && best.score >= 100 ? best.id : null;
    if (personIdCache.size >= MAX_PERSON_CACHE) {
      const oldest = personIdCache.keys().next().value;
      if (oldest !== undefined) personIdCache.delete(oldest);
    }
    personIdCache.set(cacheKey, resolved);
    return resolved;
  } catch {
    return null;
  }
}

interface TmdbCredits {
  cast?: { name: string; original_name?: string; order?: number }[];
  crew?: { name: string; original_name?: string; job?: string }[];
}

interface TmdbMovieDetail {
  id: number;
  imdb_id?: string | null;
  title: string;
  original_title: string;
  original_language?: string;
  overview?: string;
  release_date?: string;
  runtime?: number | null;
  vote_average?: number;
  vote_count?: number;
  poster_path?: string | null;
  genres?: { id: number; name: string }[];
  production_countries?: { iso_3166_1: string; name: string }[];
  keywords?: { keywords?: { id: number; name: string }[] };
  credits?: TmdbCredits;
}

const NON_LATIN_CREDIT = /[^\u0000-\u024F\u1E00-\u1EFF\s.'’\-&,()0-9]/;

export function hasNonLatinCredit(names: string[]): boolean {
  return names.some((n) => NON_LATIN_CREDIT.test(n));
}

function extractCredits(credits?: TmdbCredits) {
  const directors = [...new Set((credits?.crew ?? [])
    .filter((c) => c.job === "Director")
    .map((c) => c.name)
    .filter(Boolean))];
  const directorSet = new Set(directors);
  const writers = [...new Set((credits?.crew ?? [])
    .filter((c) => (c.job === "Screenplay" || c.job === "Writer") && c.name && !directorSet.has(c.name))
    .map((c) => c.name))].slice(0, 3);
  const actors = (credits?.cast ?? [])
    .slice()
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .slice(0, 8)
    .map((c) => c.name)
    .filter(Boolean);
  return { directors, writers, actors };
}

function pickBestMatch(results: TmdbMovieSummary[], lookup: FilmLookup): TmdbMovieSummary | null {
  if (!results.length) return null;
  const target = normalizeTitle(lookup.name);
  const scored = results.map((item) => {
    const itemYear = item.release_date ? Number(item.release_date.slice(0, 4)) : undefined;
    const tNorm = normalizeTitle(item.title);
    const oNorm = normalizeTitle(item.original_title);
    let score = 0;
    const exactTitle = tNorm === target || oNorm === target;
    if (exactTitle) score += 100;
    else if (tNorm.includes(target) || oNorm.includes(target) || target.includes(tNorm)) score += 40;

    if (lookup.year && itemYear) {
      const diff = Math.abs(lookup.year - itemYear);
      if (diff === 0) score += 60;
      else if (diff === 1) score += 25;
      else if (!exactTitle || diff > 3) score -= diff * 20;
      else score -= diff * 5;
    }
    score += Math.min(15, (item.popularity ?? 0) / 5);
    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].score >= 30 ? scored[0].item : null;
}

function countryLabel(c: { iso_3166_1: string; name: string }): string {
  try {
    return regionNames.of(c.iso_3166_1) || c.name;
  } catch {
    return c.name;
  }
}

export async function fetchTmdbMovieDetail(tmdbId: number, lookup?: Partial<FilmLookup>): Promise<FilmMeta> {
  const detail = await tmdbGet<TmdbMovieDetail>(`/movie/${tmdbId}`, {
    append_to_response: "credits,keywords",
    language: "tr-TR",
  });

  const year =
    lookup?.year ?? (detail.release_date && /^\d{4}/.test(detail.release_date) ? Number(detail.release_date.slice(0, 4)) : undefined);
  const imdbId = detail.imdb_id && /^tt\d+$/.test(detail.imdb_id) ? detail.imdb_id : undefined;
  let { directors, writers, actors } = extractCredits(detail.credits);
  if (hasNonLatinCredit([...directors, ...writers, ...actors.slice(0, 5)])) {
    try {
      const enCredits = await tmdbGet<TmdbCredits>(`/movie/${tmdbId}/credits`, { language: "en-US" });
      const latin = extractCredits(enCredits);
      if (latin.directors.length) directors = latin.directors;
      if (latin.writers.length) writers = latin.writers;
      if (latin.actors.length) actors = latin.actors;
    } catch {
      /* Latin kredi yedegi alinamazsa mevcut degerlerle devam et */
    }
  }

  const genres = [...new Set((detail.genres ?? []).map((g) => g.name.trim()).filter(Boolean))];
  const genreIds = (detail.genres ?? []).map((g) => g.id);
  const keywords = [...new Set((detail.keywords?.keywords ?? [])
    .map((k) => k.name.trim().toLowerCase())
    .filter(Boolean))].slice(0, 24);
  const countries = [...new Set((detail.production_countries ?? []).map(countryLabel).filter(Boolean))];

  const key = lookup?.key ?? filmKey(detail.original_title || detail.title, year);
  const url = lookup?.slug
    ? `https://letterboxd.com/film/${lookup.slug}/`
    : lookup?.uri || `https://www.themoviedb.org/movie/${detail.id}`;
  const tmdbRating = normalizeTmdbRating(detail.vote_average, detail.vote_count);

  return {
    key,
    slug: lookup?.slug || `tmdb-${detail.id}`,
    name: lookup?.name || detail.title || detail.original_title,
    originalName: detail.original_title,
    originalLanguage: detail.original_language || undefined,
    year,
    tmdbId: detail.id,
    imdbId,
    genreIds,
    directors,
    writers: writers.length ? writers : undefined,
    actors,
    genres,
    keywords: keywords.length ? keywords : undefined,
    countries,
    runtime: detail.runtime && detail.runtime > 0 ? detail.runtime : undefined,
    avgRating: tmdbRating?.normalized,
    voteCount: detail.vote_count,
    ratings: tmdbRating ? { tmdb: tmdbRating } : undefined,
    poster: detail.poster_path ? `${TMDB_IMG}${detail.poster_path}` : undefined,
    url,
    description: detail.overview || undefined,
  };
}

export async function fetchTmdbFilmMeta(lookup: FilmLookup): Promise<FilmMeta | null> {
  let search = await tmdbGet<TmdbListResponse>("/search/movie", {
    query: lookup.name,
    year: lookup.year,
    include_adult: "false",
    language: "en-US",
  });

  if (!search.results.length && lookup.year) {
    search = await tmdbGet<TmdbListResponse>("/search/movie", {
      query: lookup.name,
      include_adult: "false",
      language: "en-US",
    });
  }

  const best = pickBestMatch(search.results, lookup);
  if (!best) return null;
  return fetchTmdbMovieDetail(best.id, lookup);
}

export async function searchTmdbMovies(rawQuery: string, limit = 8): Promise<FilmSearchHit[]> {
  const trimmed = rawQuery.trim();
  if (trimmed.length < 2) return [];
  const yearMatch = trimmed.match(/\((\d{4})\)$|\s((?:19|20)\d{2})$/);
  const year = yearMatch ? Number(yearMatch[1] ?? yearMatch[2]) : undefined;
  const query = yearMatch ? trimmed.slice(0, yearMatch.index).trim() : trimmed;
  if (!query) return [];

  const res = await tmdbGet<TmdbListResponse>("/search/movie", {
    query,
    year,
    include_adult: "false",
    language: "en-US",
  });

  const seen = new Set<number>();
  const hits: FilmSearchHit[] = [];
  for (const item of res.results) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const itemYear = item.release_date && /^\d{4}/.test(item.release_date) ? Number(item.release_date.slice(0, 4)) : undefined;
    const name = item.title || item.original_title;
    if (!name) continue;
    hits.push({
      key: filmKey(item.original_title || name, itemYear),
      tmdbId: item.id,
      name,
      originalName: item.original_title && item.original_title !== name ? item.original_title : undefined,
      year: itemYear,
      poster: item.poster_path ? `${TMDB_IMG}${item.poster_path}` : undefined,
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

export interface DiscoverSeed {
  tmdbId: number;
  name: string;
  owner: "A" | "B" | "both";
  priority?: "shared_love";
}

export interface DiscoverDirector {
  name: string;
  owner: "A" | "B" | "both";
}

export interface SeedHitInfo {
  fromSeeds: { name: string; owner: "A" | "B" | "both"; sharedLove?: boolean }[];
  fromDirector?: { name: string; owner: "A" | "B" | "both" };
  cultCanon?: boolean;
  inventiveVibe?: boolean;
}

interface DiscoveryCandidate {
  tmdbId: number;
  info: SeedHitInfo;
  key: string;
  name: string;
  year?: number;
  rank: number;
  voteCount?: number;
}

export function selectDiscoveryCandidates(candidates: DiscoveryCandidate[], limit: number) {
  const ranked = [...candidates].sort((a, b) => b.rank - a.rank);
  const quotas = [0.65, 0.32, 0.03];
  const batch = new Map<number, DiscoveryCandidate>();

  const sharedLoveCap = Math.floor(limit * 0.2);
  const blindSpotCap = Math.floor(limit * 0.22);
  const vibeCap = Math.floor(limit * 0.12);
  const dirCounts = new Map<string, number>();
  const canTakeDirector = (movie: DiscoveryCandidate) => {
    const dirName = movie.info.fromDirector?.name;
    return !dirName || (dirCounts.get(dirName) ?? 0) < 2;
  };
  const take = (movie: DiscoveryCandidate) => {
    batch.set(movie.tmdbId, movie);
    const dirName = movie.info.fromDirector?.name;
    if (dirName) dirCounts.set(dirName, (dirCounts.get(dirName) ?? 0) + 1);
  };

  let sharedAdded = 0;
  for (const movie of ranked) {
    if (batch.size >= limit || sharedAdded >= sharedLoveCap) break;
    if (!movie.info.fromSeeds.some((s) => s.sharedLove)) continue;
    if (!canTakeDirector(movie)) continue;
    take(movie);
    sharedAdded++;
  }

  let blindAdded = 0;
  for (const movie of ranked) {
    if (batch.size >= limit || blindAdded >= blindSpotCap) break;
    if (batch.has(movie.tmdbId)) continue;
    if (!movie.info.fromDirector && !movie.info.cultCanon) continue;
    if (!canTakeDirector(movie)) continue;
    take(movie);
    blindAdded++;
  }

  let vibeAdded = 0;
  for (const movie of ranked) {
    if (batch.size >= limit || vibeAdded >= vibeCap) break;
    if (batch.has(movie.tmdbId) || !movie.info.inventiveVibe) continue;
    if (!canTakeDirector(movie)) continue;
    take(movie);
    vibeAdded++;
  }

  const remaining = Math.max(0, limit - batch.size);
  const groupIdx = new Map<string, number>(AUDIENCES.map(({ id }, idx) => [id, idx]));
  const groups: DiscoveryCandidate[][] = AUDIENCES.map(() => []);
  for (const movie of ranked) {
    const aud = audienceOf(movie.voteCount);
    const idx = aud ? groupIdx.get(aud) : undefined;
    if (idx !== undefined) groups[idx].push(movie);
  }
  for (const [index, group] of groups.entries()) {
    let added = 0;
    const cap = Math.floor(remaining * quotas[index]);
    for (const movie of group) {
      if (batch.size >= limit || added >= cap) break;
      if (batch.has(movie.tmdbId) || !canTakeDirector(movie)) continue;
      take(movie);
      added++;
    }
  }
  const overflow = [...groups.flat(), ...ranked];
  for (const movie of overflow) {
    if (batch.size >= limit) break;
    if (!batch.has(movie.tmdbId) && canTakeDirector(movie)) take(movie);
  }
  for (const movie of overflow) {
    if (batch.size >= limit) break;
    if (!batch.has(movie.tmdbId)) take(movie);
  }
  return [...batch.values()].sort((a, b) => b.rank - a.rank);
}

export async function collectDiscoveryIds(
  seeds: DiscoverSeed[],
  genreIds: number[],
  excludeKeys: Set<string>,
  excludeTmdbIds: Set<number>,
  options?: {
    excludeGenreIds?: number[];
    genrePairs?: [number, number][];
    directors?: DiscoverDirector[];
    languages?: string[];
  },
): Promise<DiscoveryCandidate[]> {
  const pool = new Map<number, {
    item: TmdbMovieSummary;
    fromSeeds: SeedHitInfo["fromSeeds"];
    fromDirector?: DiscoverDirector;
    cultCanon: boolean;
    inventiveVibe: boolean;
    seedRank: number;
    directorRank: number;
    canonRank: number;
    vibeRank: number;
    discoveryRank: number;
  }>();
  const entryFor = (item: TmdbMovieSummary) => {
    const entry = pool.get(item.id) ?? {
      item,
      fromSeeds: [],
      cultCanon: false,
      inventiveVibe: false,
      seedRank: 0,
      directorRank: 0,
      canonRank: 0,
      vibeRank: 0,
      discoveryRank: 0,
    };
    pool.set(item.id, entry);
    return entry;
  };

  const isExcluded = (m: TmdbMovieSummary) => {
    if (excludeTmdbIds.has(m.id)) return true;
    const y = m.release_date && /^\d{4}/.test(m.release_date) ? Number(m.release_date.slice(0, 4)) : undefined;
    if (excludeKeys.has(filmKey(m.title, y)) || excludeKeys.has(filmKey(m.original_title, y))) return true;
    // Yıl kayması (+/-1) için de kontrol
    if (y) {
      for (const d of [-1, 1]) {
        if (excludeKeys.has(filmKey(m.title, y + d)) || excludeKeys.has(filmKey(m.original_title, y + d))) return true;
      }
    }
    return false;
  };

  // Türleri OR ile birleştirerek tek bir tür kombinasyonunun havuzu ele geçirmesini önle.
  const withGenres = genreIds.slice(0, 4).join("|");
  const baseExcluded = genreIds.includes(99) ? [10770] : [99, 10770];
  const likedGenreSet = new Set(genreIds);
  const extraExcluded = (options?.excludeGenreIds ?? []).filter((id) => !likedGenreSet.has(id));
  const excludedGenreSet = new Set(extraExcluded);
  const withoutGenres = [...new Set([...baseExcluded, ...extraExcluded])].join(",");
  const canonWithoutGenres = [...new Set([...baseExcluded, ...extraExcluded, ...(likedGenreSet.has(10402) ? [] : [10402])])].join(",");

  const recordSeedHit = (entry: ReturnType<typeof entryFor>, seed: DiscoverSeed) => {
    const existing = entry.fromSeeds.find((s) => s.name === seed.name && s.owner === seed.owner);
    if (existing) {
      if (seed.priority === "shared_love") existing.sharedLove = true;
      return;
    }
    entry.fromSeeds.push({
      name: seed.name,
      owner: seed.owner,
      ...(seed.priority === "shared_love" ? { sharedLove: true } : {}),
    });
  };

  // 1. Favori filmlerden TMDB recommendations (+ ortak bayılınanlar için similar)
  const seedQueries = Promise.all(
    seeds.slice(0, 14).map(async (seed) => {
      const isSharedLove = seed.priority === "shared_love";
      const endpoints = isSharedLove
        ? [
          { path: `/movie/${seed.tmdbId}/recommendations`, top: 18, minVotes: 250, minAvg: 6.4, ownerBonus: 7.2 },
          { path: `/movie/${seed.tmdbId}/similar`, top: 10, minVotes: 400, minAvg: 7.0, ownerBonus: 5.4 },
        ]
        : [
          {
            path: `/movie/${seed.tmdbId}/recommendations`,
            top: 14,
            minVotes: 250,
            minAvg: 6.4,
            ownerBonus: seed.owner === "both" ? 5 : 3.5,
          },
        ];

      await Promise.all(
        endpoints.map(async ({ path: ep, top, minVotes, minAvg, ownerBonus }) => {
          try {
            const res = await tmdbGet<TmdbListResponse>(ep, { language: "en-US", page: 1 });
            for (const [idx, m] of res.results.slice(0, top).entries()) {
              if ((m.vote_count ?? 0) < minVotes || (m.vote_average ?? 0) < minAvg) continue;
              if (isSharedLove && (m.genre_ids ?? []).some((id) => excludedGenreSet.has(id))) continue;
              if (isExcluded(m)) continue;
              const entry = entryFor(m);
              recordSeedHit(entry, seed);
              entry.seedRank = Math.max(entry.seedRank, ownerBonus + Math.max(0, top - idx) * 0.15);
            }
          } catch {
            /* Tekil seed hatasını yoksay */
          }
        }),
      );
    }),
  );

  // 2. Sevilen yönetmenlerin henüz izlenmemiş güçlü filmleri (kör nokta taraması)
  const directorQueries = Promise.all(
    (options?.directors ?? []).slice(0, 6).map(async (director) => {
      try {
        const personId = await resolveDirectorId(director.name);
        if (!personId) return;
        const credits = await tmdbGet<TmdbPersonCreditsResponse>(`/person/${personId}/movie_credits`, { language: "en-US" });
        const seenIds = new Set<number>();
        const directed = (credits.crew ?? [])
          .filter((m) => {
            if (m.job !== "Director" || seenIds.has(m.id)) return false;
            seenIds.add(m.id);
            if ((m.vote_count ?? 0) < 400 || (m.vote_average ?? 0) < 7.0) return false;
            if (isExcluded(m)) return false;
            if (director.owner !== "both" && (m.genre_ids ?? []).some((id) => excludedGenreSet.has(id))) return false;
            return true;
          })
          .sort((a, b) =>
            (b.vote_average ?? 0) * Math.log10(1 + (b.vote_count ?? 0))
            - (a.vote_average ?? 0) * Math.log10(1 + (a.vote_count ?? 0)))
          .slice(0, 6);

        for (const m of directed) {
          const entry = entryFor(m);
          if (!entry.fromDirector) entry.fromDirector = { name: director.name, owner: director.owner };
          else if (entry.fromDirector.name === director.name && entry.fromDirector.owner !== director.owner) {
            entry.fromDirector = { name: director.name, owner: "both" };
          }
          const dirScore = (director.owner === "both" ? 6.0 : 4.5) + Math.max(0, (m.vote_average ?? 7) - 7) * 1.1;
          entry.directorRank = Math.max(entry.directorRank, dirScore);
        }
      } catch {
        /* Tekil yönetmen hatasını yoksay */
      }
    }),
  );

  // 2b. Yaratıcı yüksek konsept / EEAAO çizgisi arka plan keşfi
  const vibeAnchors = [
    { tmdbId: 545611, minVotes: 500, minAvg: 7.0, top: 14 }, // Everything Everywhere All at Once
    { tmdbId: 38, minVotes: 800, minAvg: 7.2, top: 10 }, // Eternal Sunshine of the Spotless Mind
  ];
  const vibeQueries = excludedGenreSet.has(878) || excludedGenreSet.has(35)
    ? Promise.resolve()
    : Promise.all(
      vibeAnchors.map(async (anchor) => {
        try {
          const res = await tmdbGet<TmdbListResponse>(`/movie/${anchor.tmdbId}/recommendations`, { language: "en-US", page: 1 });
          for (const [idx, m] of res.results.slice(0, anchor.top).entries()) {
            if ((m.vote_count ?? 0) < anchor.minVotes || (m.vote_average ?? 0) < anchor.minAvg) continue;
            if ((m.genre_ids ?? []).some((id) => excludedGenreSet.has(id))) continue;
            if (isExcluded(m)) continue;
            const entry = entryFor(m);
            entry.inventiveVibe = true;
            entry.vibeRank = Math.max(
              entry.vibeRank,
              3.8 + Math.max(0, (m.vote_average ?? 7.2) - 7.2) * 1.2 + Math.max(0, anchor.top - idx) * 0.08,
            );
          }
        } catch {
          /* Tekil vibe çapasını yoksay */
        }
      }),
    );

  type QueryPlan = {
    audience: (typeof AUDIENCES)[number];
    genres: string;
    withoutGenres?: string;
    sortBy: string;
    page: number;
    pairBoost?: number;
    voteCountGte?: number;
    voteAverageGte?: number;
    releaseDateLte?: string;
    originalLanguage?: string;
    canonBonus?: number;
    vibeBonus?: number;
  };
  const queryPlans: QueryPlan[] = AUDIENCES.flatMap((audience) => {
    if (audience.id === "niche") return [];
    const pages = audience.id === "popular" ? 4 : 3;
    const sortBy = audience.id === "popular" ? "vote_count.desc" : "popularity.desc";
    return Array.from({ length: pages }, (_, index) => ({ audience, genres: withGenres, sortBy, page: index + 1 }));
  });
  for (const [g1, g2] of (options?.genrePairs ?? []).slice(0, 2)) {
    queryPlans.push({ audience: AUDIENCES[0], genres: `${g1},${g2}`, sortBy: "vote_count.desc", page: 1, pairBoost: 1.2 });
    queryPlans.push({ audience: AUDIENCES[1], genres: `${g1},${g2}`, sortBy: "popularity.desc", page: 1, pairBoost: 1.2 });
  }
  for (const page of [1, 2, 3]) {
    queryPlans.push({ audience: AUDIENCES[0], genres: "", sortBy: "popularity.desc", page });
    if (withGenres) queryPlans.push({ audience: AUDIENCES[0], genres: "", sortBy: "vote_count.desc", page });
  }

  // 3. Kült / kanon sinema taraması (vote_average.desc ile yüksek puanlı klasikler ve dünya sineması)
  if (withGenres) {
    for (const page of [1, 2]) {
      queryPlans.push({
        audience: AUDIENCES[0],
        genres: withGenres,
        withoutGenres: canonWithoutGenres,
        sortBy: "vote_average.desc",
        page,
        voteCountGte: 1500,
        voteAverageGte: 7.7,
        releaseDateLte: "2005-12-31",
        canonBonus: 4.8,
      });
      queryPlans.push({
        audience: AUDIENCES[0],
        genres: withGenres,
        withoutGenres: canonWithoutGenres,
        sortBy: "vote_average.desc",
        page,
        voteCountGte: 2500,
        voteAverageGte: 7.8,
        canonBonus: 4.5,
      });
    }
  }
  for (const page of [1, 2]) {
    queryPlans.push({
      audience: AUDIENCES[0],
      genres: "",
      withoutGenres: canonWithoutGenres,
      sortBy: "vote_average.desc",
      page,
      voteCountGte: 4000,
      voteAverageGte: 8.0,
      releaseDateLte: "2010-12-31",
      canonBonus: 3.6,
    });
  }
  for (const lang of (options?.languages ?? []).filter((l) => /^[a-z]{2}$/i.test(l) && l.toLowerCase() !== "en").slice(0, 2)) {
    queryPlans.push({
      audience: AUDIENCES[1],
      genres: "",
      withoutGenres: canonWithoutGenres,
      sortBy: "vote_average.desc",
      page: 1,
      voteCountGte: 1000,
      voteAverageGte: 7.7,
      originalLanguage: lang.toLowerCase(),
      canonBonus: 4.4,
    });
  }

  // 3b. Türler arası yüksek konsept + absürt/duygusal keşif taraması
  const vibePairs: { genres: [number, number]; voteCountGte: number; voteAverageGte: number }[] = [
    { genres: [878, 35], voteCountGte: 1200, voteAverageGte: 7.3 },
    { genres: [14, 35], voteCountGte: 1200, voteAverageGte: 7.3 },
    { genres: [878, 18], voteCountGte: 1800, voteAverageGte: 7.5 },
  ];
  for (const { genres: [g1, g2], voteCountGte, voteAverageGte } of vibePairs) {
    if (excludedGenreSet.has(g1) || excludedGenreSet.has(g2)) continue;
    queryPlans.push({
      audience: AUDIENCES[0],
      genres: `${g1},${g2}`,
      withoutGenres: canonWithoutGenres,
      sortBy: "vote_average.desc",
      page: 1,
      voteCountGte,
      voteAverageGte,
      vibeBonus: 3.4,
    });
  }

  const audienceQueries = Promise.all(
    queryPlans.map(async (plan) => {
      const { audience, genres, sortBy, page, pairBoost = 0, canonBonus = 0, vibeBonus = 0 } = plan;
      try {
        const res = await tmdbGet<TmdbListResponse>("/discover/movie", {
          with_genres: genres,
          without_genres: plan.withoutGenres ?? withoutGenres,
          sort_by: sortBy,
          "vote_count.gte": plan.voteCountGte ?? Math.max(audience.min, 50),
          "vote_count.lte": !canonBonus && !vibeBonus && "max" in audience ? audience.max : undefined,
          "vote_average.gte": plan.voteAverageGte ?? 6.8,
          "primary_release_date.lte": plan.releaseDateLte,
          with_original_language: plan.originalLanguage,
          include_adult: "false",
          language: "en-US",
          page,
        });
        for (const m of res.results) {
          if (isExcluded(m)) continue;
          const entry = entryFor(m);
          if (canonBonus > 0) {
            entry.cultCanon = true;
            entry.canonRank = Math.max(entry.canonRank, canonBonus + Math.max(0, (m.vote_average ?? 7.5) - 7.5) * 1.4);
          } else if (vibeBonus > 0) {
            entry.inventiveVibe = true;
            entry.vibeRank = Math.max(entry.vibeRank, vibeBonus + Math.max(0, (m.vote_average ?? 7.3) - 7.3) * 1.3);
          } else {
            const discoveryRank = 2 + Number(Boolean(genres)) * 2 + pairBoost + ((m.vote_average ?? 7) - 7) * 0.8;
            entry.discoveryRank = Math.max(entry.discoveryRank, discoveryRank);
          }
        }
        return true;
      } catch {
        return false;
      }
    }),
  );
  const [, , , queryResults] = await Promise.all([seedQueries, directorQueries, vibeQueries, audienceQueries]);
  if (!pool.size && queryResults.every((succeeded) => !succeeded)) {
    throw new Error("TMDB keşif verileri alınamadı.");
  }

  return [...pool.entries()]
    .map(([tmdbId, e]) => {
      const year = e.item.release_date && /^\d{4}/.test(e.item.release_date) ? Number(e.item.release_date.slice(0, 4)) : undefined;
      const hasBoth = e.fromSeeds.some((s) => s.owner === "both")
        || (e.fromSeeds.some((s) => s.owner === "A") && e.fromSeeds.some((s) => s.owner === "B"));
      const hasSharedLove = e.fromSeeds.some((s) => s.sharedLove);
      return {
        tmdbId,
        info: {
          fromSeeds: e.fromSeeds,
          fromDirector: e.fromDirector,
          cultCanon: e.cultCanon || undefined,
          inventiveVibe: e.inventiveVibe || undefined,
        },
        key: filmKey(e.item.title || e.item.original_title, year),
        name: e.item.title || e.item.original_title,
        year,
        rank: e.seedRank + e.directorRank + e.canonRank + e.vibeRank + e.discoveryRank + Math.min(2, Math.max(0, e.fromSeeds.length - 1))
          + (hasBoth ? 3.5 : 0)
          + (hasSharedLove ? 2.0 : 0)
          + 5 * audienceReach(e.item.vote_count),
        voteCount: e.item.vote_count,
      };
    })
    .sort((a, b) => b.rank - a.rank || (b.voteCount ?? 0) - (a.voteCount ?? 0) || a.tmdbId - b.tmdbId);
}
