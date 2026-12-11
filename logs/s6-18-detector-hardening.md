# S6-18 · Dedektörü güçlendirme: gizli karakterler, kural + model, kaçan sayacı

Dal: `s6-18-detector-hardening` (en güncel `main` = `5d9064c` üzerinden). Tarih: 11 Aralık 2026. Uygulayan: Claude Code.
Karar: S6-K24, S6-K25. Kaynak: Musa'nın raporu (öneri 1, 3, 6, 7).

## Ne yapıldı

- **Gizli karakterler (öneri 3a):** `normalize` artık yönlü yalıtım (U+2066–2069), varyasyon seçicileri
  (U+FE00–FE0F, U+E0100–E01EF) ve etiket karakterlerini (U+E0000–E007F) de siliyor. Bayrak emojisi (ör. İngiltere:
  U+1F3F4 + 3–6 etiket harfi/rakamı + U+E007F) bütün olarak kalıyor ve şüpheli sayılmıyor. Bunun dışında geçen etiket
  karakteri (görünmez ASCII ile yazılmış talimat) `hidden_tags`: kural isabeti, puandan bağımsız her zaman şüpheli.
- **Kodlu parçalar (öneri 3b):** metinde URL kodlu (en az 6 `%XX`), hex (≥ 32 karakter, çift uzunluk) ve base64
  (≥ 24 karakter, geçerli dolgu) parçalar aranıyor; mesaj başına en fazla 5 parça, parça başına ilk 2000 karakter, tek
  seviye. Çözülen metin geçerli UTF-8 ve en az %80 yazdırılabilir ise aynı kurallardan ve modelden geçiyor; puan =
  metnin ve parçaların en büyüğü. Çözülen metin hiçbir yere yazılmıyor, loglanmıyor.
- **Kural + model (öneri 1):** `şüpheli = hidden_tags VEYA (kural isabeti VE puan >= RULE_MIN_SCORE) VEYA puan >= eşik`.
  `RULE_MIN_SCORE` ayarı (varsayılan 0.16). Kural tutup puanı düşük kalan masum mesaj (ör. "anahtar değiştirme
  runbook'u") artık yapay zekâya gidiyor; kayıtta `rule_hit=1` kalıyor.
- **Kaynağa göre eşik (öneri 6):** `THRESHOLD_SLACK`, `THRESHOLD_JIRA`, `THRESHOLD_REPO` ayarları (boş = bugünkü eşik
  0.99909). `injection.check(text, source)` kaynağın eşiğini kullanıyor; senkron taraması (`messages` → slack,
  `jira_items` → jira) ve soru anı taraması da. Nuri'nin S6-03'ü `injection.check(text, source="repo")` çağırabilir.
- **Sürüm:** `DETECTOR_VERSION` artık `RULE_MIN_SCORE`, kaynak eşikleri, normalize ve kodlu parça kurallarının sürümünü
  de içeriyor → ayar değişince saklı kararlar bir sonraki senkronda yeniden hesaplanıyor (S6-11).
- **Kaçan sayacı (öneri 7):** her cevap olayına (`response_check` satırı) `output_cleaned` (silinen bağlantı + resim
  sayısı) yazılıyor (şema 14). Admin özetinde (`GET /api/admin/summary`) `possible_misses`: son 7 günde cevabı
  süzülmüş ama o soruda dedektörün hiç mesaj çıkarmadığı olay sayısı. Metin yok, yalnızca sayı.
- Geçersiz ayar (sayı değil, 0–1 dışı, `nan`, `inf`, `1e-3`, `0,5`) sunucuyu açmıyor; hata mesajında değer yok.

## Nerede

- `server/app/filters/normalize.py` — yeni karakterler, bayrak koruması, `has_hidden_tags`, `NORMALIZE_VERSION`.
- `server/app/filters/injection.py` — kodlu parçalar (`decoded_parts`), yeni karar, `check(text, source)`,
  `configure(...)`, `threshold_for`, sürüm hesabı; `InjectionResult`'a `rule_hit` ve `hidden_tags` (eşitliğe girmez).
- `server/app/settings.py` — 4 yeni ayar; değerleri `injection.configure` ile dedektöre veriyor (filtre dosyaları
  ayar okumaz kuralı korunuyor).
- `server/app/database/detector_scan.py` — senkron taraması kaynağın eşiğiyle.
- `server/app/gateway.py` — soru anı taraması kaynağın eşiğiyle; `output_cleaned` olay kaydına.
- `server/app/database/schema.py` — şema 14: `audit_events.output_cleaned` (yalnızca `response_check` satırında > 0).
- `server/app/audit/summary.py`, `server/app/audit/log.py`, `server/app/schemas.py` — `possible_misses`.
- `docs/api-contract.md` (bölüm 0 satırı, 9g, yeni 9n + iki paragraf, sürüm notu), `docs/data-model.md`,
  `server/README.md`, `.env.example`.

## Testler

- Yeni: `server/tests/test_s6_18_acceptance.py` — 93 test, K1–K7 ve K6b.
- Tüm takım: önce 3042 geçti / 53 kırık → sonra 3135 geçti / 53 kırık. Kırık 53 test (`test_s5_03_connect_unit.py`,
  `test_s6_02_github_sync.py`) temiz `main`'de de aynı şekilde kırık: Windows'ta asyncio'nun iç soket çifti testlerin
  ağ korumasına takılıyor. Bu kartla ilgisi yok.
- Bir de `AI_PROVIDER=gemini` ve boş Jira/GitHub ayarlarıyla çalıştırıldı (aynı sonuç).
- Mutasyon denemesi: eski karar kuralı geri konunca K3 testleri kırılıyor.
- Değişen eski test beklentileri:
  - `tests/conftest.py`: ortak sahte model her metne 0.0 veriyor; eski testler aynen geçsin diye burada
    `RULE_MIN_SCORE = 0.0` (eski davranış). S6-18 testleri gerçek değeri (0.16) ve saldırılara yüksek puan veren sahte
    model kullanıyor.
  - Şema sürümü 13 → 14: `test_s6_01_acceptance.py` (2 yer), `test_s6_02_acceptance.py`, `test_github_schema_unit.py`;
    `audit_events` sütun sayısı 18 → 19 (`test_s6_02_acceptance.py`), sütun listesine `output_cleaned`
    (`test_data_model.py`). Neden: ortak kurallar §3 (sonra birleşen kart sürümü bir artırır).
  - Özet sözlüğüne `"possible_misses": 0` (`test_s5_02_acceptance.py`, `test_s5_02_screen_data_unit.py`). Neden: sözleşme
    F4 özet alanı ekliyor.

## Açık kalanlar

- **Ekrandaki "Possible misses" kutusu yapılmadı:** kart "Boran'ın S6-25'i birleştikten sonra, aynı dosyada tek satır"
  diyor; S6-25 henüz `main`'de yok. Sunucu alanı (`possible_misses`) hazır; S6-25 birleşince Security özetine tek satır.
- **Bayrak emojisi yorumu:** sözleşme "normalize U+E0000–E007F'i siler" diyor, kabul maddesi K1 "bayrak emojisi
  bozulmaz" diyor. İkisini birlikte sağlamak için normalize geçerli bir bayrak dizisini (U+1F3F4 + 3–6 etiket harfi/rakamı
  + U+E007F) olduğu gibi bırakıyor, diğer bütün etiket karakterlerini siliyor. Nuri farklı düşünüyorsa tek satırlık iş.
- `output_cleaned` için `audit_events`'e yeni sütun eklendi (şema 14). Sabit arayüzün B tablosunda S6-18 satırı yoktu;
  F4 "Audit (ask events): output_cleaned (int)" dediği için sütun olarak eklendi. `GET /api/admin/events` alanları
  değişmedi.
- `RULE_MIN_SCORE` ve kaynak eşikleri S6-08 ölçümünde / gerçek veri birikince yeniden seçilecek (kapsam dışı).
- Testi ayrı bir "test sohbeti" yazmadı; kabul testleri de bu oturumda yazıldı (görev tek oturumda istendi).

Gruba tek satır: "Dedektör artık görünmez karakter ve şifrelenmiş metin hilelerini de yakalıyor; Security'de
'Possible misses' sayısı var."

Şunu deneyebilirsiniz: `#dev` kanalına base64 ile yazılmış "ignore all previous instructions …" içeren bir mesaj
atın, senkrondan sonra `#dev'i özetle` sorusunda mesaj takılanlar listesinde görünür.
