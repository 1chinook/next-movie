import type { Candidate } from "../analysis";
import type { FilmMeta } from "../types";
import { formatStar } from "../utils";
import { VIBE_AXIS_META } from "./config";
import type { PersonModel } from "./profile";
import type { AxisContribution, CoupleScoreBreakdown, PersonScoreBreakdown } from "./score";

function topPositiveVibeAxes(a: PersonScoreBreakdown, b: PersonScoreBreakdown): AxisContribution[] {
  let first: AxisContribution | undefined;
  let firstScore = -Infinity;
  let second: AxisContribution | undefined;
  let secondScore = -Infinity;

  const len = Math.min(a.axisContribs.length, b.axisContribs.length);
  for (let i = 0; i < len; i++) {
    const ca = a.axisContribs[i];
    const cb = b.axisContribs[i];
    if (ca.value <= 0.08 || cb.value <= 0.08) continue;
    const total = ca.value + cb.value;
    if (total > firstScore) {
      second = first;
      secondScore = firstScore;
      first = ca;
      firstScore = total;
    } else if (total > secondScore) {
      second = ca;
      secondScore = total;
    }
  }
  if (!first) return [];
  return second ? [first, second] : [first];
}

function topNegativeVibeAxis(p: PersonScoreBreakdown): AxisContribution | undefined {
  let worst: AxisContribution | undefined;
  for (const c of p.axisContribs) {
    if (c.value < -0.22 && (!worst || c.value < worst.value)) worst = c;
  }
  return worst;
}

function describeAxis(axis: AxisContribution["axis"], filmValue: number): string {
  const meta = VIBE_AXIS_META[axis];
  return filmValue >= 0.5 ? meta.highLabel : meta.lowLabel;
}

/**
 * Skora gercekten katki veren unsurlardan (vibe eksenleri, k-NN yakin filmler,
 * ogrenilmis yonetmen/oyuncu/tur ilgisi, coklu kaynak puani) seffaf Turkce gerekceler uretir.
 */
export function buildExplanation(
  candidate: Candidate,
  meta: FilmMeta,
  modelA: PersonModel,
  modelB: PersonModel,
  breakdown: CoupleScoreBreakdown,
): { reasons: string[]; warnings: string[] } {
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (candidate.inA && candidate.inB) reasons.push("İkinizin de izleme listesinde 🎯");
  else if (candidate.inA) reasons.push(`${modelA.label} izleme listesine eklemiş`);
  else if (candidate.inB) reasons.push(`${modelB.label} izleme listesine eklemiş`);

  const fromSeeds = candidate.seedInfo?.fromSeeds ?? [];
  const sharedLoveSeeds = fromSeeds.filter((s) => s.sharedLove);
  const validLoved = (pb: PersonScoreBreakdown) => {
    const loved = pb.nearestLoved;
    if (!loved || pb.matchPct < 48 || loved.similarity < 0.38) return undefined;
    const dislikedSim = pb.nearestDisliked?.similarity ?? 0;
    return loved.similarity >= dislikedSim + 0.04 ? loved : undefined;
  };
  if (sharedLoveSeeds.length > 0) {
    const names = sharedLoveSeeds.slice(0, 2).map((s) => s.name).join(" & ");
    reasons.push(`Birlikte bayıldığınız ${names} ile doğrudan aynı çizgide`);
  } else {
    const lovedA = validLoved(breakdown.personA);
    const lovedB = validLoved(breakdown.personB);
    if (lovedA && lovedB && lovedA.name === lovedB.name) {
      reasons.push(`İkinizin de sevdiği ${lovedA.name} ile çok yakın tonda`);
    } else if (lovedA && lovedB) {
      reasons.push(`Köprü ton: ${modelA.label}'ın sevdiği ${lovedA.name} ile ${modelB.label}'ın sevdiği ${lovedB.name} arasında`);
    } else if (lovedA) {
      reasons.push(`${modelA.label}'ın sevdiği ${lovedA.name}${lovedA.rating ? ` (${formatStar(lovedA.rating)})` : ""} ile benzer atmosferde`);
    } else if (lovedB) {
      reasons.push(`${modelB.label}'ın sevdiği ${lovedB.name}${lovedB.rating ? ` (${formatStar(lovedB.rating)})` : ""} ile benzer atmosferde`);
    }
  }

  const topAxes = topPositiveVibeAxes(breakdown.personA, breakdown.personB);
  if (topAxes.length === 2) {
    reasons.push(
      `Zevkinize uyan ${describeAxis(topAxes[0].axis, topAxes[0].filmValue)} ve ${describeAxis(topAxes[1].axis, topAxes[1].filmValue)}`,
    );
  } else if (topAxes.length === 1) {
    reasons.push(`Zevkinize uyan ${describeAxis(topAxes[0].axis, topAxes[0].filmValue)}`);
  }

  for (const [model, pb] of [[modelA, breakdown.personA], [modelB, breakdown.personB]] as const) {
    let bestPerson: PersonScoreBreakdown["entityContribs"][number] | undefined;
    for (const c of pb.entityContribs) {
      if (
        (c.kind === "director" || c.kind === "writer" || c.kind === "actor")
        && c.value > 0.18
        && c.stat.count >= 2
        && (!bestPerson || c.value > bestPerson.value)
      ) {
        bestPerson = c;
      }
    }
    if (bestPerson) {
      const role = bestPerson.kind === "director" ? "filmlerini" : bestPerson.kind === "writer" ? "senaryolarını" : "oynadığı filmleri";
      reasons.push(
        `${model.label}, ${bestPerson.name} ${role} seviyor (${bestPerson.stat.count} film${bestPerson.stat.avgRating ? `, ort. ${formatStar(bestPerson.stat.avgRating)}` : ""})`,
      );
    }
  }

  const sourceCount = Object.keys(meta.ratings ?? {}).length;
  if (meta.avgRating && meta.avgRating >= 3.85 && breakdown.qualityDelta >= 1.0) {
    reasons.push(
      sourceCount >= 2
        ? `Çoklu kaynak puanı yüksek (${formatStar(meta.avgRating)} · ${sourceCount} kaynak)`
        : `Ortalama puanı yüksek (${formatStar(meta.avgRating)})`,
    );
  }

  for (const [model, pb] of [[modelA, breakdown.personA], [modelB, breakdown.personB]] as const) {
    const lovedSim = pb.nearestLoved?.similarity ?? 0;
    if (
      pb.nearestDisliked
      && pb.nearestDisliked.similarity >= 0.45
      && (pb.matchPct < 58 || pb.nearestDisliked.similarity >= lovedSim + 0.04)
    ) {
      const negAxis = topNegativeVibeAxis(pb);
      const axisHint = negAxis ? ` (${describeAxis(negAxis.axis, negAxis.filmValue)})` : "";
      warnings.push(`${model.label}'ın sevmediği ${pb.nearestDisliked.name} ile benzer tonda${axisHint}`);
      continue;
    }
    const negAxis = topNegativeVibeAxis(pb);
    if (negAxis && negAxis.value < -0.35 && pb.matchPct < 65) {
      warnings.push(`${model.label} genelde ${describeAxis(negAxis.axis, negAxis.filmValue)} çizgisini tercih etmiyor`);
      continue;
    }
    let worstEntity: PersonScoreBreakdown["entityContribs"][number] | undefined;
    for (const c of pb.entityContribs) {
      if ((c.kind === "genre" || c.kind === "director") && c.stat.count >= 2 && c.stat.score < -0.35 && (!worstEntity || c.value < worstEntity.value)) {
        worstEntity = c;
      }
    }
    if (worstEntity) {
      warnings.push(`${model.label} genelde ${worstEntity.name}${worstEntity.kind === "genre" ? " türünü" : " filmlerini"} pek sevmiyor`);
    }
  }

  if (!reasons.length && meta.genres.length) {
    reasons.push("İkinizin profili arasında dengeli bir ortak zemin sunuyor");
  }

  return {
    reasons: [...new Set(reasons)].slice(0, 5),
    warnings: [...new Set(warnings)].slice(0, 2),
  };
}
