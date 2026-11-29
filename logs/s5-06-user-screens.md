# S5-06: Kullanıcı ekranları — giriş, davet, bağlan, sohbet (Slack + Jira)

Dal: `s5-06-user-screens` (başlangıç: `main` = `8dd817e`).

## Ne yapıldı
- **Giriş (`web/src/pages/Login.jsx`):** Sol panelde Slack + Jira kapsamı eklendi (`"Answers come only from channels and projects you can see."`).
- **Davet (`web/src/pages/Invite.jsx`, `web/src/api.js`):**
  - `/invite/<token>` sayfası giriş düzeninde tamamlandı: `GET /api/invites/{token}` → `"Welcome, <name>"` + iki şifre kutusu + `"at least 12 characters"` kuralı → `"Create account"` (`POST /api/invites/{token}/accept` → `204` sonrası doğrudan sohbet `/`).
  - Eşleşmeyen şifreler istemci tarafında engellenir (istek gitmez); `422 WEAK_PASSWORD` sunucu mesajı kutunun altında gösterilir ve form/link kullanılabilir kalır; `404 INVITE_INVALID` için `"This invite link is not valid. Ask your admin for a new one."` gösterilir.
  - Güvenlik (K2): Davet token'ı ekranda (DOM), konsolda, istek gövdesinde veya `localStorage`/`sessionStorage`'da hiç yer almaz; yalnızca API yolunda kullanılır.
- **Bağlan kartları ve dönüş kodları (`web/src/components/ConnectCard.jsx`, `web/src/connectErrors.js`, `web/src/components/TopBar.jsx`):**
  - Slack veya Jira bağlı değilken sohbetin üstünde tam sayfa `/api/slack/connect` ve `/api/jira/connect` kartları görünür; her ikisi de bağlıyken gizlenir.
  - `?connected=slack|jira` yeşil başarı bandı, `?connect_error=CODE` altı kodun tamamı için (`STATE_INVALID`, `WRONG_WORKSPACE`, `UNKNOWN_ACCOUNT`, `ACCOUNT_TAKEN`, `PROVIDER_REFUSED`, `CONNECT_NOT_CONFIGURED`) sade açıklama gösterir ve `history.replaceState` ile adres çubuğunu temizler.
  - `TopBar` kişi rozetine `Slack ✓` / `Jira ✓` bağlantı işaretleri eklendi.
- **Sohbet: `#` ve `@` hedef seçicisi, K3c, adım çizgisi, karışık kaynaklar, `needs_target` (`web/src/pages/Chat.jsx`, `web/src/components/TargetPicker.jsx`, `web/src/targets.js`, `web/src/steps.js`):**
  - Başlık `"Ask about your team's Slack and Jira"` olarak güncellendi; boş halde 7 koruma kartı (`HowItWorks`) korunur.
  - `#` (`GET /api/channels`) ve `@` (`GET /api/jira/projects`) seçicileri yalnızca sunucunun döndürdüğü adları gösterir; boşsa uygun boş durum mesajı verir.
  - Karar K3c: `@d` büyük/küçük harf duyarsız süzer (`@DEV`), seçilince büyük harfle `@DEV ` eklenir; listedeki büyük harfli `@DEV` mavi, küçük harfli `@dev` veya listede olmayan `@OPS` kırmızı; e-postalar ve `<@U...>` anımları düz metin kalır.
  - `stepsFromResponse(response, error)` saf fonksiyonu 8 durumun tamamını (`ok`, kısmi eleme, hepsi elendi, soruda sır, `no_access`, `needs_target`, `503 SECURITY_CHECK_UNAVAILABLE`, `502`/`504`) üretir.
  - Karışık Slack/Jira kaynaklarında tür yalnızca `source` alanından belirlenir (Slack `#dev`, Jira `DEV-12` rozeti + yazar + zaman).
  - `needs_target` cevabı hata değil nötr bilgi kartı olarak gösterilir; `#kanal` ve `@PROJE` çiplerine tıklayınca kutuya doğru eklenir.
  - Tüm cevap, kaynak ve davet metinleri düz metin olarak basılır (`dangerouslySetInnerHTML` hiç yok); admin olmayan kullanıcıda `request_id` gizlenir.

## Neden
Kullanıcıların kendi şifrelerini davet linkiyle belirleyip Slack ve Jira hesaplarını bağlayabilmesi, tek sohbet ekranından hem `#kanal` hem `@PROJE` hedefleriyle güvenli soru sorabilmesi için.

## Nerede
- Yeni: `web/src/connectErrors.js`, `web/src/targets.js`, `web/src/steps.js`, `web/src/components/ConnectCard.jsx`, `web/src/components/TargetPicker.jsx`, `web/tests/s5_06.test.js`
- Değişen: `web/src/api.js`, `web/src/router.js`, `web/src/explain.js`, `web/src/components/StepTrack.jsx`, `web/src/components/TopBar.jsx`, `web/src/pages/Login.jsx`, `web/src/pages/Invite.jsx`, `web/src/pages/Chat.jsx`, `web/src/App.jsx` (150 satır < 200), `web/src/index.css`, `web/src/preview-fixtures.js`, `web/src/preview.jsx`
- Değişmeyen: `web/package.json`, `web/package-lock.json`, `server/`

## Testler
- Baseline (`8dd817e`, `web/`): 106 geçti, 0 başarısız.
- Sonra (`web/`): **125 geçti** (+19 S5-06 kabul testi: K1–K10), 0 başarısız.
- `npm run lint`: temiz (0 hata, 0 uyarı).
- `npm run build`: temiz (`vite build`, 52 modül).
- Anahtar taraması (`xoxb-`, `ATATT`, `AIza`, `-----BEGIN`): temiz.
- Var olan hiçbir testin beklentisi değişmedi (106/106 olduğu gibi yeşil).

## Açık kalanlar
- Gerçek sunucu uçtan uca denemesi S5-03 (`Connect Slack`), S5-04 (`needs_target` / kanal kuralları), S5-09 (`@KEY` & `/api/jira/projects`) ve S5-10 (`Connect Jira`) dalları `main`'e birleştiğinde tekrarlanacaktır; şu an sözleşme v6'ya göre mock/preview ve kabul testleriyle doğrulanmıştır.
