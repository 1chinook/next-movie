import type { FilmMeta, UserData } from "../types";
import { clamp, meanSd, recencyWeights } from "../utils";
import { ENGINE_CONFIG, FEEDBACK_TAG_MAP, VIBE_AXES, type FeedbackTagId } from "./config";
import { genrePairsOf, idfWeight, type CorpusStats, type FilmRepresentation } from "./features";

export interface FeedbackEntry {
  key: string;
  tmdbId?: number;
  name: string;
  year?: number;
  kind: "dismissed" | "disliked" | "liked";
  tags?: FeedbackTagId[];
  createdAt: string;
}

export interface EntityStat {
  kind: "director" | "writer" | "actor" | "genre" | "genrePair" | "country" | "language";
  name: string;
  score: number;
  count: number;
  ratedCount: number;
  avgRating?: number;
}

interface RatedExample {
  rep: FilmRepresentation;
  sentiment: number;
  weight: number;
  rating?: number;
  sharedLove?: boolean;
}

export interface PersonModel {
  label: string;
  /** [intercept, ...8 vibe weights, yearNormWeight, runtimeNormWeight, reachNormWeight] */
  ridgeWeights: number[];
  /** Kullanicinin izledigi filmlerdeki ortalama ozellik vektoru (merkezleme icin) */
  featureMeans: number[];
  /** Ozellik standart sapmalari */
  featureSds: number[];
  /** k-NN icin pozitif ve negatif ornekler */
  examples: RatedExample[];
  /** Empirical Bayes yuksek kardinaliteli ozellik skorlari */
  entities: Map<string, EntityStat>;
  /** TF-IDF agirlikli anahtar kelime skorlari */
  keywordScores: Map<string, { score: number; count: number; idf: number }>;
}

/**
 * Kucuk boyutlu (D <= 16) lineer sistem A x = b icin kismi pivotlu Gauss elemesi.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(M[row][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivot = row;
      }
    }
    if (maxAbs < 1e-10) continue;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) M[row][j] -= factor * M[col][j];
    }
  }

  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

/**
 * Agirlikli Ridge Regresyon: argmin sum_i w_i (y_i - (b0 + x_i . beta))^2 + lambda ||beta||^2
 * Ozellikler standartlastirildiktan sonra cozulur; intercept duzenlilestirilmez.
 */
function fitWeightedRidge(
  samples: { x: number[]; y: number; weight: number }[],
  lambda: number,
): { weights: number[]; means: number[]; sds: number[] } {
  const dim = samples[0]?.x.length ?? (VIBE_AXES.length + ENGINE_CONFIG.continuousCount);
  const means = new Array<number>(dim).fill(0.5);
  const sds = new Array<number>(dim).fill(1);
  if (samples.length < 3) {
    return { weights: new Array<number>(dim + 1).fill(0), means, sds };
  }

  let totalW = 0;
  const sumX = new Array<number>(dim).fill(0);
  for (const s of samples) {
    totalW += s.weight;
    for (let j = 0; j < dim; j++) sumX[j] += s.weight * s.x[j];
  }
  for (let j = 0; j < dim; j++) means[j] = sumX[j] / Math.max(1e-6, totalW);

  const varX = new Array<number>(dim).fill(0);
  for (const s of samples) {
    for (let j = 0; j < dim; j++) {
      const d = s.x[j] - means[j];
      varX[j] += s.weight * d * d;
    }
  }
  for (let j = 0; j < dim; j++) {
    sds[j] = Math.max(0.12, Math.sqrt(varX[j] / Math.max(1e-6, totalW)));
  }

  const p = dim + 1; // index 0 = intercept
  const XtX = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const Xty = new Array<number>(p).fill(0);

  for (const s of samples) {
    const z = [1, ...s.x.map((val, j) => (val - means[j]) / sds[j])];
    for (let r = 0; r < p; r++) {
      const wr = s.weight * z[r];
      Xty[r] += wr * s.y;
      for (let c = r; c < p; c++) {
        XtX[r][c] += wr * z[c];
      }
    }
  }
  for (let r = 0; r < p; r++) {
    for (let c = 0; c < r; c++) XtX[r][c] = XtX[c][r];
  }

  XtX[0][0] += 0.05;
  const effectiveLambda = lambda + 0.18 * totalW;
  for (let j = 1; j < p; j++) XtX[j][j] += effectiveLambda;

  const weights = solveLinearSystem(XtX, Xty);
  return { weights, means, sds };
}

interface EntityAcc {
  kind: EntityStat["kind"];
  name: string;
  sumW: number;
  sumWeight: number;
  count: number;
  ratedCount: number;
  sumR: number;
}

const eKey = (kind: EntityStat["kind"], name: string) => `${kind}:${name}`;
const ACTOR_POS_WEIGHTS = [1.0, 0.85, 0.7, 0.55, 0.4] as const;

export function trainPersonModel(
  user: UserData,
  representations: Map<string, FilmRepresentation>,
  corpus: CorpusStats,
  feedback: FeedbackEntry[] = [],
): PersonModel {
  const ratings = user.watched.flatMap((f) => (f.rating !== undefined ? [f.rating] : []));
  const { mean, sd } = meanSd(ratings);
  const baseline = mean !== undefined ? 0.7 * mean + 0.3 * 3.3 : 3.4;
  const ratedRatio = ratings.length / Math.max(1, user.watched.length);
  const recency = recencyWeights(user.watched);

  const ridgeSamples: { x: number[]; y: number; weight: number }[] = [];
  const examples: RatedExample[] = [];
  const entityAccs = new Map<string, EntityAcc>();
  const kwAccs = new Map<string, { sumW: number; sumWeight: number; count: number }>();

  const accEntity = (
    kind: EntityStat["kind"],
    name: string,
    sentiment: number,
    obsWeight: number,
    rating?: number,
  ) => {
    const k = eKey(kind, name);
    const cur = entityAccs.get(k) ?? { kind, name, sumW: 0, sumWeight: 0, count: 0, ratedCount: 0, sumR: 0 };
    cur.count++;
    cur.sumW += sentiment * obsWeight;
    cur.sumWeight += obsWeight;
    if (rating !== undefined) {
      cur.ratedCount++;
      cur.sumR += rating;
    }
    entityAccs.set(k, cur);
  };

  for (const f of user.watched) {
    const rep = representations.get(f.key);
    if (!rep) continue;

    let sentiment: number;
    let isInformative = false;
    if (f.rating !== undefined) {
      sentiment = clamp((f.rating - baseline) / Math.max(sd, 0.55), -2.2, 2.2)
        + (f.liked ? 0.40 : 0)
        + (f.rewatched ? 0.50 : 0);
      sentiment = clamp(sentiment, -2.4, 2.6);
      isInformative = true;
    } else if (f.liked || f.rewatched) {
      sentiment = Math.min(1.8, (f.liked ? 1.1 : 0) + (f.rewatched ? 0.8 : 0));
      isInformative = true;
    } else {
      sentiment = ratedRatio >= 0.5 ? 0.04 : 0.16;
    }

    const recMult = recency.get(f.key) ?? 1.0;
    const sharedMult = f.sharedLove ? 1.45 : f.shared && sentiment > 0 ? 1.15 : 1.0;
    const obsWeight = recMult * sharedMult;

    if (isInformative) {
      ridgeSamples.push({ x: rep.denseFeatures, y: sentiment, weight: obsWeight });
      examples.push({ rep, sentiment, weight: obsWeight, rating: f.rating, sharedLove: f.sharedLove });
    }

    const m: FilmMeta = rep.meta;
    for (const dir of m.directors) accEntity("director", dir, sentiment, obsWeight, f.rating);
    const dirSet = new Set(m.directors);
    for (const w of (m.writers ?? []).filter((name) => !dirSet.has(name))) {
      accEntity("writer", w, sentiment, obsWeight, f.rating);
    }
    m.actors.slice(0, 5).forEach((actor, idx) => {
      accEntity("actor", actor, sentiment, obsWeight * (ACTOR_POS_WEIGHTS[idx] ?? 0.4), f.rating);
    });
    for (const g of m.genres) accEntity("genre", g, sentiment, obsWeight, f.rating);
    for (const pair of genrePairsOf(m.genres)) accEntity("genrePair", pair, sentiment, obsWeight, f.rating);
    m.countries.slice(0, 2).forEach((c, idx) => {
      accEntity("country", c, sentiment, obsWeight * (idx === 0 ? 1 : 0.7), f.rating);
    });
    if (m.originalLanguage) accEntity("language", m.originalLanguage.toLowerCase(), sentiment, obsWeight, f.rating);

    for (const kw of m.keywords ?? []) {
      const k = kw.trim().toLowerCase();
      if (!k) continue;
      const cur = kwAccs.get(k) ?? { sumW: 0, sumWeight: 0, count: 0 };
      cur.count++;
      cur.sumW += sentiment * obsWeight;
      cur.sumWeight += obsWeight;
      kwAccs.set(k, cur);
    }
  }

  // Kullanici geri bildirimlerini (ilgimizi cekmedi / begenmedik + neden etiketleri) modele dogrudan ekle
  const tagCounts = new Map<FeedbackTagId, number>();
  for (const fb of feedback) {
    const rep = representations.get(fb.key);
    const fbSentiment = fb.kind === "liked" ? 1.6 : ENGINE_CONFIG.feedback.dismissedPenalty;
    if (rep) {
      ridgeSamples.push({ x: rep.denseFeatures, y: fbSentiment, weight: 1.25 });
      examples.push({ rep, sentiment: fbSentiment, weight: 1.25 });
    }
    for (const tag of fb.tags ?? []) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }

  const { weights, means, sds } = fitWeightedRidge(ridgeSamples, ENGINE_CONFIG.ridgeLambda);

  // Acik "Neden?" geri bildirim etiketlerini ogrenilmis ridge vibe agirliklarina ekle
  for (const [tagId, count] of tagCounts) {
    const spec = FEEDBACK_TAG_MAP.get(tagId);
    if (!spec) continue;
    const scale = Math.min(2.2, 1 + (count - 1) * 0.45) * ENGINE_CONFIG.feedback.tagShiftStrength;
    for (let idx = 0; idx < VIBE_AXES.length; idx++) {
      const d = spec.vibeDeltas[VIBE_AXES[idx]];
      if (d !== undefined) weights[idx + 1] = (weights[idx + 1] ?? 0) + d * scale;
    }
  }

  const entities = new Map<string, EntityStat>();
  for (const [k, acc] of entityAccs) {
    const prior = ENGINE_CONFIG.entityPrior[acc.kind];
    entities.set(k, {
      kind: acc.kind,
      name: acc.name,
      count: acc.count,
      ratedCount: acc.ratedCount,
      avgRating: acc.ratedCount ? acc.sumR / acc.ratedCount : undefined,
      score: acc.sumW / (acc.sumWeight + prior),
    });
  }

  const keywordScores = new Map<string, { score: number; count: number; idf: number }>();
  for (const [kw, acc] of kwAccs) {
    const df = corpus.keywordDf.get(kw) ?? acc.count;
    const idf = idfWeight(df, corpus.docCount);
    const eb = acc.sumW / (acc.sumWeight + ENGINE_CONFIG.entityPrior.keyword);
    keywordScores.set(kw, { score: eb, count: acc.count, idf });
  }

  return {
    label: user.label,
    ridgeWeights: weights,
    featureMeans: means,
    featureSds: sds,
    examples,
    entities,
    keywordScores,
  };
}
