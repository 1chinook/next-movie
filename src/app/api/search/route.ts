import { filmKey } from "@/lib/keys";
import { enrichFilmsWithVibe, getFilmMeta, getFilmMetaByTmdbId, searchFilms } from "@/lib/letterboxd";

export const maxDuration = 30;

/** GET /api/search?q=<film adi> -> { items: FilmSearchHit[] } */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") ?? "").trim().slice(0, 120);
  if (q.length < 2) return Response.json({ items: [] });

  try {
    const items = await searchFilms(q, 8);
    return Response.json({ items });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Arama başarısız." }, { status: 500 });
  }
}

interface ResolveBody {
  tmdbId?: number;
  name?: string;
  year?: number;
}

/** POST /api/search { tmdbId?, name, year? } -> { film: FilmMeta | null } */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as ResolveBody | null;
  const name = body?.name?.trim().slice(0, 160);
  const year = typeof body?.year === "number" && Number.isInteger(body.year) && body.year >= 1888 && body.year <= 2100
    ? body.year
    : undefined;
  const tmdbId = typeof body?.tmdbId === "number" && Number.isInteger(body.tmdbId) && body.tmdbId > 0
    ? body.tmdbId
    : undefined;

  if (!tmdbId && !name) {
    return Response.json({ error: "Film adı veya TMDB kimliği gerekli." }, { status: 400 });
  }

  try {
    if (tmdbId) {
      const lookup = name ? { key: filmKey(name, year), name, year } : undefined;
      const film = await getFilmMetaByTmdbId(tmdbId, lookup);
      return Response.json({ film });
    }
    const found = await getFilmMeta({ key: filmKey(name!, year), name: name!, year });
    if (!found) return Response.json({ film: null });
    const [enriched] = await enrichFilmsWithVibe([found]);
    return Response.json({ film: enriched ?? found });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Film bilgisi alınamadı." }, { status: 500 });
  }
}
