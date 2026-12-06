import type { Candidate } from "../analysis";
import type { FilmMeta, VibeAxis } from "../types";
import { clamp } from "../utils";
import { ENGINE_CONFIG, VIBE_AXES, type CoupleStrategy } from "./config";
import { filmSimilarity, genrePairsOf, type FilmRepresentation } from "./features";
import type { EntityStat, PersonModel } from "./profile";

export interface AxisContribution {
  axis: VibeAxis;
  value: number;
  filmValue: number;
}

interface NeighborHit {
  name: string;
  similarity: number;
  rating?: number;
}

interface EntityContribution {
  kind: EntityStat["kind"];
  name: string;
  value: number;
  stat: EntityStat;
}

export interface PersonScoreBreakdown {
  matchPct: number;
  axisContribs: AxisContribution[];
  nearestLoved?: NeighborHit;
  nearestDisliked?: NeighborHit;
  entityContribs: EntityContribution[];
}

export interface CoupleScoreBreakdown {
  score: number;
  matchA: number;
  matchB: number;
  qualityDelta: number;
  bridge: boolean;
  personA: PersonScoreBreakdown;
  personB: PersonScoreBreakdown;
}

function toMatchPct(raw: number): number {
  const pct = Math.round(100 / (1 + Math.exp(-raw * ENGINE_CONFIG.matchSigmoidSlope)));
  return clamp(pct, 5, 98);
}

const ACTOR_POS_WEIGHTS = [1.0, 0.85, 0.7, 0.55, 0.4] as const;
const COUNTRY_POS_WEIGHTS = [1.0, 0.7] as const;

function scorePersonCandidate(
  model: PersonModel,
  rep: FilmRepresentation,
  seedPrior = 0,
): PersonScoreBreakdown {
  // 1. Ogrenilmis Ridge modeli (8 vibe ekseni + yil/sure/erisim)
  const axisContribs: AxisContribution[] = [];
  let vibeLinear = model.ridgeWeights[0] ?? 0;
  for (let j = 0; j < rep.denseFeatures.length; j++) {
    const z = (rep.denseFeatures[j] - (model.featureMeans[j] ?? 0.5)) / (model.featureSds[j] ?? 1);
    const w = model.ridgeWeights[j + 1] ?? 0;
    const contrib = w * z;
    vibeLinear += contrib;
    if (j < VIBE_AXES.length) {
      axisContribs.push({
        axis: VIBE_AXES[j],
        value: contrib,
        filmValue: rep.denseFeatures[j],
      });
    }
  }
  const vibeScore = Math.tanh(vibeLinear / 1.8) * 1.8;

  // 2. Sabit boyutlu top-K k-NN benzerlik skoru (tum diziyi siralamadan O(E * K) tek gecis)
  const topK = ENGINE_CONFIG.knn.topK;
  const minSim = ENGINE_CONFIG.knn.minSim;
  const topSims: number[] = [];
  const topSentiments: number[] = [];
  let nearestLoved: NeighborHit | undefined;
  let nearestDisliked: NeighborHit | undefined;

  for (const ex of model.examples) {
    if (ex.rep.key === rep.key) continue;
    const sim = filmSimilarity(rep, ex.rep);
    if (sim < minSim) continue;

    if (ex.sentiment > 0.45 && sim >= 0.32 && (!nearestLoved || sim > nearestLoved.similarity)) {
      nearestLoved = { name: ex.rep.meta.name, similarity: sim, rating: ex.rating };
    } else if (ex.sentiment < -0.55 && sim >= 0.34 && (!nearestDisliked || sim > nearestDisliked.similarity)) {
      nearestDisliked = { name: ex.rep.meta.name, similarity: sim, rating: ex.rating };
    }

    if (topSims.length < topK || sim > topSims[topSims.length - 1]) {
      let pos = topSims.length;
      if (pos < topK) {
        topSims.push(sim);
        topSentiments.push(ex.sentiment);
      } else {
        pos = topK - 1;
        topSims[pos] = sim;
        topSentiments[pos] = ex.sentiment;
      }
      while (pos > 0 && topSims[pos] > topSims[pos - 1]) {
        const ts = topSims[pos - 1];
        topSims[pos - 1] = topSims[pos];
        topSims[pos] = ts;
        const tv = topSentiments[pos - 1];
        topSentiments[pos - 1] = topSentiments[pos];
        topSentiments[pos] = tv;
        pos--;
      }
    }
  }

  let knnNum = 0;
  let knnDen = 0;
  for (let i = 0; i < topSims.length; i++) {
    const w = topSims[i] * topSims[i];
    knnNum += w * topSentiments[i];
    knnDen += w;
  }
  const knnConf = knnDen / (knnDen + 0.35);
  const knnScore = knnDen > 0 ? Math.tanh(((knnNum / knnDen) * knnConf) / 1.6) * 1.6 : 0;

  // 3. Empirical Bayes yuksek kardinaliteli ozellikler (yonetmen, senarist, oyuncu, tur, ulke, dil)
  const m = rep.meta;
  const entityContribs: EntityContribution[] = [];
  let entityRaw = 0;

  const evalList = (kind: EntityStat["kind"], names: string[], posWeights?: readonly number[]) => {
    const hits: { name: string; stat: EntityStat; posW: number }[] = [];
    for (let idx = 0; idx < names.length; idx++) {
      const name = names[idx];
      const stat = model.entities.get(`${kind}:${name}`);
      if (stat) hits.push({ name, stat, posW: posWeights?.[idx] ?? 1 });
    }
    if (!hits.length) return;
    const norm = Math.sqrt(kind === "genre" ? Math.max(1, names.length) : hits.length);
    for (const h of hits) {
      const bounded = Math.tanh(h.stat.score / 1.3) * 1.3;
      const v = (ENGINE_CONFIG.entityWeight[kind] * h.posW * bounded) / norm;
      entityRaw += v;
      entityContribs.push({ kind, name: h.name, value: v, stat: h.stat });
    }
  };

  evalList("director", m.directors);
  if (m.writers?.length) {
    const dirSet = new Set(m.directors);
    evalList("writer", m.writers.filter((w) => !dirSet.has(w)));
  }
  if (m.actors.length) evalList("actor", m.actors.slice(0, 5), ACTOR_POS_WEIGHTS);
  evalList("genre", m.genres);
  const pairs = genrePairsOf(m.genres);
  if (pairs.length) evalList("genrePair", pairs);
  if (m.countries.length) evalList("country", m.countries.slice(0, 2), COUNTRY_POS_WEIGHTS);
  if (m.originalLanguage) evalList("language", [m.originalLanguage.toLowerCase()]);

  const entityScore = Math.tanh(entityRaw / 1.8) * 1.8;

  // 4. TF-IDF anahtar kelime katkisi
  let kwNum = 0;
  let kwDen = 0;
  if (m.keywords?.length) {
    for (const kw of m.keywords) {
      const hit = model.keywordScores.get(kw.trim().toLowerCase());
      if (!hit) continue;
      kwNum += hit.score * hit.idf;
      kwDen += hit.idf;
    }
  }
  const keywordScore = kwDen > 0 ? Math.tanh(kwNum / Math.sqrt(kwDen) / 1.5) * 1.5 : 0;

  const pw = ENGINE_CONFIG.personWeights;
  const raw =
    pw.vibeModel * vibeScore
    + pw.knn * knnScore
    + pw.entityAffinity * entityScore
    + pw.keywordTfidf * keywordScore
    + pw.seedPrior * seedPrior;

  return {
    matchPct: toMatchPct(raw),
    axisContribs,
    nearestLoved,
    nearestDisliked,
    entityContribs,
  };
}

/**
 * Bayesian kalite onseli: coklu kaynak puanini oy guveniyle dengeleyip ufak bir kalite duzeltmesi verir.
 */
function bayesianQualityDelta(meta: FilmMeta): number {
  const { priorMean, priorStrength, scoreSlope, lowVotesPenalty100, lowVotesPenalty350 } = ENGINE_CONFIG.quality;
  if (!meta.avgRating) return 0;
  const imdbVotes = meta.ratings?.imdb?.votes ?? 0;
  const tmdbVotes = meta.voteCount ?? 0;
  const sourceCount = Object.keys(meta.ratings ?? {}).length;
  const effectiveVotes = Math.max(tmdbVotes, imdbVotes * 0.25, sourceCount >= 3 ? 1200 : sourceCount === 2 ? 600 : 0);

  const posterior = (priorMean * priorStrength + meta.avgRating * effectiveVotes) / (priorStrength + effectiveVotes);
  let delta = (posterior - priorMean) * scoreSlope;

  if (tmdbVotes > 0 && imdbVotes < 1500 && sourceCount < 2) {
    if (tmdbVotes < 100) delta -= lowVotesPenalty100;
    else if (tmdbVotes < 350) delta -= lowVotesPenalty350;
  }
  return clamp(delta, -6.5, 5.5);
}

export function scoreCoupleCandidate(
  candidate: Candidate,
  rep: FilmRepresentation,
  modelA: PersonModel,
  modelB: PersonModel,
  strategy: CoupleStrategy = ENGINE_CONFIG.couple.defaultStrategy,
): CoupleScoreBreakdown {
  const fromSeeds = candidate.seedInfo?.fromSeeds;
  let countA = 0;
  let countB = 0;
  let countBoth = 0;
  let sharedLoveCount = 0;
  if (fromSeeds) {
    for (const s of fromSeeds) {
      if (s.owner === "A") countA++;
      else if (s.owner === "B") countB++;
      else countBoth++;
      if (s.sharedLove) sharedLoveCount++;
    }
  }

  const seedPriorA = Math.min(1.0, (countA + countBoth) * 0.35 + sharedLoveCount * 0.25);
  const seedPriorB = Math.min(1.0, (countB + countBoth) * 0.35 + sharedLoveCount * 0.25);

  const personA = scorePersonCandidate(modelA, rep, seedPriorA);
  const personB = scorePersonCandidate(modelB, rep, seedPriorB);

  const weaker = Math.min(personA.matchPct, personB.matchPct);
  const stronger = Math.max(personA.matchPct, personB.matchPct);

  let base: number;
  if (strategy === "balanced") {
    base = 0.5 * personA.matchPct + 0.5 * personB.matchPct;
  } else if (strategy === "delight") {
    base = 0.35 * weaker + 0.65 * stronger;
  } else {
    base = 0.72 * weaker + 0.28 * stronger;
  }

  const cfg = ENGINE_CONFIG.couple;
  if (weaker < cfg.floorThreshold) {
    base -= (cfg.floorThreshold - weaker) * cfg.floorPenaltySlope;
  }
  if (stronger - weaker > cfg.gapThreshold && strategy !== "delight") {
    base -= (stronger - weaker - cfg.gapThreshold) * cfg.gapPenaltySlope;
  }

  const gate = clamp((weaker - 28) / 34, 0.15, 1);
  if (candidate.inA && candidate.inB) base += cfg.watchlistBothBonus * gate;
  else if (candidate.inA || candidate.inB) base += cfg.watchlistSingleBonus * gate;

  const bridge = countBoth > 0 || (countA > 0 && countB > 0);
  if (sharedLoveCount > 0) base += cfg.sharedLoveBonus * gate;
  else if (bridge) base += cfg.bridgeBonus * gate;

  const qualityDelta = bayesianQualityDelta(rep.meta);
  base += qualityDelta;

  return {
    score: clamp(Math.round(base), 5, 98),
    matchA: personA.matchPct,
    matchB: personB.matchPct,
    qualityDelta,
    bridge,
    personA,
    personB,
  };
}
