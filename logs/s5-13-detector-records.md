# S5-13 · Dedektör puanlarının ve ölçümün kaydı

## Ne yapıldı
- Her soruda kontrol edilen **her** mesaj için `detector_scores`'a bir satır: kaynak, kanal adı / proje anahtarı, puan, kural isabeti, elendi mi. Metin yok.
- Kapıdaki dedektör kancası (`SUSPICIOUS_CHECK`, adı korundu) artık `DetectorVerdict(suspicious, score, rule_hit)` döner. Puanı olmayan durum (boş metin, model çıktısı yok) `score = NULL`. Kancayı yalnızca `True/False` dönen bir fonksiyonla değiştiren eski testler aynen çalışır (puan `NULL`, kural isabeti 0).
- Dedektör hazır değilse davranış aynı: soru `SECURITY_CHECK_UNAVAILABLE` ile durur, hiç puan yazılmaz. Puanlar döngü bitince tek seferde yazılır; yarıda kalan bir dedektör hatası da puan bırakmaz.
- Puan yazma hatası soruyu bozmaz; sunucu loguna istek kimliği ve hata türüyle yazılır (metin yok).
- `python -m app.filters.detector_measure <dosya>`: çıktı JSON'u aynı; ek olarak `detector_measurements`'a bir sonuç satırı (zaman, eşik, toplam, talimat sayısı, yakalanan, normal, yanlış alarm). Dosya yolu, satır kimliği, metin saklanmaz. Satır yazılamazsa JSON yine basılır, stderr'e `measurement not saved`, çıkış kodu 1.
- `GET /api/admin/detector` (admin; kullanıcı 403, oturumsuz 401): `status` (`ready` / `unavailable`, modeli yüklemeye çalışmadan, `injection.is_warm()`), `threshold` (0.5), `last_measurement` (yoksa `null`), `recent` (son 50 puan satırı, en yeni önce).

## Nerede
- `server/app/database/detector_records.py` (yeni): yazma/okuma.
- `server/app/gateway.py`: yalnızca sanitization adımındaki dedektör çağrısı + `_write_detector_scores`.
- `server/app/filters/detector_measure.py`: sonuç satırı.
- `server/app/filters/injection.py`: modeli yüklemeyen `is_warm()` (3 satır).
- `server/app/main.py`: yalnızca `# --- S5-13 detector ---` bloğu.
- `server/tests/test_s5_13_acceptance.py` (yeni, 19 test).

## Testler
- K1–K7'nin her biri için en az bir test.
- Değişen eski test beklentileri:
  - `tests/test_filters_skeleton.py`: `detector_measure.py` "filtre dosyası veritabanına dokunmaz" kuralından muaf (kart bu komutun veritabanına yazmasını istiyor; o bir kural dosyası değil, komut).
  - `acceptance/test_sprint4_acceptance.py::test_s4_06_k1_k4_counts_ids_and_never_text`: komut artık sonuç satırı yazdığı için test geçici bir veritabanı kullanıyor (önce gerçek `agentstack.db`'ye yazmaya çalışıyordu; testler gerçek veritabanına gitmez). Çıktı beklentisi aynı.

## Nuri'ye sorulacaklar
- Puan yazma hatası şu an yalnızca sunucu loguna yazılıyor. Kart "olay kaydına kod ile" diyor ama sabit arayüzde bunun için bir kod yok ve geçen bir adıma kod yazılamıyor. Öneri: yeni kod `DETECTOR_SCORES_NOT_SAVED` (sanitization satırında, adım geçmiş sayılarak) ya da yalnızca log. Hangisi?
- Puan satırları için silme kuralı yok (metin yok). Bir süre sonra silinsin mi (ör. `masked_texts` ile aynı süre)?
