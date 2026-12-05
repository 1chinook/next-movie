# next-movie · Proje durumu

| Alan | Değer |
| --- | --- |
| Aşama | Yerel kullanım |
| Son doğrulama | 23 davranış testi, lint, tip kontrolü ve next typegen geçti. |
| Sıradaki kilometre taşı | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| Kaynak | ../README.md |

## Çalışma günlüğü

| Tarih | Yapılan iş | Doğrulama | Kalan |
| --- | --- | --- | --- |
| 2026-11-27 | İçe aktarma ve sıralama davranışını test et | ZIP birleştirme, bozuk CSV ve sıralama testleri geçer. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-11-27 | Projeye özel takip kaydı ve yol haritası oluşturuldu. | Proje notları, ajan talimatları ve Excel oluşturma akışı kontrol edildi. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-11-29 | Tarayıcı eklentisinin `<html>` özniteliğinden kaynaklanan hydration uyarısı ("1 Issue") için `src/app/layout.tsx` kök öğelerine `suppressHydrationWarning` eklendi. | `npm run lint`, `npx tsc --noEmit` ve `npm test` (3 test) geçti. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-11-29 | Analiz, uyum, keşif ve öneri motoru geliştirildi (`analysis.ts`, `exportImport.ts`, `tmdb.ts`, `letterboxd.ts`, `discover/route.ts`, `page.tsx`, `Results.tsx`). | `npm test` (10/10), `npm run lint`, `npx tsc --noEmit` ve `npx next typegen` geçti; `npm run build` `globals.css` Turbopack loader ortam hatasıyla başarısız oldu. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-11-29 | Arka planda yönetmen kör noktası ve kült/klasik sinema keşif motoru eklendi (`tmdb.ts`, `letterboxd.ts`, `discover/route.ts`, `analysis.ts`); önyüz değiştirilmedi. | `npm test` (13/13), `npm run lint`, `npx tsc --noEmit` ve `npx next typegen` geçti. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-11-29 | Keşif ve puanlama eşikleri daha bilinir/erişilebilir filmlere ve kült klasiklere odaklanacak şekilde ayarlandı (`tmdb.ts`, `analysis.ts`). | `npm test` (14/14), `npm run lint`, `npx tsc --noEmit` ve `npx next typegen` geçti. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-12-01 | Popülerlik, ruh hâli, Bayesian puan, keşif, puanlama tavanı, sıralama ve filtre kriterleri gerçek TMDB dağılımına göre kalibre edildi. | `npm test` (16/16), `npm run lint`, `npx tsc --noEmit` ve `npx next typegen` geçti. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-12-05 | Birlikte izlenip yüksek puan verilen filmlerin (`sharedLove`) profili, keşif tohumlarını ve canlı öneri yenilemesini yönlendirmesi eklendi; arka plan öneri ve keşif motoru EEAAO tarzı yaratıcı yüksek konsept + absürt/duygusal çizgiye ayarlandı (`types.ts`, `history.ts`, `moviePreferences.ts`, `tmdb.ts`, `letterboxd.ts`, `analysis.ts`, `page.tsx`). | `npm test` (20/20), `npm run lint`, `npx tsc --noEmit` ve `npx next typegen` geçti. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-12-05 | Çoklu kaynak film puanlaması eklendi (`ratings.ts`, `externalRatings.ts`, `types.ts`, `tmdb.ts`, `letterboxd.ts`, `recommendationOrder.ts`, `analysis.ts`, `Results.tsx`): TMDB + anahtarsız IMDb resmi veri seti (`.cache/imdb-ratings.tsv.gz`) + opsiyonel MDBList/OMDb puanları ağırlıklı ortak puanda birleştirildi ve kartlarda kaynak rozetleri gösterildi. | `npm test` (23/23), `npm run lint`, `npx tsc --noEmit` ve `npx next typegen` geçti. | Letterboxd kullanıcı adı akışının örnek sayfalarla doğrulanması |
| 2026-12-05 | İlgisiz Muhteşem Yüzyıl Kahoot dosyaları (`generate_kahoot_xlsx.py`, `muhtesem_yuzyil_kahoot.xlsx`, `gorsel_rehberi.md`, `gorseller/`), `.next` derleme önbelleği, `tsconfig.tsbuildinfo` ve kopya `.agents/skills` silindi; `.agents/skills.json` eklendi. `.cache/` korundu. | `npx next typegen`, `npx tsc --noEmit` ve `npm test` (23/23) geçti. | IS-015. |
| 2026-12-05 | Başlangıç ve arayüz performansı optimize edildi (`start.ps1`: doğrudan `node next dev -p 3001 -H 127.0.0.1` başlatma, TCP hazır beklemesiyle 1.5s HTTP zaman aşımı döngüsü kaldırıldı; `Results.tsx`: `useMemo`, `React.memo`, tek geçişli sayaçlar, modül seviyesi `Intl.DisplayNames`/Map ve `decoding="async"`). | `npx tsc --noEmit`, `npm run lint`, `npm test` (23/23) ve `start.ps1` AST ayrıştırma geçti. | IS-015. |

Her teslimde günlüğün sonuna bir satır ekle. Durum ve kilometre taşı değiştiğinde üst tablodaki ilgili satırı güncelle. Excel bu kayıtlardan üretilir.
