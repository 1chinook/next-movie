import { discoverFilms } from "@/lib/letterboxd";
import { hasTmdbConfig, type DiscoverDirector, type DiscoverSeed } from "@/lib/tmdb";

export const maxDuration = 90;

interface DiscoverBody {
  seeds?: DiscoverSeed[];
  directors?: DiscoverDirector[];
  languages?: string[];
  genreIds?: number[];
  excludeGenreIds?: number[];
  genrePairs?: [number, number][];
  excludeKeys?: string[];
  excludeTmdbIds?: number[];
  lovedKeys?: string[];
  dislikedKeys?: string[];
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as DiscoverBody | null;
  if (!body) return Response.json({ error: "Geçersiz keşif isteği." }, { status: 400 });
  const tmdbEnabled = hasTmdbConfig();

  try {
    const res = await discoverFilms({
      seeds: body.seeds ?? [],
      directors: body.directors,
      languages: body.languages,
      genreIds: body.genreIds ?? [],
      excludeGenreIds: body.excludeGenreIds,
      genrePairs: body.genrePairs,
      excludeKeys: body.excludeKeys ?? [],
      excludeTmdbIds: body.excludeTmdbIds ?? [],
      lovedKeys: body.lovedKeys,
      dislikedKeys: body.dislikedKeys,
      limit: 84,
    });
    return Response.json({ ...res, enabled: tmdbEnabled || res.films.length > 0 });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "Keşif başarısız" }, { status: 500 });
  }
}
