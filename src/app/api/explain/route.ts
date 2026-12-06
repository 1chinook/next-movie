import { requestGeminiJson } from "@/lib/gemini";

export const maxDuration = 60;

interface ExplainBody {
  names: [string, string];
  profiles: [string, string];
  compatibility: string;
  films: { key: string; name: string; year?: number; directors: string[]; genres: string[]; reasons: string[]; warnings: string[] }[];
}

/** Gemini anahtarı tanımlı mı? (Arayüz butonu göstermek için) */
export async function GET() {
  return Response.json({ enabled: Boolean(process.env.GEMINI_API_KEY) });
}

export async function POST(request: Request) {
  if (!process.env.GEMINI_API_KEY) {
    return Response.json({ error: "GEMINI_API_KEY tanımlı değil (.env.local)." }, { status: 400 });
  }

  const body = (await request.json().catch(() => null)) as ExplainBody | null;
  if (!body?.films?.length) return Response.json({ error: "Film listesi boş." }, { status: 400 });

  const [a, b] = body.names;
  const prompt = `Sen sıcak, esprili ama isabetli bir film küratörüsün. ${a} ve ${b} birlikte film izleyecek.
Aşağıda ikisinin Letterboxd verilerinden çıkarılmış zevk profilleri ve algoritmanın seçtiği aday filmler var.

PROFİLLER:
- ${body.profiles[0]}
- ${body.profiles[1]}

UYUM: ${body.compatibility}

ADAYLAR (algoritmanın sırasıyla):
${body.films
  .map(
    (f, i) =>
      `${i + 1}. [${f.key}] ${f.name} (${f.year ?? "?"}) — yön: ${f.directors.join(", ") || "?"}; türler: ${f.genres.join(", ") || "?"}; sinyaller: ${f.reasons.join(" | ")}${f.warnings.length ? `; riskler: ${f.warnings.join(" | ")}` : ""}`,
  )
  .join("\n")}

Görevler:
1. Her aday için Türkçe, 2-3 cümlelik, ikisine de hitap eden kişisel bir gerekçe yaz. Profil bilgilerine (sevdikleri yönetmen/tür/favori filmler) somut atıf yap. Uydurma bilgi verme.
2. Bu gece için tek bir "pick" seç (key).
3. Bir cümlelik genel yorum yaz (ikilinin film zevki uyumu hakkında).

Sadece şu JSON'u döndür:
{"pick": "<key>", "summary": "<metin>", "items": [{"key": "<key>", "text": "<gerekçe>"}]}`;

  const preferred = process.env.GEMINI_MODEL || "gemini-flash-latest";
  const result = await requestGeminiJson({
    prompt,
    models: [...new Set([preferred, "gemini-3.5-flash-lite", "gemini-flash-latest"])],
    temperature: 0.8,
    timeoutMs: 25_000,
  });

  if (!result.ok) {
    return Response.json({ error: result.error }, { status: 502 });
  }
  return Response.json(result.data);
}
