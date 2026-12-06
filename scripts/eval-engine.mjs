import fs from "node:fs";
import path from "node:path";
import { buildProfile, recommend } from "../.next/behavior-tests/analysis.js";
import {
  auditFilmMetas,
  evaluateCoupleHoldout,
  evaluateGoldenScenarios,
} from "../.next/behavior-tests/engine/eval.js";

const ROOT = process.cwd();
const CACHE_PATH = path.join(ROOT, ".cache", "films.json");
const GOLDEN_PATH = path.join(ROOT, "eval", "golden-pairs.json");

function loadV4Metas() {
  const raw = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8"));
  const metas = new Map();
  // Tercihen tmdb-v4, yoksa v3 -> v2 -> v1
  for (const prefix of ["tmdb:", "tmdb-v2:", "tmdb-v3:", "tmdb-v4:"]) {
    for (const [k, v] of Object.entries(raw)) {
      if (!k.startsWith(prefix) || !v || !v.key) continue;
      metas.set(v.key, v);
    }
  }
  return metas;
}

/**
 * Gercek cache filmlerinden 4 farkli zevk arketipiyle zaman-damgali holdout ciftleri uretir.
 * Not: Bu arketipler motorun ic mekanizmasindan bagimsiz, yalnizca bilinen film ozelliklerinden
 * (yil, tur, anahtar kelime ve gercek film kimliklerinden) olusturulur.
 */
function buildHoldoutCouples(metas) {
  const films = [...metas.values()].filter(
    (m) => m.genres.length > 0 && m.year && (m.keywords?.length ?? 0) > 0,
  );

  const hasKw = (m, list) => (m.keywords ?? []).some((k) => list.some((t) => k.includes(t)));
  const hasGenre = (m, list) => m.genres.some((g) => list.includes(g));

  const archetypes = [
    {
      name: "Sicak-Mizahi-Modern",
      rateA(m) {
        let s = 3.0;
        if (hasGenre(m, ["Komedi", "Animasyon", "Aile", "Romantik"])) s += 1.0;
        if (hasGenre(m, ["Korku", "Savaş"])) s -= 1.2;
        if (hasKw(m, ["revenge", "blood", "rape", "torture", "gore", "serial killer", "massacre", "drug addiction"])) s -= 1.4;
        if (hasKw(m, ["friendship", "family", "coming of age", "humor", "parody", "satire", "quirky", "surrealism", "magic", "love"])) s += 0.9;
        if ((m.year ?? 2000) >= 2000) s += 0.35;
        if ((m.year ?? 2000) < 1980) s -= 0.55;
        if ((m.runtime ?? 110) > 155) s -= 0.4;
        return Math.max(0.5, Math.min(5, Math.round(s * 2) / 2));
      },
      rateB(m) {
        let s = 3.0;
        if (hasGenre(m, ["Komedi", "Bilim-Kurgu", "Fantastik", "Macera", "Animasyon"])) s += 0.9;
        if (hasGenre(m, ["Korku", "Suç"])) s -= 0.9;
        if (hasKw(m, ["revenge", "blood", "rape", "gore", "nihilism", "tragedy", "brutality"])) s -= 1.2;
        if (hasKw(m, ["surrealism", "alternate universe", "time", "parody", "satire", "friendship", "family"])) s += 0.85;
        if ((m.year ?? 2000) >= 1995) s += 0.3;
        if ((m.year ?? 2000) < 1980) s -= 0.5;
        return Math.max(0.5, Math.min(5, Math.round(s * 2) / 2));
      },
    },
    {
      name: "Karanlik-Klasik-Auteur",
      rateA(m) {
        let s = 2.8;
        if (hasGenre(m, ["Suç", "Gerilim", "Dram", "Savaş", "Gizem"])) s += 0.85;
        if (hasGenre(m, ["Aile", "Animasyon", "Komedi"])) s -= 1.0;
        if (hasKw(m, ["revenge", "assassin", "noir", "philosophy", "existential", "war", "isolation", "tragedy", "psychological"])) s += 1.0;
        if (hasKw(m, ["superhero", "based on toy", "parody", "musical"])) s -= 1.1;
        if ((m.year ?? 2000) <= 2005) s += 0.45;
        return Math.max(0.5, Math.min(5, Math.round(s * 2) / 2));
      },
      rateB(m) {
        let s = 2.8;
        if (hasGenre(m, ["Dram", "Suç", "Gizem", "Bilim-Kurgu"])) s += 0.8;
        if (hasGenre(m, ["Aile", "Komedi"])) s -= 1.0;
        if (hasKw(m, ["dystopia", "existential", "murder", "revenge", "conspiracy", "psychological", "alienation"])) s += 0.9;
        if ((m.year ?? 2000) <= 2008) s += 0.35;
        return Math.max(0.5, Math.min(5, Math.round(s * 2) / 2));
      },
    },
    {
      name: "Zit-Kutuplar-Orta-Yol",
      rateA(m) {
        let s = 3.0;
        if (hasGenre(m, ["Bilim-Kurgu", "Gizem", "Gerilim"])) s += 1.0;
        if (hasGenre(m, ["Romantik", "Müzik"])) s -= 0.9;
        if (hasKw(m, ["time", "space", "detective", "investigation", "philosophy"])) s += 0.8;
        return Math.max(0.5, Math.min(5, Math.round(s * 2) / 2));
      },
      rateB(m) {
        let s = 3.0;
        if (hasGenre(m, ["Komedi", "Gizem", "Dram", "Romantik"])) s += 0.9;
        if (hasGenre(m, ["Korku", "Savaş"])) s -= 1.2;
        if (hasKw(m, ["blood", "gore", "rape", "torture"])) s -= 1.4;
        if (hasKw(m, ["detective", "dark comedy", "family", "love", "investigation"])) s += 0.8;
        return Math.max(0.5, Math.min(5, Math.round(s * 2) / 2));
      },
    },
  ];

  // Deterministik 90 film secimi (tum ciftler ayni havuzdan izler)
  const pool = [...films]
    .sort((a, b) => a.key.localeCompare(b.key))
    .filter((_, idx) => idx % Math.max(1, Math.floor(films.length / 90)) === 0)
    .slice(0, 90);

  return archetypes.map((arch) => {
    const watchedA = [];
    const watchedB = [];
    pool.forEach((m, idx) => {
      const month = String((idx % 12) + 1).padStart(2, "0");
      const year = 2020 + Math.floor(idx / 12);
      const day = String(((idx * 3) % 27) + 1).padStart(2, "0");
      const watchedDate = `${year}-${month}-${day}`;
      const rA = arch.rateA(m);
      const rB = arch.rateB(m);
      watchedA.push({ key: m.key, name: m.name, year: m.year, rating: rA, liked: rA >= 4.5 || undefined, watchedDate });
      watchedB.push({ key: m.key, name: m.name, year: m.year, rating: rB, liked: rB >= 4.5 || undefined, watchedDate });
    });
    return {
      a: { label: `${arch.name}-A`, source: "export", watched: watchedA, watchlist: [] },
      b: { label: `${arch.name}-B`, source: "export", watched: watchedB, watchlist: [] },
    };
  });
}

const v1Adapter = {
  name: "v1-legacy",
  scoreCandidates(a, b, candidates, metas) {
    const pa = buildProfile(a, metas);
    const pb = buildProfile(b, metas);
    return recommend(candidates, metas, pa, pb);
  },
};

async function main() {
  const metas = loadV4Metas();
  const audit = auditFilmMetas(metas.values());
  console.log("=== VERI KALITESI RAPORU (.cache/films.json deduplicated) ===");
  console.log(JSON.stringify(audit, null, 2));

  const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, "utf8"));
  const couples = buildHoldoutCouples(metas);

  const adapters = [v1Adapter];
  const v2Path = path.join(ROOT, ".next", "behavior-tests", "engine", "index.js");
  if (fs.existsSync(v2Path)) {
    const { recommendV2 } = await import(`file://${v2Path.replace(/\\/g, "/")}`);
    adapters.push({
      name: "v2-engine",
      scoreCandidates(a, b, candidates, metaMap) {
        return recommendV2(a, b, candidates, metaMap).recs;
      },
    });
  }

  for (const adapter of adapters) {
    console.log(`\n=== MOTOR: ${adapter.name} ===`);
    const g = evaluateGoldenScenarios(adapter, golden.scenarios, metas);
    const h = evaluateCoupleHoldout(adapter, couples, metas, 0.25);
    console.log(
      `Golden pairs: ${g.passed}/${g.total} (${(g.passRate * 100).toFixed(1)}%) | ort. fark: ${g.meanMargin.toFixed(2)}`,
    );
    for (const d of g.details) {
      console.log(
        `  [${d.passed ? "PASS" : "FAIL"}] (${d.scenarioId}) ${d.preferred} (${d.preferredScore}) vs ${d.rejected} (${d.rejectedScore}) => fark ${d.margin >= 0 ? "+" : ""}${d.margin}`,
      );
    }
    console.log(
      `Holdout -> Tekli pairwise: ${(h.singlePairwiseAccuracy * 100).toFixed(1)}% | Tekli NDCG@10: ${h.singleNdcg10.toFixed(3)} | Cift pairwise: ${(h.couplePairwiseAccuracy * 100).toFixed(1)}% | Cift NDCG@10: ${h.coupleNdcg10.toFixed(3)} | Cift min-puan corr: ${h.coupleMinCorr?.toFixed(3) ?? "n/a"}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
