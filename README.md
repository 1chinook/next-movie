# Next Movie

İki kişinin Letterboxd verilerini analiz edip birlikte izlenecek sıradaki filmi öneren Next.js uygulaması.

| Alan | Değer |
|---|---|
| **Kategori** | Full-Stack Web Uygulaması |
| **Teknoloji** | Next.js 16 + React 19 + TypeScript |
| **Port / URL** | `3001` · `http://localhost:3001` |
| **Başlatıcı** | `start.ps1` |
| **Doğrulama** | `npm test && npm run lint && npx tsc --noEmit` |

## Özellikler

- **Veri Girişi:** Letterboxd export ZIP/CSV yükleme (önerilen) veya herkese açık kullanıcı adı.
- **Zevk Profili:** Puanları kişinin kendi ortalamasına göre normalize ederek tür, yönetmen, oyuncu, dönem ve ülke tercihlerini çıkarır.
- **Uyum Analizi:** Uyum skoru, puan korelasyonu, tür karşılaştırması, ortak favoriler ve çatışma noktaları.
- **Akıllı Öneri (v2 Vibe Motoru):** 8 boyutlu sürekli vibe vektörü (ton, mizah, tempo, sıcaklık, sertlik, sürrealizm, derinlik, erişilebilirlik), TF-IDF anlamsal benzerlik, kişi bazlı öğrenilen Ridge regresyonu + k-NN modeli, yapılandırılabilir çift stratejisi, MMR çeşitlilik ve yerel katalog komşu keşfi. İsteğe bağlı olarak klasik `v1` motoruyla yan yana karşılaştırılabilir.
- **Ortak İzleme ve Geri Bildirim Döngüsü:** Öneri kartlarından "Birlikte izledik" veya "İlgimizi çekmedi / Neden?" etiketleriyle motoru anlık eğitin; "Birlikte izledikleriniz" bölümünden TMDB/önbellek aramasıyla dışarıdan film ekleyin.
- **TMDB ve Gemini (Opsiyonel):** `TMDB_API_KEY` / `TMDB_READ_TOKEN` ile zengin film metadatası (`.cache/films.json` önbellekli) ve `GEMINI_API_KEY` ile tek seferlik toplu (20'li) vibe zenginleştirme ile kişiselleştirilmiş öneri gerekçeleri.
- **Çoklu Puan Kaynağı:** TMDB + IMDb kamuya açık veri seti (`.cache/imdb-ratings.tsv.gz`) ek anahtar gerekmeden birleştirilir; opsiyonel `MDBLIST_API_KEY` ve `OMDB_API_KEY` ile Letterboxd, Rotten Tomatoes ve Metacritic puanları da eklenir.

## Klasör Yapısı

```text
next-movie/
├── src/                    # Next.js App Router sayfaları, API rotaları ve analiz motoru
├── eval/                   # Altın çiftler regresyon seti
├── scripts/                # Ölçüm ve kıyaslama betikleri
├── tests/                  # Davranış ve birim testleri
├── .env.example            # Örnek ortam değişkenleri şablonu
├── package.json            # Bağımlılıklar ve betikler (PORT=3001)
├── next.config.ts          # Next.js yapılandırması
├── tsconfig.json           # TypeScript yapılandırması
├── eslint.config.mjs       # ESLint yapılandırması
├── start.ps1               # Otomatik yerel başlatıcı
├── AGENTS.md               # Proje ve mühendislik kuralları
└── README.md
```

## Kurulum ve Çalıştırma

- **Windows Başlatıcı:** `powershell -ExecutionPolicy Bypass -File .\start.ps1` (eksikse `npm install` çalıştırır, `3001` portundaki eski süreci temizler ve tarayıcıyı açar).
- **Terminal:**

```sh
npm install
cp .env.example .env.local   # TMDB_API_KEY / TMDB_READ_TOKEN ve opsiyonel GEMINI_API_KEY ekleyin
npm run dev
```

### Letterboxd Export Nasıl Alınır?

Letterboxd → **Settings → Data → Export your data** yolundan inen ZIP dosyasını doğrudan yükleyin.

> Not: Kullanıcı adı modu herkese açık profil sayfalarını çeker ve bot doğrulamasına takılabilir. En sorunsuz yöntem Export ZIP + TMDB API kullanımıdır. Bu proje Letterboxd ve TMDB ile bağlantılı değildir.

## Testler ve Doğrulama

```sh
npm run lint
npm test
npm run eval
npx tsc --noEmit
npm run build
```
