# S5-07: Security ekranları (admin)

Dal: `s5-07-security-screens` (başlangıç: `main` = `5aa73b1`).

## Ne yapıldı
- **Tüm admin Security ekranları API sözleşmesi v6 uçlarına hizalandı (`web/src/api.js`, `web/src/pages/security/*.jsx`, `web/src/pages/Security.jsx`):**
  - Eski taslak admin URL'leri (`/api/admin/channels`, `/api/admin/accounts`, `/api/admin/slack-sync`, `/api/admin/requests/{id}/detector`) kaldırıldı; gerçek v6 uçları (`GET /api/admin/summary`, `GET /api/admin/requests/{id}`, `GET /api/admin/ai-calls`, `GET /api/admin/sessions`, `GET /api/admin/flagged`, `GET /api/admin/detector`, `GET /api/admin/sources`, `POST /api/admin/sync`, `GET /api/admin/people`, `POST /api/admin/invites`, `POST /api/admin/people/{username}/deactivate|activate`) bağlandı.
  - **Overview (`Overview.jsx`):** Sayılar sunucudan (`/api/admin/summary?hours=24`) alındığı gibi gösterilir; yükleme ve hata durumları ayrıdır (hata = `ErrorBox`, sahte `0` yok). Altta AI calls, Hidden instruction detector ve Last sync özet kartları, tıklanabilir KPI filtreleri ve 7 baloncuk hover tooltip'leri korunur.
  - **Activity log & Stopped requests (`Security.jsx`, `StoppedRequests.jsx`):** Tüm olaylar tablo, açılır 7 adım açıklaması + `"Open the full request page"`; `Stopped requests` sekmesi korunur.
  - **Request page (`RequestPage.jsx`):** `/security/requests/<id>` yalnızca `GET /api/admin/requests/{id}` ile çalışır: adım kartları ve süre grafiği, AI call + istek bazlı token grafiği, v6 `detector_scores` (`ScoreBar` + `removed`/`rule_hit`), `"What the AI saw"` (düz metin + sarı vurgulanan elenenler), yükleme ve 404 durumları.
  - **AI calls & tokens (`AiUsage.jsx`):** Sunucu `totals` + `calls` (`username`, Slack `#kanal` / Jira `KEY` `targets`), toplam/bugün/çağrı/gün grafikleri, her satırdan istek sayfasına `Inspect`.
  - **Flagged messages (`FlaggedMessages.jsx`):** Üstte `"Secrets are always shown hidden. The real values are never stored."`; 4 filtre (**Removed by detector**, **Secrets hidden in messages**, **Secrets in questions**, **Sent to the AI**); her kartta kaynak (Slack/Jira), kanal/proje, yazar, zaman, neden (`ScoreBar` / `"matched a rule"` / maskelenen türler) ve HTML escape edilmiş düz metin.
  - **Detector (`Detector.jsx`):** `status: "ready"|"unavailable"`, `last_measurement` halkaları (`null` iken `"Not measured yet."`), `recent` `ScoreBar` listesi + `"Inspect"`.
  - **Channels & projects (`ChannelsProjects.jsx`):** Slack kanalları + Jira projeleri (`GET /api/admin/sources`). `member_names` yalnızca `status === 'allowed'` için gösterilir; `excluded` ve `blocked` öğelerde üye adı asla basılmaz; yasaklı kanal/projeler ad olmadan tek özet kartta (`"N blocked channels · never read"` / `"N blocked projects · never read"`).
  - **People & sessions (`PeopleSessions.jsx`):** Hesaplar (`Admin`/`User`, `Active`/`Inactive`, `Slack linked`, `Jira linked`, `Invite pending`), **"Invite person"** modalı (`invite_url` + `"Copy link"` yalnızca oluşturma penceresinde; kapanınca/liste yenilenince silinir, storage'a yazılmaz), **Deactivate/Activate** (onay penceresi; admin'in kendi satırında düğme yok; `409 SELF_DEACTIVATE` gösterilir) ve `"Signed in now"` kalan süre çubukları.
  - **Sync (`SyncPage.jsx`):** Slack ve Jira ayrı kartlarda son sync sonucu (`"3 channels synced, 1 failed"` / `"2 projects synced"`), `"Every 5 minutes"`, çalışırken kilitli `"Sync now"` düğmesi, `409 SYNC_RUNNING` → `"A sync is already running"`, Jira ayarsızken `"Jira is not connected yet"`.
  - **Admin olmayan erişim koruması (K9):** `TopBar`'da Security sekmesi gizli; doğrudan `/security/...` adresine girilince yalnızca `"Admins only."` gösterilir.
  - **Olay → cümle çevirisi (K3):** Tüm v5 + v6 reason code'ları (`NO_TARGET`, `NO_JIRA_ACCOUNT`, `PROJECT_NOT_ALLOWED`, `NOT_PROJECT_MEMBER`, `NO_JIRA_DATA` dâhil) ve bilinmeyen kod için `"stopped (unknown reason)"` eklendi.

## Neden
Admin'in tüm güvenlik, kaynak, kişi/davet, oturum, dedektör, yapay zekâ ve senkronizasyon verilerini gerçek v6 sunucu uçlarıyla eksiksiz ve güvenli biçimde yönetebilmesi için.

## Nerede
- Yeni: `web/src/pages/security/` (`shared.jsx`, `Overview.jsx`, `StoppedRequests.jsx`, `RequestPage.jsx`, `AiUsage.jsx`, `FlaggedMessages.jsx`, `Detector.jsx`, `ChannelsProjects.jsx`, `PeopleSessions.jsx`, `SyncPage.jsx`), `web/tests/s5_07.test.js`
- Değişen: `web/src/api.js`, `web/src/explain.js`, `web/src/format.js`, `web/src/AdminViews.jsx`, `web/src/components/SideNav.jsx`, `web/src/pages/Security.jsx`, `web/src/useMotion.js`, `web/src/theme.css`, `web/src/index.css`, `web/src/preview-fixtures.js`, `web/src/preview.jsx`
- Değişmeyen: `web/package.json`, `web/package-lock.json`, `web/src/App.jsx` (150 satır < 200), `server/`

## Testler
- Baseline (`5aa73b1`, `web/`): 125 geçti, 0 başarısız.
- Sonra (`web/`): **149 geçti** (+24 S5-07 kabul testi: K1–K10), 0 başarısız.
- `npm run lint`: temiz (0 hata, 0 uyarı).
- `npm run build`: temiz (`vite build`, 62 modül).
- Anahtar taraması (`xoxb-`, `ATATT`, `AIza`, `-----BEGIN`): temiz.
- Var olan hiçbir testin beklentisi değişmedi (125/125 olduğu gibi yeşil).

## Açık kalanlar
- Yok; tüm v6 admin sunucu uçları `main`'de mevcuttur ve canlı sunucuyla doğrudan uyumludur.
