/** Bir kullanıcının listesindeki film kaydı (export veya profilden). */
export interface FilmRef {
  /** Kaynaklar arası eşleştirme anahtarı: normalize(isim)|yıl */
  key: string;
  name: string;
  year?: number;
  /** boxd.it kısa linki (export'tan) */
  uri?: string;
  /** letterboxd.com/film/<slug>/ */
  slug?: string;
  /** 0.5 - 5 */
  rating?: number;
  liked?: boolean;
  rewatched?: boolean;
  /** ISO YYYY-MM-DD */
  watchedDate?: string;
  /** "Birlikte izledik" geçmişinden gelen ortak izleme kaydı */
  shared?: boolean;
  /** İkisinin de birlikte izleyip yüksek puan verdiği ortak favori */
  sharedLove?: boolean;
}

export interface UserData {
  label: string;
  source: "export" | "username";
  profileId?: string;
  watched: FilmRef[];
  watchlist: FilmRef[];
}

export type RatingSourceId = "tmdb" | "imdb" | "letterboxd" | "metacritic" | "rottenTomatoes";

export interface SourceRating {
  /** Kaynağın kendi ölçeğindeki ham değer (TMDB/IMDb: 0-10, Letterboxd: 0-5, RT/Metacritic: 0-100) */
  raw: number;
  /** 0-5 ortak ölçeğe normalize edilmiş değer */
  normalized: number;
  votes?: number;
}

export type FilmRatings = Partial<Record<RatingSourceId, SourceRating>>;

export interface VibeVector {
  /** 0 = kasvetli/nihilist, 1 = umutlu/aydinlik */
  tone: number;
  /** 0 = tamamen ciddi, 1 = yogun mizah/komedi */
  humor: number;
  /** 0 = yavas/duragan, 1 = yuksek tempo/dinamik */
  pace: number;
  /** 0 = soguk/mesafeli/intikamci, 1 = sicak/empatik/duygusal bag */
  warmth: number;
  /** 0 = yumusak/siddetsiz, 1 = yogun siddet/kan/travma */
  intensity: number;
  /** 0 = gercekci/geleneksel, 1 = surreel/absurt/yuksek konsept */
  surrealism: number;
  /** 0 = hafif eglence, 1 = felsefi/psikolojik/entelektuel yogunluk */
  depth: number;
  /** 0 = zor/eski nis, 1 = modern/akici/erisilebilir */
  accessibility: number;
}

export type VibeAxis = keyof VibeVector;

/** Letterboxd veya TMDB'den çekilen film detayları. */
export interface FilmMeta {
  key: string;
  slug: string;
  name: string;
  originalName?: string;
  originalLanguage?: string;
  year?: number;
  tmdbId?: number;
  imdbId?: string;
  genreIds?: number[];
  directors: string[];
  writers?: string[];
  actors: string[];
  genres: string[];
  keywords?: string[];
  countries: string[];
  runtime?: number;
  /** 0-5 ölçeğinde ortak ortalama puan */
  avgRating?: number;
  voteCount?: number;
  ratings?: FilmRatings;
  poster?: string;
  url: string;
  description?: string;
  /** Opsiyonel onbelleklenmis vibe vektoru (orn. Gemini yapilandirilmis ciktisi) */
  vibe?: Partial<VibeVector>;
}

export interface FilmLookup {
  key: string;
  name: string;
  year?: number;
  uri?: string;
  slug?: string;
}
