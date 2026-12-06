import type { VibeAxis } from "../types";

export type EngineVersion = "v2" | "v1";
export type CoupleStrategy = "least_misery" | "balanced" | "delight";

export const VIBE_AXES: readonly VibeAxis[] = [
  "tone",
  "humor",
  "pace",
  "warmth",
  "intensity",
  "surrealism",
  "depth",
  "accessibility",
] as const;

export const VIBE_AXIS_META: Record<VibeAxis, { label: string; highLabel: string; lowLabel: string }> = {
  tone: { label: "Ton", highLabel: "umutlu/aydınlık ton", lowLabel: "kasvetli/karanlık ton" },
  humor: { label: "Mizah", highLabel: "yüksek mizah", lowLabel: "ciddi/mizahsız anlatım" },
  pace: { label: "Tempo", highLabel: "akıcı ve yüksek tempo", lowLabel: "ağır ve durağan tempo" },
  warmth: { label: "Duygusal sıcaklık", highLabel: "duygusal sıcaklık ve empati", lowLabel: "soğuk/mesafeli atmosfer" },
  intensity: { label: "Sertlik/şiddet", highLabel: "yoğun sertlik ve şiddet", lowLabel: "yumuşak/şiddetsiz anlatım" },
  surrealism: { label: "Yaratıcılık/sürrealizm", highLabel: "yaratıcı/absürt yüksek konsept", lowLabel: "gerçekçi/klasik anlatı" },
  depth: { label: "Derinlik", highLabel: "felsefi ve düşündüren yapı", lowLabel: "hafif/rahat izlenim" },
  accessibility: { label: "Erişilebilirlik", highLabel: "modern ve erişilebilir akış", lowLabel: "klasik/niş sinema dili" },
};

export type FeedbackTagId =
  | "too_dark"
  | "too_slow"
  | "too_violent"
  | "humorless"
  | "too_old"
  | "boring"
  | "too_weird"
  | "too_light";

interface FeedbackTagSpec {
  id: FeedbackTagId;
  label: string;
  /** Kullanici bu etiketi sectiginde hangi vibe boyutlarinda negatif/pozitif yon olusturur */
  vibeDeltas: Partial<Record<VibeAxis, number>>;
}

export const FEEDBACK_TAGS: readonly FeedbackTagSpec[] = [
  { id: "too_dark", label: "Çok karanlık", vibeDeltas: { tone: 0.7, warmth: 0.45, intensity: -0.35 } },
  { id: "too_slow", label: "Çok yavaş", vibeDeltas: { pace: 0.75, accessibility: 0.35 } },
  { id: "too_violent", label: "Fazla şiddet", vibeDeltas: { intensity: -0.85, warmth: 0.3 } },
  { id: "humorless", label: "Mizahsız / fazla ciddi", vibeDeltas: { humor: 0.75, tone: 0.3 } },
  { id: "too_old", label: "Çok eski tarz", vibeDeltas: { accessibility: 0.75, pace: 0.25 } },
  { id: "boring", label: "Sıkıcı", vibeDeltas: { pace: 0.55, humor: 0.3, surrealism: 0.25 } },
  { id: "too_weird", label: "Fazla garip", vibeDeltas: { surrealism: -0.75, accessibility: 0.4 } },
  { id: "too_light", label: "Fazla hafif", vibeDeltas: { depth: 0.7, humor: -0.25 } },
] as const;

export const FEEDBACK_TAG_MAP = new Map<FeedbackTagId, FeedbackTagSpec>(
  FEEDBACK_TAGS.map((t) => [t.id, t]),
);

export const ENGINE_CONFIG = {
  /** Ridge regresyon duzenlilestirme katsayisi (kucuk veri setlerinde overfit onler) */
  ridgeLambda: 4.0,
  /** Continuous feature (yil, sure, erisim) icin ridge eklentisi */
  continuousCount: 3, // yearNorm, runtimeNorm, reachNorm
  /** Kisi skoru bilesen agirliklari */
  personWeights: {
    vibeModel: 1.05,
    knn: 0.90,
    entityAffinity: 1.15,
    keywordTfidf: 0.65,
    seedPrior: 0.35,
  },
  /** k-NN parametreleri */
  knn: {
    topK: 7,
    minSim: 0.14,
    vibeWeight: 0.60,
    semanticWeight: 0.40,
  },
  /** Empirical Bayes prior (kucuk orneklem sismelerini onler) */
  entityPrior: {
    director: 1.6,
    writer: 1.8,
    actor: 2.2,
    genre: 2.8,
    genrePair: 2.4,
    country: 3.0,
    language: 3.0,
    keyword: 2.6,
  },
  entityWeight: {
    director: 1.45,
    writer: 0.85,
    actor: 0.60,
    genre: 1.05,
    genrePair: 0.65,
    country: 0.32,
    language: 0.28,
  },
  /** Sigmoid olcekleme: raw -> 5..98% (doygunlugu onlemek icin yumusak egim) */
  matchSigmoidSlope: 0.56,
  /** Cift birlestirme ayarlari */
  couple: {
    defaultStrategy: "least_misery" as CoupleStrategy,
    floorThreshold: 46,
    floorPenaltySlope: 0.35,
    gapThreshold: 22,
    gapPenaltySlope: 0.20,
    watchlistBothBonus: 7.5,
    watchlistSingleBonus: 2.2,
    bridgeBonus: 4.5,
    sharedLoveBonus: 6.0,
  },
  /** Bayesian kalite onseli */
  quality: {
    priorMean: 3.55,
    priorStrength: 400,
    scoreSlope: 5.5,
    lowVotesPenalty100: 3.8,
    lowVotesPenalty350: 1.8,
  },
  /** MMR cesitlilik yeniden siralama */
  mmr: {
    lambda: 0.84,
    windowSize: 24,
    sameDirectorPenalty: 0.38,
  },
  /** Geri bildirim (disliked / dismissed) etkisi */
  feedback: {
    dismissedPenalty: -1.6,
    tagShiftStrength: 0.42,
  },
} as const;
