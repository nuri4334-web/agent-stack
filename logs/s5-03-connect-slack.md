# S5-03 · Connect Slack

## Ne yapıldı
- Ali "Connect Slack"e basınca Slack'in kendi izin ekranına gider, "Allow" der, uygulamaya döner ve Slack hesabı kendisine bağlanır. Admin'in komut çalıştırmasına gerek kalmaz.
- Sunucu iki uç ekledi: `GET /api/slack/connect` (Slack'e yönlendirir) ve `GET /api/slack/callback` (dönüşü karşılar). Ekran düğmesi yok (S5-06'nın işi).
- Başarıda 302 `PUBLIC_BASE_URL/?connected=slack`; her hatada 302 `PUBLIC_BASE_URL/?connect_error=KOD` (`STATE_INVALID`, `PROVIDER_REFUSED`, `WRONG_WORKSPACE`, `UNKNOWN_ACCOUNT`, `ACCOUNT_TAKEN`). Geri dönüş asla 500 vermez.
- Erişim logunda yalnızca `code` ve `state` değerleri gizlenir (Slack ve Jira geri dönüş yolları); `error=access_denied` gibi diğer parçalar kalır.
- Karar S5-K15 (Nuri): bağlama denetim kaydına yazılmaz, yeni olay adımı eklenmedi.

## Neden
Kişi kendi Slack hesabını kendisi bağlasın; başka çalışma alanının ya da başkasına bağlı hesapla bağlanamasın. Slack'in erişim anahtarı yalnızca hesabı okumak için bir kez kullanılır, hiçbir yere yazılmaz.

## Nerede
- `server/app/accounts/connect_slack.py` (yeni): bağlama mantığı, Slack çağrıları (`make_http_client()` ile; testler sahte istemciyle değiştirir).
- `server/app/main.py`: yalnızca `# --- S5-03 connect slack ---` bloğu.
- `server/app/accounts/invites.py`: erişim logu filtresi genişledi (sınıf adı aynı).
- `server/README.md`: "Connect Slack" bölümü (Slack uygulama ayarı adımları).
- `server/tests/test_s5_03_connect_unit.py` (yeni): kendi birim testlerim (32 test). Kabul testi dosyasını oluşturmadım.

## Nasıl
- Sıra: oturum yoksa `STATE_INVALID` → state doğrulama (yoksa/bozuksa/kullanılmışsa/süresi geçmişse/başkasınınsa → `STATE_INVALID`) → kullanıcı iptal ettiyse ya da kod yoksa `PROVIDER_REFUSED` → Slack'e iki çağrı (token, kimlik) → çalışma alanı kontrolü → hesap kontrolü → bağlama. İlk üç adımda Slack'e hiç gidilmez.
- Slack'ten bozuk, boş, JSON olmayan ya da `ok:false` cevap, ağ hatası ve zaman aşımı `PROVIDER_REFUSED` olur. Beklenmeyen hata da aynı şekilde olur; yalnızca hata türü loglanır (mesaj ve izleme yok).
- Bağlama tek işlemde yapılır: kişinin eski Slack bağı silinip yenisi (`link_method='self'`) yazılır. Hesap başkasındaysa ya da yarışta çakışma olursa her şey geri alınır, eski bağ korunur. Aynı hesabı yeniden bağlamak başarılıdır.
- Slack'in adresi `localhost` redirect'ini reddederse kod aynı kalır, https tünel gerekir (README'de yazıyor). Bunu Nuri'ye bildiriyorum.

## Davranış farkı
- Yeni uçlar var; mevcut uçlar ve eski testler değişmedi (eski test beklentisi değişmedi).
- Erişim logu: `/api/slack/callback` ve `/api/jira/callback` satırlarında `code=` ve `state=` değerleri `[hidden]` olur.

## Testler
- Başlangıç (main, `a6803be`): 1849 passed.
- Bitiş: 1881 passed (1849 + 32 yeni). Bozuk ortamla da (`AI_PROVIDER=gemini`, boş Jira ve Slack bağlama ayarları) 1881 passed.
- Kendi testlerim: K1–K8'i örnekleyen 32 birim testi (authorize adresi, token isteği gövdesi, bozuk Slack cevapları, ağ hataları, state sorunları, yanlış çalışma alanı/bilinmeyen/bot/başkasına bağlı hesap, eski bağın korunması, sızıntı denetimi, log filtresi). Gerçek ağa çıkan test yok (soket bağlantısı engelli).
- compileall ve `import app.main` temiz. Anahtar taraması temiz (`xoxb-`, `ATATT`, `AIza`, `-----BEGIN` yok).
- Kabul testleri (`test_s5_03_acceptance.py`) A'da; bu oturumda çalıştırılmadı.

## Açık kalanlar
- Slack `http://localhost` adresini reddederse https tünel gerekir (Nuri'nin Slack ayarı).
- Kabul testleri A tarafından dala eklenip çalıştırılacak.
- Bağlamada denetim olayı yok (karar S5-K15); ileride gerekirse ayrı görev.
