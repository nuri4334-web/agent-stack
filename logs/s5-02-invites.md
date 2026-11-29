# S5-02: Davet linki, kişi yönetimi, Security uçları

Dal: `s5-02-invites` (başlangıç: `main` = `8fd1a13`).

## Ne yapıldı
- **Davet:** admin kullanıcı adı ve ad verir, 72 saat (en çok `INVITE_TTL_HOURS`) geçerli, tek kullanımlık bir link alır. Kişi linkte adını görür, şifre koyar, doğrudan içeri girer.
- **Kişi yönetimi:** kişi listesi (şifre, Slack/Jira bağı, bekleyen davet), kapatma ve açma. Admin kendini kapatamaz.
- **Özet kartları:** son 1–168 saatin sayıları (soru, cevap, red, hedef sor, maskelenen, elenen, alarm, hata).
- **Security ekranı uçları:** tek istek sayfası, yapay zekâ çağrıları ve token toplamları, açık oturumlar, işaretlenen mesajlar (elenen, sync'te sırrı gizlenen, soruda sır yakalanan). Hepsi yalnızca gizlenmiş metin.
- **Komut:** `python -m app.accounts invite --username … --name …` linki ekrana yazar (sunucu kapalıyken de çalışır). Davet sahibi: en küçük id'li aktif admin; admin yoksa "create an admin first", çıkış kodu 2, hiçbir şey yazılmaz.
- **Eşzamanlılık düzeltmesi:** iki paralel istekte "database is locked" ile 500 alınıyordu.
- **Sözleşme:** kapalı ve şifresiz kişiye davet → `409 PERSON_INACTIVE` (Nuri kararı N1-b); C9 cevap şekilleri `docs/api-contract.md` 9h'ye eklendi.

## Neden
Şifreyi admin seçmesin, kişi kendi koysun. Admin panelin ihtiyacı olan sayılar ve ayrıntılar sunucuda hazır olsun (ekranlar S5-06/S5-07).

## Nerede
- Yeni: `server/app/accounts/invites.py`, `server/app/audit/summary.py`, `server/app/audit/screen_data.py`
- Değişen: `server/app/main.py` (yalnızca S5-02 bloğu), `server/app/schemas.py` (sona S5-02 bölümü), `server/app/database/schema.py` (yalnızca `create_tables`), `server/app/accounts/commands.py`, `server/app/audit/rules.py` (+`parse_bounded_int`), `server/app/audit/log.py` (+`list_request_events`; `list_events` aynı), `server/README.md`, `docs/api-contract.md`
- Yeni testler: `tests/test_s5_02_invites_unit.py`, `test_s5_02_screen_data_unit.py`, `test_s5_02_schema_concurrency.py`. Kabul test dosyası (`test_s5_02_acceptance.py`) eklenmedi.

## Nasıl
- Token `secrets.token_urlsafe(32)`; veritabanında yalnızca sha256. Link yalnızca oluşturma cevabında ve komut çıktısında görünür.
- `accept` sırası: sınır → token geçerli mi → şifre kuralları → tek `BEGIN IMMEDIATE` işleminde `used_at` (`used_at IS NULL` koşuluyla) + şifre özeti → oturum → `login` olayı. Zayıf şifre daveti harcamaz. Kişi satırı da `password_hash IS NULL AND is_active = 1` koşuluyla güncellenir; yoksa 404.
- Bilinmeyen, kullanılmış, süresi geçmiş, bozuk biçimli, kapalı kişiye ait ve artık şifresi olan kişiye ait davet aynı 404 `INVITE_INVALID` gövdesini alır; hash her durumda hesaplanır.
- Sınır: IP başına 15 dakikada en çok 20 istek; okuma ve kabul ayrı sayaç; 21. istek 429 `TOO_MANY_REQUESTS` (+`Retry-After`). `reset_invite_attempts()` sayacı boşaltır.
- Yeni davet eski kullanılmamış davetlerin `expires_at`'ini şimdiye çeker (satır silinmez) ve yeni adı kaydeder.
- Erişim logu: `uvicorn.access`'e filtre; satır yazılır, `/api/invites/<token>` içindeki token `[hidden]` olur.
- Özet: istekler `request_id` ile gruplanır, yalnızca 7 soru adımı sayılır; tanımlar planla aynı (N2-a).
- `create_tables`: sürüm zaten 9 ise hiçbir şey yazmadan döner; ilk kurulum `BEGIN IMMEDIATE` ile.
- `flagged`: `secret_masked` metni saklandığı gibi (N5-b); üç türün hepsi çıkışta sır filtresinden bir kez daha geçer. `question_secret` metni, saklanan metinden yalnızca soru kısmıdır (ilk `\n\nRelevant messages:\n` ayracına kadar). Kapalı (blocked) kanal ve projeler listelenmez.

## Davranış farkı
- Her istekte tablo kurulumu artık yazma kilidi almıyor (sürüm güncelse). Davranış aynı, yarış hatası yok.
- Yeni uçlar ve yeni hata kodu `PERSON_INACTIVE`. Var olan hiçbir testin beklentisi değişmedi.

## Testler
- Baseline (dal açılışında, `8fd1a13`): 1749 geçti.
- Sonra: **1776 geçti** (+27 yeni test), 0 başarısız. Aynı sayı bozuk ortamla da yeşil (`AI_PROVIDER=gemini`, boş Jira ayarları).
- compileall (`app tests acceptance`) temiz, `import app.main` tamam.
- Anahtar taraması (`xoxb-`, `ATATT`, `AIza`, `-----BEGIN`) diff'te temiz.
- Not: bu ortamda Python 3.13 vardı (proje 3.12); venv repo dışında kuruldu, yeni bağımlılık yok.
- A'nın kabul testleri (K1–K18) bu oturumda çalıştırılmadı; dosya açılmadı. Birleştirmeden önce dala eklenip çalıştırılmalı.

## Açık kalanlar
- Jira hedefleri `ai-calls.targets` içinde S5-13 detektör skorlarını yazana kadar boş kalır (`audit_events` yalnızca Slack kanalını tutar).
- `removed` öğelerindeki `score`/`rule_hit` eşleşmesi sıra ile yapılır; S5-13 satır düzeni farklıysa gözden geçirilmeli.
- Oturum yazılamazsa (çok düşük ihtimal) davet harcanmış ve şifre yazılmış kalır; kişi şifresiyle girer.
- Davet bekleyen kişi için `last_seen` gibi ek bilgi yok; ekran ihtiyacı çıkarsa S5-06'da bakılır.
