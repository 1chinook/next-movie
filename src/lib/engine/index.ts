import { basicFilmMeta, type Candidate, type Recommendation } from "../analysis";
import type { FilmMeta, UserData } from "../types";
import { compareRecommendationScore } from "../utils";
import { deduplicateCandidates } from "./candidates";
import { ENGINE_CONFIG, type CoupleStrategy } from "./config";
import { buildExplanation } from "./explain";
import { buildCorpusStats, buildFilmRepresentation, type CorpusStats, type FilmRepresentation } from "./features";
import { trainPersonModel, type FeedbackEntry, type PersonModel } from "./profile";
import { mmrRerank } from "./rerank";
import { scoreCoupleCandidate } from "./score";

export type { CoupleStrategy, EngineVersion, FeedbackTagId } from "./config";
export { FEEDBACK_TAGS } from "./config";
export { extractVibeVector } from "./vibe";
export { buildCorpusStats, buildFilmRepresentation, filmSimilarity } from "./features";
export type { FeedbackEntry } from "./profile";
export { findCatalogNeighbors } from "./candidates";
export { mmrRerank } from "./rerank";

interface EngineV2Options {
  excludeTmdbIds?: Set<number>;
  strategy?: CoupleStrategy;
  feedback?: FeedbackEntry[];
  useMmr?: boolean;
}

interface EngineV2Result {
  recs: Recommendation[];
  modelA: PersonModel;
  modelB: PersonModel;
  representations: Map<string, FilmRepresentation>;
  corpus: CorpusStats;
}

/**
 * Yeni nesil (v2) oneri motoru:
 * 1) 8 boyutlu vibe vektoru + TF-IDF anlamsal film temsili
 * 2) Kisi basina ogrenilmis Ridge regresyonu + k-NN + Empirical Bayes + geri bildirim
 * 3) Yapilandirilabilir cift birlestirme + Bayesian kalite onseli
 * 4) Katki tabanli seffaf gerekceler + MMR cesitlilik yeniden siralamasi
 */
export function recommendV2(
  a: UserData,
  b: UserData,
  candidates: Candidate[],
  metas: Map<string, FilmMeta>,
  options: EngineV2Options = {},
): EngineV2Result {
  const corpus = buildCorpusStats(metas.values());
  const representations = new Map<string, FilmRepresentation>();
  for (const [key, meta] of metas) {
    representations.set(key, buildFilmRepresentation(meta, corpus));
  }

  const feedback = options.feedback ?? [];
  const dismissedKeys = new Set<string>();
  const excludeTmdbIds = new Set<number>(options.excludeTmdbIds ?? []);
  for (const f of feedback) {
    if (f.kind !== "dismissed") continue;
    dismissedKeys.add(f.key);
    if (f.tmdbId !== undefined) excludeTmdbIds.add(f.tmdbId);
  }

  const deduped = deduplicateCandidates(candidates, metas, excludeTmdbIds, dismissedKeys);
  const modelA = trainPersonModel(a, representations, corpus, feedback);
  const modelB = trainPersonModel(b, representations, corpus, feedback);

  const strategy = options.strategy ?? ENGINE_CONFIG.couple.defaultStrategy;
  const recs: Recommendation[] = [];

  for (const c of deduped) {
    const details = metas.get(c.ref.key);
    if (!details && c.source !== "watchlist") continue;
    const meta = details ?? basicFilmMeta(c.ref);
    if (meta.tmdbId !== undefined && excludeTmdbIds.has(meta.tmdbId)) continue;

    let rep = representations.get(meta.key);
    if (!rep) {
      rep = buildFilmRepresentation(meta, corpus);
      representations.set(meta.key, rep);
    }

    const breakdown = scoreCoupleCandidate(c, rep, modelA, modelB, strategy);
    const { reasons, warnings } = details
      ? buildExplanation(c, meta, modelA, modelB, breakdown)
      : {
          reasons: [
            c.inA && c.inB
              ? "İkinizin de izleme listesinde 🎯"
              : c.inA
                ? `${modelA.label} izleme listesine eklemiş`
                : `${modelB.label} izleme listesine eklemiş`,
          ],
          warnings: [],
        };

    recs.push({
      meta,
      detailsUnavailable: !details,
      source: c.source,
      inA: c.inA,
      inB: c.inB,
      bridge: breakdown.bridge || undefined,
      matchA: breakdown.matchA,
      matchB: breakdown.matchB,
      score: breakdown.score,
      reasons,
      warnings,
    });
  }

  recs.sort(compareRecommendationScore);
  const ordered = options.useMmr === false ? recs : mmrRerank(recs, representations, { alreadySorted: true });

  return {
    recs: ordered,
    modelA,
    modelB,
    representations,
    corpus,
  };
}
