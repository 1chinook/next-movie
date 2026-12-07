import { genrePairsOf } from "./engine/features";
import type { DiscoverDirector, DiscoverSeed, SeedHitInfo } from "./tmdb";
import type { FilmMeta, FilmRef, UserData } from "./types";
import { audienceReach, MOODS, moodsFor, type Mood } from "./moviePreferences";
import { clamp, meanSd, recencyWeights } from "./utils";

export type FeatureKind = "genre" | "director" | "actor" | "decade" | "country" | "language" | "runtime";

const KIND_WEIGHT: Record<FeatureKind, number> = { genre: 1.0, director: 2.4, actor: 0.9, decade: 0.5, country: 0.55, language: 0.4, runtime: 0.35 };
const PRIOR_K: Record<FeatureKind, number> = { genre: 3.0, director: 1.4, actor: 1.8, decade: 2.5, country: 2.5, language: 2.5, runtime: 2.5 };
const SECONDARY_PRIOR = { genrePair: 2.2, mood: 3.0, writer: 1.6, keyword: 2.5 } as const;
const ACTOR_POS_WEIGHTS = [1.0, 0.9, 0.75, 0.6, 0.45] as const;
const COUNTRY_POS_WEIGHTS = [1.0, 0.75] as const;

export const KIND_LABEL: Record<FeatureKind, string> = {
  genre: "Tür",
  director: "Yönetmen",
  actor: "Oyuncu",
  decade: "Dönem",
  country: "Ülke",
  language: "Dil",
  runtime: "Süre",
};

interface FeatureStat {
  kind: FeatureKind;
  name: string;
  /** Ağırlıklı beğeni skoru (pozitif = seviyor) */
  score: number;
  count: number;
  ratedCount: number;
  avgRating?: number;
}

interface PreferenceCenter {
  mean: number;
  sd: number;
}

export interface Profile {
  label: string;
  watchedCount: number;
  watchlistCount: number;
  ratedCount: number;
  avgRating?: number;
  ratingHist: number[]; // 10 kova: 0.5 .. 5
  analyzedCount: number;
  avgRuntime?: number;
  avgYear?: number;
  features: Map<string, FeatureStat>;
  genrePairs: Map<string, FeatureStat>;
  moods: Map<Mood, FeatureStat>;
  writers: Map<string, FeatureStat>;
  keywords: Map<string, FeatureStat>;
  reachPref?: PreferenceCenter;
  runtimePref?: PreferenceCenter;
  yearPref?: PreferenceCenter;
  top: Record<FeatureKind, FeatureStat[]>;
  disliked: FeatureStat[];
  favorites: { meta: FilmMeta; rating?: number; liked?: boolean; rewatched?: boolean; sharedLove?: boolean }[];
}

export type Depth = "fast" | "normal" | "deep";
export const DEPTH_LIMITS: Record<Depth, { profile: number; candidates: number }> = {
  fast: { profile: 70, candidates: 80 },
  normal: { profile: 140, candidates: 160 },
  deep: { profile: 260, candidates: 320 },
};

const fkey = (kind: FeatureKind, name: string) => `${kind}:${name}`;
const decadeOf = (y?: number) => (y ? `${Math.floor(y / 10) * 10}'ler` : null);
const languageNames = new Intl.DisplayNames("tr", { type: "language", fallback: "code" });

function runtimeBand(minutes: number) {
  if (minutes < 90) return "90 dk altı";
  if (minutes < 120) return "90–119 dk";
  if (minutes < 150) return "120–149 dk";
  return "150 dk ve üzeri";
}

function featuresOf(m: FilmMeta): { kind: FeatureKind; name: string; posWeight: number }[] {
  const out: { kind: FeatureKind; name: string; posWeight: number }[] = [];
  m.genres.forEach((name) => out.push({ kind: "genre", name, posWeight: 1 }));
  m.directors.forEach((name) => out.push({ kind: "director", name, posWeight: 1 }));
  m.actors.slice(0, 5).forEach((name, idx) => out.push({ kind: "actor", name, posWeight: ACTOR_POS_WEIGHTS[idx] ?? 0.45 }));
  m.countries.slice(0, 2).forEach((name, idx) => out.push({ kind: "country", name, posWeight: COUNTRY_POS_WEIGHTS[idx] ?? 0.75 }));
  const d = decadeOf(m.year);
  if (d) out.push({ kind: "decade", name: d, posWeight: 1 });
  if (m.originalLanguage && /^[a-z]{2,3}$/i.test(m.originalLanguage)) {
    out.push({ kind: "language", name: languageNames.of(m.originalLanguage.toLowerCase()) ?? m.originalLanguage, posWeight: 1 });
  }
  if (m.runtime && m.runtime > 0) out.push({ kind: "runtime", name: runtimeBand(m.runtime), posWeight: 1 });
  return out;
}

function weightedMeanSd(samples: { val: number; weight: number }[]): PreferenceCenter | undefined {
  if (samples.length < 3) return undefined;
  let totalW = 0;
  let sum = 0;
  for (const s of samples) {
    totalW += s.weight;
    sum += s.val * s.weight;
  }
  if (!totalW) return undefined;
  const mean = sum / totalW;
  let sq = 0;
  for (const s of samples) sq += s.weight * (s.val - mean) ** 2;
  return { mean, sd: Math.sqrt(sq / totalW) };
}

// ---------------------------------------------------------------------------
// Hangi filmlerin detayı çekilecek? (Dengeli örnekleme)
// ---------------------------------------------------------------------------

export function pickProfileFilms(user: UserData, depth: Depth): FilmRef[] {
  const limit = DEPTH_LIMITS[depth].profile;
  if (user.watched.length <= limit) return [...user.watched];

  const picked = new Map<string, FilmRef>();
  const addAll = (items: FilmRef[], cap: number) => {
    for (const f of items) {
      if (picked.size >= limit || cap <= 0) break;
      if (!picked.has(f.key)) {
        picked.set(f.key, f);
        cap--;
      }
    }
  };

  // 0. Birlikte izlenen / ortak bayılınan filmler profilden düşmesin
  const sharedWatched = user.watched
    .filter((f) => f.shared || f.sharedLove)
    .sort((a, b) => Number(Boolean(b.sharedLove)) - Number(Boolean(a.sharedLove)) || (b.rating ?? 4.1) - (a.rating ?? 4.1));
  addAll(sharedWatched, limit);

  // 1. %55: En yüksek puanlı / beğenilen / tekrar izlenen favoriler
  const positives = user.watched
    .filter((f) => (f.rating !== undefined && f.rating >= 3.5) || f.liked || f.rewatched)
    .sort((a, b) =>
      (b.rating ?? 4.1) + (b.liked ? 0.4 : 0) + (b.rewatched ? 0.5 : 0)
      - ((a.rating ?? 4.1) + (a.liked ? 0.4 : 0) + (a.rewatched ? 0.5 : 0)));
  addAll(positives, Math.round(limit * 0.55));

  // 2. %20: En düşük puanlılar (neyi sevmediğini öğrenmek için)
  const negatives = user.watched
    .filter((f) => f.rating !== undefined && f.rating <= 3)
    .sort((a, b) => (a.rating ?? 3) - (b.rating ?? 3));
  addAll(negatives, Math.round(limit * 0.2));

  // 3. Kalan kota: izleme geçmişine eşit yayılmış filmler (en yeniler + aradakiler)
  const rest = user.watched.filter((f) => !picked.has(f.key));
  const remaining = limit - picked.size;
  if (remaining > 0 && rest.length) {
    const step = rest.length / remaining;
    for (let i = 0; i < remaining && Math.floor(i * step) < rest.length; i++) {
      const f = rest[Math.floor(i * step)];
      picked.set(f.key, f);
    }
  }

  return [...picked.values()];
}

export interface Candidate {
  ref: FilmRef;
  inA: boolean;
  inB: boolean;
  source: "watchlist" | "discover";
  seedInfo?: SeedHitInfo;
}

function sampleEvenly<T>(arr: T[], count: number): T[] {
  if (arr.length <= count) return arr;
  const out: T[] = [];
  const step = arr.length / count;
  for (let i = 0; i < count; i++) out.push(arr[Math.floor(i * step)]);
  return out;
}

export function buildCandidates(a: UserData, b: UserData, depth: Depth): Candidate[] {
  const seenKeys = new Set([...a.watched, ...b.watched].map((f) => f.key));
  const seenSlugs = new Set([...a.watched, ...b.watched].flatMap((f) => (f.slug ? [f.slug] : [])));
  const map = new Map<string, Candidate>();
  for (const [list, side] of [
    [a.watchlist, "A"],
    [b.watchlist, "B"],
  ] as const) {
    for (const ref of list) {
      if (seenKeys.has(ref.key) || (ref.slug && seenSlugs.has(ref.slug))) continue;
      const c = map.get(ref.key) ?? { ref: { ...ref }, inA: false, inB: false, source: "watchlist" as const };
      if (side === "A") c.inA = true;
      else c.inB = true;
      c.ref.slug ??= ref.slug;
      c.ref.uri ??= ref.uri;
      map.set(ref.key, c);
    }
  }
  const all = [...map.values()];
  const both = all.filter((c) => c.inA && c.inB);
  const onlyA = all.filter((c) => c.inA && !c.inB);
  const onlyB = all.filter((c) => c.inB && !c.inA);

  const singleCap = Math.max(0, DEPTH_LIMITS[depth].candidates - both.length);
  const shareA = Math.max(Math.ceil(singleCap / 2), singleCap - onlyB.length);
  const pickedA = sampleEvenly(onlyA, shareA);
  const pickedB = sampleEvenly(onlyB, singleCap - pickedA.length);
  return [...both, ...pickedA, ...pickedB];
}

// ---------------------------------------------------------------------------
// Zevk profili
// ---------------------------------------------------------------------------

interface Accumulator extends FeatureStat {
  sumW: number;
  sumWeight: number;
  sumR: number;
}

function accumulateStat(
  map: Map<string, Accumulator>,
  key: string,
  kind: FeatureKind,
  name: string,
  sentiment: number,
  obsWeight: number,
  rating?: number,
) {
  const s = map.get(key) ?? { kind, name, score: 0, count: 0, ratedCount: 0, sumW: 0, sumWeight: 0, sumR: 0 };
  s.count++;
  s.sumW += sentiment * obsWeight;
  s.sumWeight += obsWeight;
  if (rating) {
    s.ratedCount++;
    s.sumR += rating;
  }
  map.set(key, s);
}

function finalizeStats<K extends string>(map: Map<string, Accumulator>, priorFor: (s: Accumulator) => number): Map<K, FeatureStat> {
  const out = new Map<K, FeatureStat>();
  for (const [k, s] of map) {
    out.set(k as K, {
      kind: s.kind,
      name: s.name,
      count: s.count,
      ratedCount: s.ratedCount,
      avgRating: s.ratedCount ? s.sumR / s.ratedCount : undefined,
      score: s.sumW / (s.sumWeight + priorFor(s)),
    });
  }
  return out;
}

export function buildProfile(user: UserData, metas: Map<string, FilmMeta>): Profile {
  const ratings = user.watched.flatMap((f) => (f.rating ? [f.rating] : []));
  const { mean, sd } = meanSd(ratings);
  // Yüksek puan veren kullanıcılarda 4★ filmler negatif çıkmasın diye yumuşatılmış referans
  const baseline = mean !== undefined ? 0.7 * mean + 0.3 * 3.3 : 3.4;
  const ratedRatio = ratings.length / Math.max(1, user.watched.length);
  const recency = recencyWeights(user.watched);

  const hist = new Array(10).fill(0);
  ratings.forEach((r) => hist[Math.min(9, Math.max(0, Math.round(r * 2) - 1))]++);

  const features = new Map<string, Accumulator>();
  const rawGenrePairs = new Map<string, Accumulator>();
  const rawMoods = new Map<string, Accumulator>();
  const rawWriters = new Map<string, Accumulator>();
  const rawKeywords = new Map<string, Accumulator>();

  let analyzed = 0;
  const runtimes: number[] = [];
  const years: number[] = [];
  const reachSamples: { val: number; weight: number }[] = [];
  const runtimeSamples: { val: number; weight: number }[] = [];
  const yearSamples: { val: number; weight: number }[] = [];
  const favorites: Profile["favorites"] = [];

  for (const f of user.watched) {
    const m = metas.get(f.key);
    if (!m) continue;
    analyzed++;
    if (m.runtime) runtimes.push(m.runtime);
    if (m.year) years.push(m.year);

    let w: number;
    if (f.rating) {
      w = clamp((f.rating - baseline) / Math.max(sd, 0.55), -2.2, 2.2)
        + (f.liked ? 0.45 : 0)
        + (f.rewatched ? 0.55 : 0);
      w = clamp(w, -2.4, 2.8);
    } else if (f.liked || f.rewatched) {
      w = Math.min(1.8, (f.liked ? 1.1 : 0) + (f.rewatched ? 0.8 : 0));
    } else {
      w = ratedRatio >= 0.5 ? 0.05 : 0.18;
    }

    const recencyMult = recency.get(f.key) ?? 1.0;
    const sharedMult = f.sharedLove ? 1.45 : f.shared && w > 0 ? 1.15 : 1.0;
    const obsMult = recencyMult * sharedMult;

    if ((f.rating && f.rating >= 4) || f.liked || (f.rewatched && (!f.rating || f.rating >= 3.5))) {
      favorites.push({ meta: m, rating: f.rating, liked: f.liked, rewatched: f.rewatched, sharedLove: f.sharedLove });
    }

    if (w > 0.2) {
      const sampleWeight = Math.max(0.15, w + 0.5) * obsMult;
      if (m.voteCount && m.voteCount > 0) reachSamples.push({ val: audienceReach(m.voteCount), weight: sampleWeight });
      if (m.runtime && m.runtime > 0) runtimeSamples.push({ val: m.runtime, weight: sampleWeight });
      if (m.year && m.year > 0) yearSamples.push({ val: m.year, weight: sampleWeight });
    }

    for (const { kind, name, posWeight } of featuresOf(m)) {
      accumulateStat(features, fkey(kind, name), kind, name, w, posWeight * obsMult, f.rating);
    }
    for (const pair of genrePairsOf(m.genres)) {
      accumulateStat(rawGenrePairs, pair, "genre", pair, w, obsMult, f.rating);
    }
    for (const mood of moodsFor(m)) {
      accumulateStat(rawMoods, mood, "genre", mood, w, obsMult, f.rating);
    }
    const dirSet = new Set(m.directors);
    for (const writer of (m.writers ?? []).filter((name) => !dirSet.has(name))) {
      accumulateStat(rawWriters, writer, "director", writer, w, obsMult, f.rating);
    }
    for (const kw of m.keywords ?? []) {
      accumulateStat(rawKeywords, kw, "genre", kw, w, obsMult, f.rating);
    }
  }

  const final = finalizeStats<string>(features, (s) => PRIOR_K[s.kind]);
  const genrePairs = finalizeStats<string>(rawGenrePairs, () => SECONDARY_PRIOR.genrePair);
  const moods = finalizeStats<Mood>(rawMoods, () => SECONDARY_PRIOR.mood);
  const writers = finalizeStats<string>(rawWriters, () => SECONDARY_PRIOR.writer);
  const keywords = finalizeStats<string>(rawKeywords, () => SECONDARY_PRIOR.keyword);

  const top = {} as Profile["top"];
  (Object.keys(KIND_WEIGHT) as FeatureKind[]).forEach((kind) => {
    top[kind] = [...final.values()]
      .filter((s) => s.kind === kind && s.count >= 2 && s.score > 0.05)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
  });
  const disliked = [...final.values()]
    .filter((s) => (s.kind === "genre" || s.kind === "director") && s.count >= 2 && s.score < -0.22)
    .sort((a, b) => a.score - b.score)
    .slice(0, 6);

  favorites.sort((x, y) => {
    const sx = (x.rating ?? 4.0) + (x.liked ? 0.35 : 0) + (x.rewatched ? 0.45 : 0) + (x.sharedLove ? 1.2 : 0);
    const sy = (y.rating ?? 4.0) + (y.liked ? 0.35 : 0) + (y.rewatched ? 0.45 : 0) + (y.sharedLove ? 1.2 : 0);
    return sy - sx;
  });

  return {
    label: user.label,
    watchedCount: user.watched.length,
    watchlistCount: user.watchlist.length,
    ratedCount: ratings.length,
    avgRating: mean,
    ratingHist: hist,
    analyzedCount: analyzed,
    avgRuntime: runtimes.length ? runtimes.reduce((a, b) => a + b, 0) / runtimes.length : undefined,
    avgYear: years.length ? years.reduce((a, b) => a + b, 0) / years.length : undefined,
    features: final,
    genrePairs,
    moods,
    writers,
    keywords,
    reachPref: weightedMeanSd(reachSamples),
    runtimePref: weightedMeanSd(runtimeSamples),
    yearPref: weightedMeanSd(yearSamples),
    top,
    disliked,
    favorites: favorites.slice(0, 18),
  };
}

// ---------------------------------------------------------------------------
// Uyum analizi
// ---------------------------------------------------------------------------

export interface Compatibility {
  score: number;
  hasEvidence: boolean;
  commonWatched: number;
  jaccard: number;
  bothRated: number;
  correlation?: number;
  meanAbsDiff?: number;
  ratingAgreement?: number;
  genreSimilarity?: number;
  agreements: { name: string; year?: number; a: number; b: number }[];
  disagreements: { name: string; year?: number; a: number; b: number }[];
  sharedLoves: FeatureStat[];
  clashes: { kind: FeatureKind; name: string; lover: string; hater: string }[];
  genreCompare: { genre: string; a: number; b: number }[];
}

function cosineSignal<K extends string>(
  mapA: Map<K, FeatureStat>,
  mapB: Map<K, FeatureStat>,
  filter?: (stat: FeatureStat) => boolean,
) {
  let product = 0;
  let squaredA = 0;
  let squaredB = 0;
  let sharedEvidence = 0;
  for (const [key, stat] of mapA) {
    if (filter && !filter(stat)) continue;
    squaredA += stat.score ** 2;
    const other = mapB.get(key);
    if (!other) continue;
    product += stat.score * other.score;
    sharedEvidence += Math.min(stat.count, other.count);
  }
  for (const stat of mapB.values()) {
    if (!filter || filter(stat)) squaredB += stat.score ** 2;
  }
  if (!squaredA || !squaredB) return null;
  const confidence = sharedEvidence / (sharedEvidence + 8);
  return confidence * product / Math.sqrt(squaredA * squaredB);
}

export function compare(
  a: UserData,
  b: UserData,
  pa: Profile,
  pb: Profile,
  metas: Map<string, FilmMeta> = new Map(),
): Compatibility {
  const bByKey = new Map(b.watched.map((f) => [f.key, f]));
  const bByTmdb = new Map<number, FilmRef>();
  for (const f of b.watched) {
    const id = metas.get(f.key)?.tmdbId;
    if (id !== undefined && !bByTmdb.has(id)) bByTmdb.set(id, f);
  }

  const matchedB = new Set<string>();
  const common: { left: FilmRef; right: FilmRef }[] = [];
  for (const f of a.watched) {
    let g = bByKey.get(f.key);
    if (!g) {
      const id = metas.get(f.key)?.tmdbId;
      if (id !== undefined) g = bByTmdb.get(id);
    }
    if (!g || matchedB.has(g.key)) continue;
    matchedB.add(g.key);
    common.push({ left: f, right: g });
  }

  const union = a.watched.length + b.watched.length - common.length;
  const pairs = common.flatMap(({ left, right }) =>
    left.rating && right.rating ? [{ name: left.name, year: left.year, a: left.rating, b: right.rating }] : [],
  );

  let correlation: number | undefined;
  const meanAbsDiff = pairs.length
    ? pairs.reduce((s, p) => s + Math.abs(p.a - p.b), 0) / pairs.length
    : undefined;
  if (pairs.length >= 3) {
    const ma = pairs.reduce((s, p) => s + p.a, 0) / pairs.length;
    const mb = pairs.reduce((s, p) => s + p.b, 0) / pairs.length;
    let num = 0,
      da = 0,
      db = 0;
    for (const p of pairs) {
      num += (p.a - ma) * (p.b - mb);
      da += (p.a - ma) ** 2;
      db += (p.b - mb) ** 2;
    }
    correlation = da && db ? num / Math.sqrt(da * db) : undefined;
  }

  const genres = new Set<string>();
  for (const p of [pa, pb]) for (const s of p.features.values()) if (s.kind === "genre") genres.add(s.name);
  let dot = 0,
    na = 0,
    nb = 0;
  for (const g of genres) {
    const x = pa.features.get(fkey("genre", g))?.score ?? 0;
    const y = pb.features.get(fkey("genre", g))?.score ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const genreSimilarity = na && nb ? dot / Math.sqrt(na * nb) : undefined;

  const sharedLoves: FeatureStat[] = [];
  const clashes: Compatibility["clashes"] = [];
  for (const [k, sa] of pa.features) {
    const sb = pb.features.get(k);
    if (!sb || sa.kind === "decade") continue;
    if (sa.score > 0.16 && sb.score > 0.16 && sa.count + sb.count >= 3) {
      sharedLoves.push({ ...sa, score: Math.min(sa.score, sb.score), count: sa.count + sb.count });
    } else if ((sa.kind === "genre" || sa.kind === "director") && sa.count >= 2 && sb.count >= 2) {
      if (sa.score > 0.25 && sb.score < -0.22) clashes.push({ kind: sa.kind, name: sa.name, lover: pa.label, hater: pb.label });
      if (sb.score > 0.25 && sa.score < -0.22) clashes.push({ kind: sa.kind, name: sa.name, lover: pb.label, hater: pa.label });
    }
  }
  sharedLoves.sort((x, y) => KIND_WEIGHT[y.kind] * y.score - KIND_WEIGHT[x.kind] * x.score);

  const share = (p: Profile, g: string) => ((p.features.get(fkey("genre", g))?.count ?? 0) / Math.max(1, p.analyzedCount)) * 100;
  const genreCompare = [...genres]
    .map((g) => ({ genre: g, a: share(pa, g), b: share(pb, g) }))
    .sort((x, y) => y.a + y.b - (x.a + x.b))
    .slice(0, 10);

  const ratingAgreement = pairs.length
    ? 1 - pairs.reduce((sum, pair) => {
      const aDeviation = pair.a - (pa.avgRating ?? 3);
      const bDeviation = pair.b - (pb.avgRating ?? 3);
      return sum + Math.min(1, Math.abs(aDeviation - bDeviation) / 3);
    }, 0) / pairs.length
    : undefined;
  const ratingConfidence = pairs.length / (pairs.length + 12);
  const agreementSignal = (ratingAgreement ?? 0.5) * 2 - 1;
  const ratingSignal = ratingConfidence * (correlation === undefined
    ? agreementSignal
    : 0.65 * correlation + 0.35 * agreementSignal);

  let tasteSignal = 0;
  let weightSum = 0;
  for (const kind of Object.keys(KIND_WEIGHT) as FeatureKind[]) {
    const sig = cosineSignal(pa.features, pb.features, (stat) => stat.kind === kind);
    if (sig === null) continue;
    const weight = KIND_WEIGHT[kind];
    tasteSignal += weight * sig;
    weightSum += weight;
  }
  for (const [mapA, mapB, weight] of [
    [pa.genrePairs, pb.genrePairs, 0.75],
    [pa.moods, pb.moods, 0.5],
  ] as const) {
    const sig = cosineSignal(mapA, mapB);
    if (sig === null) continue;
    tasteSignal += weight * sig;
    weightSum += weight;
  }
  const profileSignal = weightSum ? tasteSignal / weightSum : 0;
  const score = Math.round(50 + 50 * (0.45 * ratingSignal + 0.55 * profileSignal));

  const bothAvg = pa.avgRating !== undefined && pb.avgRating !== undefined;
  const scaleDiff = (p: { a: number; b: number }) =>
    bothAvg ? Math.abs((p.a - pa.avgRating!) - (p.b - pb.avgRating!)) : Math.abs(p.a - p.b);

  return {
    score,
    hasEvidence: ratingAgreement !== undefined || weightSum > 0,
    commonWatched: common.length,
    jaccard: common.length / Math.max(1, union),
    bothRated: pairs.length,
    correlation,
    meanAbsDiff,
    ratingAgreement,
    genreSimilarity,
    agreements: pairs
      .filter((p) => (p.a >= 4 && p.b >= 4)
        || (p.a >= 3.5 && p.b >= 3.5 && p.a >= (pa.avgRating ?? 3.5) + 0.45 && p.b >= (pb.avgRating ?? 3.5) + 0.45))
      .sort((x, y) => y.a + y.b - (x.a + x.b))
      .slice(0, 8),
    disagreements: pairs
      .filter((p) => Math.abs(p.a - p.b) >= 1.5 && (!bothAvg || scaleDiff(p) >= 1.0))
      .sort((x, y) => scaleDiff(y) - scaleDiff(x))
      .slice(0, 8),
    sharedLoves: sharedLoves.slice(0, 12),
    clashes: clashes.slice(0, 8),
    genreCompare,
  };
}

// ---------------------------------------------------------------------------
// Keşif tohumları (TMDB Recommendations + Discover için)
// ---------------------------------------------------------------------------

export function buildDiscoveryPayload(
  a: UserData,
  b: UserData,
  pa: Profile,
  pb: Profile,
  compat: Compatibility,
  metas: Map<string, FilmMeta>,
): {
  seeds: DiscoverSeed[];
  directors: DiscoverDirector[];
  languages: string[];
  genreIds: number[];
  genrePairs: [number, number][];
  excludeGenreIds: number[];
  excludeKeys: string[];
  excludeTmdbIds: number[];
} {
  const bFavMap = new Map(pb.favorites.map((f) => [f.meta.key, f]));
  const seeds: DiscoverSeed[] = [];
  const usedTmdb = new Set<number>();
  const dirCounts = new Map<string, number>();

  const canTakeDirector = (meta: FilmMeta) => meta.directors.every((d) => (dirCounts.get(d) ?? 0) < 2);
  const addSeed = (meta: FilmMeta, owner: DiscoverSeed["owner"], priority?: DiscoverSeed["priority"]) => {
    if (!meta.tmdbId || usedTmdb.has(meta.tmdbId)) return false;
    usedTmdb.add(meta.tmdbId);
    for (const d of meta.directors) dirCounts.set(d, (dirCounts.get(d) ?? 0) + 1);
    seeds.push({ tmdbId: meta.tmdbId, name: meta.name, owner, ...(priority ? { priority } : {}) });
    return true;
  };

  // 0. Birlikte izlenip yüksek puan verilen ortak favoriler (en fazla 3 tohum)
  let sharedLoveSeedCount = 0;
  for (const fa of pa.favorites) {
    const fb = bFavMap.get(fa.meta.key);
    if (fb && (fa.sharedLove || fb.sharedLove) && canTakeDirector(fa.meta)) {
      if (addSeed(fa.meta, "both", "shared_love")) sharedLoveSeedCount++;
    }
    if (sharedLoveSeedCount >= 3) break;
  }

  // 1. İkisinin de ortak sevdiği filmler (yönetmen başına en fazla 2 tohum)
  for (const fa of pa.favorites) {
    if (seeds.length >= 5) break;
    const fb = bFavMap.get(fa.meta.key);
    if (fb && canTakeDirector(fa.meta)) addSeed(fa.meta, "both");
  }

  const dislikedGenresA = new Set(pa.disliked.filter((s) => s.kind === "genre").map((s) => s.name));
  const dislikedGenresB = new Set(pb.disliked.filter((s) => s.kind === "genre").map((s) => s.name));
  const pickNextSeed = (
    favorites: Profile["favorites"],
    cursor: { idx: number },
    owner: "A" | "B",
    avoidGenres: Set<string>,
  ) => {
    // Önce karşı tarafın sevmediği türlere çarpmayan ve yönetmen sınırını aşmayan favoriyi ara
    for (let i = cursor.idx; i < favorites.length; i++) {
      const m = favorites[i].meta;
      if (!m.tmdbId || usedTmdb.has(m.tmdbId) || !canTakeDirector(m)) continue;
      if (m.genres.some((g) => avoidGenres.has(g))) continue;
      addSeed(m, owner);
      return true;
    }
    // Yeterli aday yoksa sadece yönetmen sınırına uyarak seç
    while (cursor.idx < favorites.length) {
      const m = favorites[cursor.idx++].meta;
      if (canTakeDirector(m) && addSeed(m, owner)) return true;
    }
    return false;
  };

  // 2. A ve B'den dönüşümlü çeşitli favoriler
  const seedCap = Math.min(14, 12 + sharedLoveSeedCount);
  const curA = { idx: 0 };
  const curB = { idx: 0 };
  let madeProgress = true;
  while (seeds.length < seedCap && madeProgress) {
    madeProgress = false;
    if (pickNextSeed(pa.favorites, curA, "A", dislikedGenresB)) madeProgress = true;
    if (seeds.length >= seedCap) break;
    if (pickNextSeed(pb.favorites, curB, "B", dislikedGenresA)) madeProgress = true;
  }

  // Ortak sevilen tür isimlerini TMDB genreId'lerine eşle
  const genreNameToId = new Map<string, number>();
  for (const m of metas.values()) {
    if (m.genres.length && m.genreIds?.length && m.genres.length === m.genreIds.length) {
      m.genres.forEach((g, idx) => {
        if (!genreNameToId.has(g)) genreNameToId.set(g, m.genreIds![idx]);
      });
    }
  }
  const genreIds = compat.sharedLoves
    .filter((s) => s.kind === "genre")
    .map((s) => genreNameToId.get(s.name))
    .filter((id): id is number => Boolean(id))
    .slice(0, 4);
  const likedGenreIdSet = new Set(genreIds);

  const excludeGenreNames = new Set<string>();
  for (const [p, other] of [[pa, pb], [pb, pa]] as const) {
    for (const s of p.features.values()) {
      if (s.kind !== "genre" || s.count < 2 || s.score >= -0.25) continue;
      const otherScore = other.features.get(fkey("genre", s.name))?.score ?? 0;
      if (otherScore < 0.35) excludeGenreNames.add(s.name);
    }
  }
  const excludeGenreIds = [...excludeGenreNames]
    .map((name) => genreNameToId.get(name))
    .filter((id): id is number => typeof id === "number" && id > 0 && !likedGenreIdSet.has(id))
    .slice(0, 4);

  const genrePairs: [number, number][] = [];
  const pairSeen = new Set<string>();
  const sharedPairs = [...pa.genrePairs.entries()]
    .flatMap(([pair, sa]) => {
      const sb = pb.genrePairs.get(pair);
      return sb && sa.score > 0.15 && sb.score > 0.15 ? [{ pair, strength: Math.min(sa.score, sb.score) }] : [];
    })
    .sort((x, y) => y.strength - x.strength);
  for (const { pair } of sharedPairs) {
    const parts = pair.split(" + ");
    if (parts.length !== 2) continue;
    const id1 = genreNameToId.get(parts[0]);
    const id2 = genreNameToId.get(parts[1]);
    if (!id1 || !id2 || id1 === id2) continue;
    const key = [id1, id2].sort((x, y) => x - y).join(":");
    if (pairSeen.has(key)) continue;
    pairSeen.add(key);
    genrePairs.push([id1, id2]);
    if (genrePairs.length >= 2) break;
  }
  if (genrePairs.length < 2 && genreIds.length >= 2) {
    const key = [genreIds[0], genreIds[1]].sort((x, y) => x - y).join(":");
    if (!pairSeen.has(key)) genrePairs.push([genreIds[0], genreIds[1]]);
  }

  // Sevilen yönetmenler (birlikte bayılınan filmlerin yönetmenleri + ortak sevilenler öncelikli)
  const directors: DiscoverDirector[] = [];
  const usedDirectors = new Set<string>();
  for (const fa of pa.favorites) {
    if (directors.length >= 6) break;
    const fb = bFavMap.get(fa.meta.key);
    if (!fb || (!fa.sharedLove && !fb.sharedLove)) continue;
    for (const d of fa.meta.directors) {
      if (directors.length >= 6 || usedDirectors.has(d)) continue;
      const scoreA = pa.features.get(fkey("director", d))?.score ?? 0;
      const scoreB = pb.features.get(fkey("director", d))?.score ?? 0;
      if (scoreA >= -0.20 && scoreB >= -0.20) {
        usedDirectors.add(d);
        directors.push({ name: d, owner: "both" });
      }
    }
  }
  const sharedDirs = [...pa.features.values()]
    .filter((sa) => sa.kind === "director" && sa.score > 0.18)
    .flatMap((sa) => {
      const sb = pb.features.get(fkey("director", sa.name));
      return sb && sb.score > 0.18 && sa.count + sb.count >= 2
        ? [{ name: sa.name, strength: Math.min(sa.score, sb.score) }]
        : [];
    })
    .sort((x, y) => y.strength - x.strength);
  for (const d of sharedDirs.slice(0, 3)) {
    if (directors.length >= 6 || usedDirectors.has(d.name)) continue;
    usedDirectors.add(d.name);
    directors.push({ name: d.name, owner: "both" });
  }
  let da = 0;
  let db = 0;
  while (directors.length < 6 && (da < pa.top.director.length || db < pb.top.director.length)) {
    while (da < pa.top.director.length) {
      const d = pa.top.director[da++];
      const otherScore = pb.features.get(fkey("director", d.name))?.score ?? 0;
      if (!usedDirectors.has(d.name) && otherScore >= -0.20) {
        usedDirectors.add(d.name);
        directors.push({ name: d.name, owner: "A" });
        break;
      }
    }
    if (directors.length >= 6) break;
    while (db < pb.top.director.length) {
      const d = pb.top.director[db++];
      const otherScore = pa.features.get(fkey("director", d.name))?.score ?? 0;
      if (!usedDirectors.has(d.name) && otherScore >= -0.20) {
        usedDirectors.add(d.name);
        directors.push({ name: d.name, owner: "B" });
        break;
      }
    }
  }

  // Sevilen İngilizce dışı diller (kült dünya sineması taraması için)
  const languageLabelToCode = new Map<string, string>();
  for (const m of metas.values()) {
    const code = m.originalLanguage?.trim().toLowerCase();
    if (!code || !/^[a-z]{2}$/.test(code) || code === "en") continue;
    const label = languageNames.of(code) ?? code;
    if (!languageLabelToCode.has(label)) languageLabelToCode.set(label, code);
  }
  const langCandidates: { code: string; strength: number }[] = [];
  for (const [label, code] of languageLabelToCode) {
    const sa = pa.features.get(fkey("language", label));
    const sb = pb.features.get(fkey("language", label));
    if (sa && sb && sa.score > 0.12 && sb.score > 0.12 && sa.count + sb.count >= 3) {
      langCandidates.push({ code, strength: Math.min(sa.score, sb.score) + 0.5 });
    } else if (sa && sa.count >= 3 && sa.score > 0.25 && (sb?.score ?? 0) >= -0.15) {
      langCandidates.push({ code, strength: sa.score });
    } else if (sb && sb.count >= 3 && sb.score > 0.25 && (sa?.score ?? 0) >= -0.15) {
      langCandidates.push({ code, strength: sb.score });
    }
  }
  const languages = langCandidates
    .sort((x, y) => y.strength - x.strength)
    .map((x) => x.code)
    .slice(0, 2);

  const excludeKeys = [...new Set([...a.watched, ...b.watched].map((f) => f.key))];
  const excludeTmdbIds = [...new Set([...a.watched, ...b.watched].map((f) => metas.get(f.key)?.tmdbId).filter((x): x is number => Boolean(x)))];

  return { seeds, directors, languages, genreIds, genrePairs, excludeGenreIds, excludeKeys, excludeTmdbIds };
}

// ---------------------------------------------------------------------------
// Öneri skoru (Saf zevk uyumu + şeffaf gerekçeler)
// ---------------------------------------------------------------------------

export interface Recommendation {
  meta: FilmMeta;
  detailsUnavailable: boolean;
  source: "watchlist" | "discover";
  inA: boolean;
  inB: boolean;
  bridge?: boolean;
  matchA: number;
  matchB: number;
  score: number;
  reasons: string[];
  warnings: string[];
}

export function basicFilmMeta(ref: FilmRef): FilmMeta {
  const search = "https://letterboxd.com/search/films/" + encodeURIComponent(ref.name) + "/";
  return {
    key: ref.key,
    slug: ref.slug ?? "",
    name: ref.name,
    year: ref.year,
    url: ref.slug ? "https://letterboxd.com/film/" + encodeURIComponent(ref.slug) + "/"
      : ref.uri && /^https:\/\/(?:boxd\.it|letterboxd\.com)\//i.test(ref.uri) ? ref.uri : search,
    directors: [],
    actors: [],
    genres: [],
    countries: [],
  };
}

/** Gemini'ye gönderilecek kısa profil özeti. */
export function profileSummary(p: Profile): string {
  const list = (k: FeatureKind) => p.top[k].slice(0, 5).map((s) => s.name).join(", ") || "-";
  const topPairs = [...p.genrePairs.values()]
    .filter((s) => s.count >= 2 && s.score > 0.15)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((s) => s.name);
  const moodLabels = new Map(MOODS.map((m) => [m.id, m.label]));
  const topMoods = [...p.moods.entries()]
    .filter(([, s]) => s.count >= 2 && s.score > 0.1)
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, 3)
    .map(([id]) => moodLabels.get(id) ?? id);

  return [
    `${p.label}: ${p.watchedCount} film izlemiş, ortalama puan ${p.avgRating?.toFixed(2) ?? "?"}.`,
    `Sevdiği türler: ${list("genre")}. Sevdiği yönetmenler: ${list("director")}. Sevdiği oyuncular: ${list("actor")}. Dönemler: ${list("decade")}. Diller: ${list("language")}. Süreler: ${list("runtime")}.`,
    topPairs.length ? `Öne çıkan tür bileşimleri: ${topPairs.join(", ")}.` : "",
    topMoods.length ? `Ruh hâli eğilimleri: ${topMoods.join(", ")}.` : "",
    `Pek sevmedikleri: ${p.disliked.map((s) => s.name).join(", ") || "-"}.`,
    `Favorilerinden bazıları: ${p.favorites.slice(0, 6).map((f) => `${f.meta.name} (${f.meta.year ?? ""})`).join(", ")}.`,
  ].filter(Boolean).join(" ");
}
