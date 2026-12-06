import type { Candidate, Recommendation } from "../analysis";
import { hasNonLatinCredit } from "../tmdb";
import type { FilmMeta, FilmRef, UserData } from "../types";

interface DataQualityReport {
  total: number;
  withTmdbId: number;
  withImdbId: number;
  withGenres: number;
  withKeywords: number;
  keywordsAtLegacyCap8: number;
  withWriters: number;
  withDescription: number;
  withMultiSourceRatings: number;
  nonLatinDirectors: number;
}

export function auditFilmMetas(metas: Iterable<FilmMeta>): DataQualityReport {
  const report: DataQualityReport = {
    total: 0,
    withTmdbId: 0,
    withImdbId: 0,
    withGenres: 0,
    withKeywords: 0,
    keywordsAtLegacyCap8: 0,
    withWriters: 0,
    withDescription: 0,
    withMultiSourceRatings: 0,
    nonLatinDirectors: 0,
  };
  for (const m of metas) {
    report.total++;
    if (m.tmdbId) report.withTmdbId++;
    if (m.imdbId) report.withImdbId++;
    if (m.genres.length > 0) report.withGenres++;
    if (m.keywords && m.keywords.length > 0) {
      report.withKeywords++;
      if (m.keywords.length === 8) report.keywordsAtLegacyCap8++;
    }
    if (m.writers && m.writers.length > 0) report.withWriters++;
    if (m.description && m.description.trim().length > 0) report.withDescription++;
    if (m.ratings && Object.keys(m.ratings).length >= 2) report.withMultiSourceRatings++;
    if (hasNonLatinCredit(m.directors)) report.nonLatinDirectors++;
  }
  return report;
}

interface HoldoutSplit {
  train: UserData;
  holdout: FilmRef[];
}

/**
 * Zaman bazli ayirma: tarihli izlemelerde en yeni %holdoutRatio puanli filmi gizler.
 * Tarih yoksa deterministik sirayla sondan ayirir.
 */
export function splitHoldoutByDate(user: UserData, holdoutRatio = 0.2): HoldoutSplit {
  const rated = user.watched.filter((f) => f.rating !== undefined);
  const unrated = user.watched.filter((f) => f.rating === undefined);
  const holdoutCount = Math.max(2, Math.round(rated.length * holdoutRatio));
  if (rated.length <= holdoutCount) {
    return { train: { ...user, watched: [...user.watched] }, holdout: [] };
  }

  const sorted = [...rated].sort((a, b) => {
    const da = a.watchedDate ?? "";
    const db = b.watchedDate ?? "";
    if (da !== db) return da.localeCompare(db);
    return a.key.localeCompare(b.key);
  });

  const trainRated = sorted.slice(0, sorted.length - holdoutCount);
  const holdout = sorted.slice(sorted.length - holdoutCount);

  return {
    train: {
      ...user,
      watched: [...trainRated, ...unrated],
    },
    holdout,
  };
}

export function ndcgAtK(rankedRelevances: number[], k = 10): number {
  const top = rankedRelevances.slice(0, k);
  const dcg = top.reduce((sum, rel, idx) => sum + (Math.pow(2, rel) - 1) / Math.log2(idx + 2), 0);
  const ideal = [...rankedRelevances].sort((a, b) => b - a).slice(0, k);
  const idcg = ideal.reduce((sum, rel, idx) => sum + (Math.pow(2, rel) - 1) / Math.log2(idx + 2), 0);
  return idcg > 0 ? dcg / idcg : 0;
}

export function pairwiseAccuracy(
  items: { key: string; rating: number; predicted: number }[],
  highThreshold = 4.0,
  lowThreshold = 2.5,
): { accuracy: number; correct: number; total: number } {
  const positives = items.filter((x) => x.rating >= highThreshold);
  const negatives = items.filter((x) => x.rating <= lowThreshold);
  let correct = 0;
  let total = 0;
  for (const pos of positives) {
    for (const neg of negatives) {
      total++;
      if (pos.predicted > neg.predicted) correct++;
      else if (pos.predicted === neg.predicted) correct += 0.5;
    }
  }
  return {
    accuracy: total > 0 ? correct / total : 1,
    correct,
    total,
  };
}

function pearsonCorrelation(xs: number[], ys: number[]): number | undefined {
  if (xs.length < 3 || xs.length !== ys.length) return undefined;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : undefined;
}

interface EngineAdapter {
  name: string;
  scoreCandidates: (
    a: UserData,
    b: UserData,
    candidates: Candidate[],
    metas: Map<string, FilmMeta>,
  ) => Recommendation[];
}

interface GoldenPairCase {
  preferred: string;
  rejected: string;
  reason: string;
}

interface GoldenScenario {
  id: string;
  label: string;
  historyA: { key: string; rating: number; liked?: boolean; rewatched?: boolean; watchedDate?: string }[];
  historyB: { key: string; rating: number; liked?: boolean; rewatched?: boolean; watchedDate?: string }[];
  pairs: GoldenPairCase[];
}

interface GoldenPairResult {
  scenarioId: string;
  preferred: string;
  rejected: string;
  preferredScore: number;
  rejectedScore: number;
  margin: number;
  passed: boolean;
  reason: string;
}

export function evaluateGoldenScenarios(
  engine: EngineAdapter,
  scenarios: GoldenScenario[],
  metas: Map<string, FilmMeta>,
): { passed: number; total: number; passRate: number; meanMargin: number; details: GoldenPairResult[] } {
  const details: GoldenPairResult[] = [];
  for (const scenario of scenarios) {
    const toRefs = (items: GoldenScenario["historyA"]): FilmRef[] =>
      items
        .filter((item) => metas.has(item.key))
        .map((item) => {
          const m = metas.get(item.key)!;
          return {
            key: item.key,
            name: m.name,
            year: m.year,
            rating: item.rating,
            liked: item.liked,
            rewatched: item.rewatched,
            watchedDate: item.watchedDate,
          };
        });

    const userA: UserData = { label: "A", source: "export", watched: toRefs(scenario.historyA), watchlist: [] };
    const userB: UserData = { label: "B", source: "export", watched: toRefs(scenario.historyB), watchlist: [] };

    const candidateKeys = new Set<string>();
    for (const pair of scenario.pairs) {
      if (metas.has(pair.preferred) && metas.has(pair.rejected)) {
        candidateKeys.add(pair.preferred);
        candidateKeys.add(pair.rejected);
      }
    }
    const candidates: Candidate[] = [...candidateKeys].map((key) => {
      const m = metas.get(key)!;
      return {
        ref: { key: m.key, name: m.name, year: m.year, slug: m.slug },
        inA: false,
        inB: false,
        source: "discover",
      };
    });

    const recs = engine.scoreCandidates(userA, userB, candidates, metas);
    const byKey = new Map(recs.map((r) => [r.meta.key, r]));

    for (const pair of scenario.pairs) {
      const pref = byKey.get(pair.preferred);
      const rej = byKey.get(pair.rejected);
      if (!pref || !rej) continue;
      const margin = pref.score - rej.score;
      details.push({
        scenarioId: scenario.id,
        preferred: pref.meta.name,
        rejected: rej.meta.name,
        preferredScore: pref.score,
        rejectedScore: rej.score,
        margin,
        passed: margin > 0,
        reason: pair.reason,
      });
    }
  }

  const passed = details.filter((d) => d.passed).length;
  const total = details.length;
  const meanMargin = total > 0 ? details.reduce((s, d) => s + d.margin, 0) / total : 0;
  return {
    passed,
    total,
    passRate: total > 0 ? passed / total : 1,
    meanMargin,
    details,
  };
}

interface HoldoutBenchmarkMetrics {
  singlePairwiseAccuracy: number;
  singleNdcg10: number;
  couplePairwiseAccuracy: number;
  coupleMinCorr?: number;
  coupleNdcg10: number;
  evaluatedUsers: number;
  evaluatedCoupleFilms: number;
}

export function evaluateCoupleHoldout(
  engine: EngineAdapter,
  couples: { a: UserData; b: UserData }[],
  metas: Map<string, FilmMeta>,
  holdoutRatio = 0.25,
): HoldoutBenchmarkMetrics {
  let singleCorrect = 0;
  let singleTotal = 0;
  const singleNdcgs: number[] = [];

  let coupleCorrect = 0;
  let coupleTotal = 0;
  const coupleNdcgs: number[] = [];
  const allMinTrue: number[] = [];
  const allMinPred: number[] = [];

  for (const { a, b } of couples) {
    const splitA = splitHoldoutByDate(a, holdoutRatio);
    const splitB = splitHoldoutByDate(b, holdoutRatio);

    const holdoutMapA = new Map(splitA.holdout.map((f) => [f.key, f]));
    const holdoutMapB = new Map(splitB.holdout.map((f) => [f.key, f]));
    const allHoldoutKeys = new Set([...holdoutMapA.keys(), ...holdoutMapB.keys()]);

    // Train setlerden holdout filmlerini cikar (sizinti olmasin)
    const trainA: UserData = {
      ...splitA.train,
      watched: splitA.train.watched.filter((f) => !allHoldoutKeys.has(f.key)),
    };
    const trainB: UserData = {
      ...splitB.train,
      watched: splitB.train.watched.filter((f) => !allHoldoutKeys.has(f.key)),
    };

    const candidates: Candidate[] = [...allHoldoutKeys]
      .filter((k) => metas.has(k))
      .map((k) => {
        const m = metas.get(k)!;
        return {
          ref: { key: m.key, name: m.name, year: m.year, slug: m.slug },
          inA: false,
          inB: false,
          source: "discover",
        };
      });

    if (candidates.length < 2) continue;
    const recs = engine.scoreCandidates(trainA, trainB, candidates, metas);
    const recMap = new Map(recs.map((r) => [r.meta.key, r]));

    // Tek kisi metrikleri (A ve B icin matchA / matchB)
    for (const [holdoutMap, side] of [
      [holdoutMapA, "A"],
      [holdoutMapB, "B"],
    ] as const) {
      const items = [...holdoutMap.values()]
        .filter((f) => f.rating !== undefined && recMap.has(f.key))
        .map((f) => ({
          key: f.key,
          rating: f.rating!,
          predicted: side === "A" ? recMap.get(f.key)!.matchA : recMap.get(f.key)!.matchB,
        }));
      if (items.length < 2) continue;
      const pw = pairwiseAccuracy(items);
      singleCorrect += pw.correct;
      singleTotal += pw.total;
      const sortedRel = [...items]
        .sort((x, y) => y.predicted - x.predicted)
        .map((x) => Math.max(0, x.rating - 2.0));
      singleNdcgs.push(ndcgAtK(sortedRel, 10));
    }

    // Cift metrikleri (her iki kiside de holdout puanli filmler)
    const sharedHoldout = [...allHoldoutKeys]
      .filter((k) => holdoutMapA.get(k)?.rating !== undefined && holdoutMapB.get(k)?.rating !== undefined && recMap.has(k))
      .map((k) => ({
        key: k,
        rating: Math.min(holdoutMapA.get(k)!.rating!, holdoutMapB.get(k)!.rating!),
        predicted: recMap.get(k)!.score,
      }));
    if (sharedHoldout.length >= 2) {
      const pw = pairwiseAccuracy(sharedHoldout, 4.0, 2.5);
      coupleCorrect += pw.correct;
      coupleTotal += pw.total;
      const sortedRel = [...sharedHoldout]
        .sort((x, y) => y.predicted - x.predicted)
        .map((x) => Math.max(0, x.rating - 2.0));
      coupleNdcgs.push(ndcgAtK(sortedRel, 10));
      for (const item of sharedHoldout) {
        allMinTrue.push(item.rating);
        allMinPred.push(item.predicted);
      }
    }
  }

  return {
    singlePairwiseAccuracy: singleTotal > 0 ? singleCorrect / singleTotal : 0,
    singleNdcg10: singleNdcgs.length ? singleNdcgs.reduce((a, b) => a + b, 0) / singleNdcgs.length : 0,
    couplePairwiseAccuracy: coupleTotal > 0 ? coupleCorrect / coupleTotal : 0,
    coupleMinCorr: pearsonCorrelation(allMinTrue, allMinPred),
    coupleNdcg10: coupleNdcgs.length ? coupleNdcgs.reduce((a, b) => a + b, 0) / coupleNdcgs.length : 0,
    evaluatedUsers: singleNdcgs.length,
    evaluatedCoupleFilms: allMinTrue.length,
  };
}
