import type { Recommendation } from "../analysis";
import { compareRecommendationScore } from "../utils";
import { ENGINE_CONFIG } from "./config";
import { filmSimilarity, type FilmRepresentation } from "./features";

/**
 * MMR (Maximal Marginal Relevance) cesitlilik yeniden siralama.
 * Ilk oneriyi en yuksek skorda tutar; sonraki adaylarda hem puani hem de secilenlerden farkliligi dengeler.
 */
export function mmrRerank(
  recs: Recommendation[],
  representations: Map<string, FilmRepresentation>,
  options?: { lambda?: number; windowSize?: number; alreadySorted?: boolean },
): Recommendation[] {
  const lambda = options?.lambda ?? ENGINE_CONFIG.mmr.lambda;
  const windowSize = options?.windowSize ?? ENGINE_CONFIG.mmr.windowSize;
  if (recs.length <= 2) return recs;

  const sorted = options?.alreadySorted ? recs : [...recs].sort(compareRecommendationScore);
  const poolLimit = Math.min(sorted.length, Math.max(windowSize * 2, 48));
  const pool = sorted.slice(0, poolLimit);
  const tail = sorted.slice(poolLimit);

  const maxScore = Math.max(1, pool[0].score);
  const minScore = pool[pool.length - 1].score;
  const range = Math.max(10, maxScore - minScore);

  const first = pool[0];
  const selected: Recommendation[] = [first];
  const remaining = pool.slice(1);
  const remReps = remaining.map((r) => representations.get(r.meta.key));
  const firstRep = representations.get(first.meta.key);
  const maxSimToSelected = remReps.map((rep) => (rep && firstRep ? filmSimilarity(rep, firstRep) : 0));

  const directorCounts = new Map<string, number>();
  const firstDir = first.meta.directors[0];
  if (firstDir) directorCounts.set(firstDir, 1);

  while (remaining.length > 0 && selected.length < windowSize) {
    let bestIdx = 0;
    let bestMmr = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      const normRelevance = (cand.score - minScore) / range;
      const dir = cand.meta.directors[0];
      const dirPenalty = dir ? Math.min(0.65, (directorCounts.get(dir) ?? 0) * ENGINE_CONFIG.mmr.sameDirectorPenalty) : 0;
      const mmr = lambda * normRelevance - (1 - lambda) * maxSimToSelected[i] - dirPenalty;

      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }

    const lastIdx = remaining.length - 1;
    const picked = remaining[bestIdx];
    const pickedRep = remReps[bestIdx];
    if (bestIdx !== lastIdx) {
      remaining[bestIdx] = remaining[lastIdx];
      remReps[bestIdx] = remReps[lastIdx];
      maxSimToSelected[bestIdx] = maxSimToSelected[lastIdx];
    }
    remaining.pop();
    remReps.pop();
    maxSimToSelected.pop();

    selected.push(picked);
    const pickedDir = picked.meta.directors[0];
    if (pickedDir) directorCounts.set(pickedDir, (directorCounts.get(pickedDir) ?? 0) + 1);

    if (pickedRep) {
      for (let i = 0; i < remReps.length; i++) {
        const rep = remReps[i];
        if (!rep) continue;
        const sim = filmSimilarity(rep, pickedRep);
        if (sim > maxSimToSelected[i]) maxSimToSelected[i] = sim;
      }
    }
  }

  if (remaining.length > 1) remaining.sort(compareRecommendationScore);
  return [...selected, ...remaining, ...tail];
}
