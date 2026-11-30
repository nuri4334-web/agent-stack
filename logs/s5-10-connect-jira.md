# S5-10 · Connect Jira

## Ne yapıldı
- Kişi "Connect Jira"ye basınca Atlassian'ın izin ekranına gider (`read:me`), "Accept" der, geri döner ve Jira hesabı kendisine bağlanır (`link_method='self'`).
- İki uç: `GET /api/jira/connect` (oturum yoksa 401, ayar eksikse 503 `CONNECT_NOT_CONFIGURED`, yoksa 302 → `https://auth.atlassian.com/authorize?audience=api.atlassian.com&scope=read:me&prompt=consent&…`) ve `GET /api/jira/callback` (her zaman 302: `?connected=jira` ya da `?connect_error=KOD`).
- Hata kodları: `STATE_INVALID` (oturum yok, state bilinmiyor/kullanılmış/süresi geçmiş/başkasının/Slack'in), `PROVIDER_REFUSED` (iptal, kod yok, token ya da `/me` hatası, ağ hatası), `UNKNOWN_ACCOUNT` (hesap `jira_users`'ta yok), `ACCOUNT_TAKEN` (hesap başkasına bağlı). Geri dönüş asla 500 vermez.
- Atlassian'ın erişim (ve yenileme) token'ı yalnızca `/me` okumak için bir kez kullanılır; saklanmaz, loglanmaz, cevaba girmez.
- Kişinin eski Jira bağı yenisiyle değişir; Slack bağına dokunulmaz.
- Admin yedeği: `python -m app.accounts link-jira --username … --account-id …` (`link_method='admin'`; bilinmeyen ya da başkasına bağlı hesap → exit 2).
- `server/README.md`'ye "Connect Jira (S5-10)" bölümü: Atlassian uygulama ayarı adımları.

## Nerede
- `server/app/accounts/connect_jira.py` (yeni).
- `server/app/main.py`: yalnızca `# --- S5-10 connect jira ---` bloğu.
- `server/app/accounts/commands.py`: `link-jira` komutu (kart madde 4).
- `server/README.md`.
- `server/tests/test_s5_10_acceptance.py` (yeni, 28 test).

## Testler
- K1–K8'in her biri için en az bir test; sahte Atlassian (`httpx.MockTransport`), gerçek ağa çıkış engelli.
- Ağ engeli yalnızca yerel olmayan adresleri keser: Windows'ta test istemcisinin olay döngüsü yerel bir soket çifti açıyor.

## Açık kalanlar
- Uç adresleri ve parametreler Atlassian'ın 3LO belgesine göre: token isteği JSON gövdeyle `POST https://auth.atlassian.com/oauth/token`, hesap kimliği `GET https://api.atlassian.com/me` → `account_id`. Gerçek uygulamayla ilk denemede doğrulanmalı.
- Bağlama denetim kaydına yazılmaz (S5-03 ile aynı, karar S5-K15).
- `test_s5_03_connect_unit.py` bu Windows makinesinde **main'de de** 29 testte kırılıyor (ağ engeli yerel soket çiftini de kesiyor). S5-10'la ilgisi yok; S5-03 sahibine iletilmeli (çözüm: bu dosyadaki gibi yerel adreslere izin vermek).
