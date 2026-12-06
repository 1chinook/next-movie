import type { Candidate } from "../analysis";
import type { SeedHitInfo } from "../tmdb";
import type { FilmMeta } from "../types";
import { filmSimilarity, type FilmRepresentation } from "./features";
import type { PersonModel } from "./profile";

/**
 * Adaylari tmdbId veya key uzerinden tekillestirir, watchlist onceligini ve seedInfo'yu birlestirir.
 */
export function deduplicateCandidates(
  candidates: Candidate[],
  metas: Map<string, FilmMeta>,
  excludeTmdbIds?: Set<number>,
  excludeKeys?: Set<string>,
): Candidate[] {
  const dedup = new Map<string, Candidate>();
  for (const c of candidates) {
    if (excludeKeys?.has(c.ref.key)) continue;
    const tmdbId = metas.get(c.ref.key)?.tmdbId;
    if (tmdbId !== undefined && excludeTmdbIds?.has(tmdbId)) continue;
    const key = tmdbId ? `tmdb:${tmdbId}` : c.ref.key;
    const existing = dedup.get(key);
    if (!existing) {
      dedup.set(key, c);
      continue;
    }

    const mergedSeeds = [...(existing.seedInfo?.fromSeeds ?? []), ...(c.seedInfo?.fromSeeds ?? [])]
      .reduce<SeedHitInfo["fromSeeds"]>((acc, s) => {
        const prev = acc.find((x) => x.name === s.name && x.owner === s.owner);
        if (prev) {
          if (s.sharedLove) prev.sharedLove = true;
        } else {
          acc.push({ ...s });
        }
        return acc;
      }, []);

    const prevDir = existing.seedInfo?.fromDirector;
    const nextDir = c.seedInfo?.fromDirector;
    const mergedDir = prevDir && nextDir
      ? { name: prevDir.name, owner: prevDir.owner !== nextDir.owner ? ("both" as const) : prevDir.owner }
      : prevDir ?? nextDir;

    const mergedCult = existing.seedInfo?.cultCanon || c.seedInfo?.cultCanon || undefined;
    const mergedVibe = existing.seedInfo?.inventiveVibe || c.seedInfo?.inventiveVibe || undefined;

    dedup.set(key, {
      ...existing,
      inA: existing.inA || c.inA,
      inB: existing.inB || c.inB,
      source: existing.source === "watchlist" || c.source === "watchlist" ? "watchlist" : "discover",
      seedInfo: mergedSeeds.length || mergedDir || mergedCult || mergedVibe
        ? { fromSeeds: mergedSeeds, fromDirector: mergedDir, cultCanon: mergedCult, inventiveVibe: mergedVibe }
        : undefined,
    });
  }
  return [...dedup.values()];
}

function bestMatch(rep: FilmRepresentation, group: readonly FilmRepresentation[]): { sim: number; name?: string } {
  let sim = 0;
  let name: string | undefined;
  for (const item of group) {
    const s = filmSimilarity(rep, item);
    if (s > sim) {
      sim = s;
      name = item.meta.name;
    }
  }
  return { sim, name };
}

/**
 * Yerel katalog (onbellekteki filmler) uzerinde ciftin sevdigi filmlere vibe + anlamsal olarak
 * en yakin ama sevmediklerinden uzak komsu adaylari bulur.
 */
export function findCatalogNeighbors(
  modelA: PersonModel,
  modelB: PersonModel,
  catalogReps: Iterable<FilmRepresentation>,
  excludeKeys: Set<string>,
  excludeTmdbIds: Set<number>,
  limit = 24,
): Candidate[] {
  const lovedA = modelA.examples.filter((e) => e.sentiment > 0.5).sort((x, y) => y.sentiment - x.sentiment).slice(0, 12).map((e) => e.rep);
  const lovedB = modelB.examples.filter((e) => e.sentiment > 0.5).sort((x, y) => y.sentiment - x.sentiment).slice(0, 12).map((e) => e.rep);
  const disliked = [...modelA.examples, ...modelB.examples]
    .filter((e) => e.sentiment < -0.5)
    .sort((x, y) => x.sentiment - y.sentiment)
    .slice(0, 12)
    .map((e) => e.rep);

  if (!lovedA.length && !lovedB.length) return [];

  const scored: { rep: FilmRepresentation; score: number; bestSeedA?: string; bestSeedB?: string }[] = [];
  for (const rep of catalogReps) {
    const m = rep.meta;
    if (excludeKeys.has(m.key) || (m.tmdbId !== undefined && excludeTmdbIds.has(m.tmdbId))) continue;
    if ((m.avgRating ?? 0) < 3.45 || (m.voteCount ?? 0) < 120) continue;

    const hitA = bestMatch(rep, lovedA);
    const hitB = bestMatch(rep, lovedB);
    const maxDislike = bestMatch(rep, disliked).sim;

    const pos = lovedA.length && lovedB.length
      ? 0.6 * Math.min(hitA.sim, hitB.sim) + 0.4 * Math.max(hitA.sim, hitB.sim)
      : Math.max(hitA.sim, hitB.sim);
    const total = pos - 0.55 * maxDislike + ((m.avgRating ?? 3.6) - 3.6) * 0.15;
    if (pos >= 0.34 && total > 0.08) {
      scored.push({ rep, score: total, bestSeedA: hitA.name, bestSeedB: hitB.name });
    }
  }

  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit).map(({ rep, bestSeedA, bestSeedB }) => {
    const fromSeeds: SeedHitInfo["fromSeeds"] = [];
    if (bestSeedA && bestSeedB && bestSeedA === bestSeedB) {
      fromSeeds.push({ name: bestSeedA, owner: "both" });
    } else {
      if (bestSeedA) fromSeeds.push({ name: bestSeedA, owner: "A" });
      if (bestSeedB) fromSeeds.push({ name: bestSeedB, owner: "B" });
    }
    return {
      ref: { key: rep.meta.key, name: rep.meta.name, year: rep.meta.year, slug: rep.meta.slug },
      inA: false,
      inB: false,
      source: "discover",
      seedInfo: fromSeeds.length ? { fromSeeds } : undefined,
    };
  });
}

/**
 * Sunucu tarafi (/api/discover) yerel katalog komsu kesfi icin sevilen/sevilmeyen
 * film anahtarlarindan dogrudan en yakin komsulari secer.
 */
export function findSeededCatalogNeighbors(
  lovedReps: FilmRepresentation[],
  dislikedReps: FilmRepresentation[],
  catalogReps: Iterable<FilmRepresentation>,
  excludeKeys: Set<string>,
  excludeTmdbIds: Set<number>,
  limit = 16,
): { meta: FilmMeta; closestName: string }[] {
  if (!lovedReps.length) return [];
  const scored: { meta: FilmMeta; score: number; closestName: string }[] = [];

  for (const rep of catalogReps) {
    const m = rep.meta;
    if (excludeKeys.has(m.key) || (m.tmdbId !== undefined && excludeTmdbIds.has(m.tmdbId))) continue;
    if ((m.avgRating ?? 0) < 3.55 || (m.voteCount ?? 0) < 200) continue;

    const hitPos = bestMatch(rep, lovedReps);
    const worstNeg = bestMatch(rep, dislikedReps).sim;

    const score = hitPos.sim - 0.6 * worstNeg + ((m.avgRating ?? 3.6) - 3.6) * 0.12;
    if (hitPos.sim >= 0.42 && score >= 0.16) {
      scored.push({ meta: m, score, closestName: hitPos.name ?? lovedReps[0].meta.name });
    }
  }

  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, limit).map(({ meta, closestName }) => ({ meta, closestName }));
}
