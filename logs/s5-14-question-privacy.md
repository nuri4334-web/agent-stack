# S5-14 · Normal soru saklanmaz, riskli soru saklanır

## Plan (kısa; plan onayı beklenmeden uygulandı)
1. `ask_ai` içinde yapay zekâya giden metin aynen kalır; yalnızca kayıt tablosuna (`masked_texts`) yazılan metin seçilir.
2. Riskli = en az bir mesaj elendi (`security.suspicious > 0`) ya da soruda sır yakalandı (`security.alarm`). Soru metnine bakılmaz.
3. Riskli değilse kayda `User question: [NOT STORED]` + aynı mesaj bloğu yazılır. İşaret tek sabitte: `NOT_STORED_MARK`.
4. Belgeler: `docs/data-model.md` bölüm 10'a bir paragraf, `docs/api-contract.md`'de istek ayrıntısının `masked_text` açıklamasına bir cümle.
5. Şema, ekran kodu, eski testler değişmez. Log satırı eklenmez.

## Ne yapıldı
Admin artık normal bir soruda kullanıcının ne sorduğunu görmüyor: kayıtta soru satırı `User question: [NOT STORED]` oluyor,
yapay zekâya giden maskeli mesajlar yine görünüyor. Gizli talimat elenen ya da sorusunda şifre yakalanan (riskli) sorular
bugünkü gibi maskeli sorusuyla saklanıyor. Kullanıcının gördüğü cevap değişmedi; yapay zekâ maskeli soruyu yine alıyor.

## Neden
Karar S5-K19 (2 Aralık, Nuri): admin'in normal soruları okumasına gerek yok; Security ekranları riskli sorular için.

## Nerede
- `server/app/gateway.py` — `NOT_STORED_MARK`, `_is_risky`, `_stored_text`; `ask_ai` kayda `_stored_text(...)` yazıyor.
- `docs/data-model.md` — bölüm 10: ne saklanır, ne saklanmaz, neden.
- `docs/api-contract.md` — istek ayrıntısındaki `masked_text` açıklamasına bir cümle.
- `server/tests/test_s5_14_stored_text.py` — kendi birim testlerim (kabul testi dosyası değil).

## Nasıl
Mesaj bloğu bir kez kuruluyor; yapay zekâya `User question: <maskeli soru>` + blok gidiyor. Kayda yazılacak metin
yalnızca `c.security.suspicious` ve `c.security.alarm`'a göre seçiliyor. Riskli değilse soru yerine sabit işaret konuyor,
blok birebir aynı kalıyor. Kayıt yazılamazsa istek eskisi gibi duruyor (yapay zekâ çağrılmıyor).

## Davranış farkı
- Normal soru: `masked_texts`'te soru yok, yerinde `[NOT STORED]`. "Sent to the AI" ve soru sayfası bunu gösterir.
- Riskli soru (mesaj elendi ya da soruda sır): değişmedi.
- Reddedilen ve `NO_MESSAGES` sorular: eskisi gibi hiçbir şey saklanmıyor.
- Eski kayıtlar değiştirilmedi.

## Testler
- `compileall` temiz, `import app.main` çalışıyor.
- `pytest -q`: önce 2108, sonra 2117 geçti (yeni 9 birim testi). `AI_PROVIDER=gemini` ve boş Jira ayarlarıyla da 2117 geçti.
- Yeni birim testleri, değişiklik geri alınınca 9'dan 8'i kırılıyor (doğru nedenle).
- Eski testlerin hiçbirinin beklentisi değişmedi.
- Anahtar taraması (`xoxb-`, `ATATT`, `AIza`, `-----BEGIN`): temiz.
- Kabul testleri (`test_s5_14_acceptance.py`) bu dalda yok; A ekleyecek.

## Nuri'ye sorulacaklar
Yok. Kart her şeyi tanımlıyordu.

## Açık kalanlar
- Eski kayıtların temizlenmesi kapsam dışı (demo bilgisayarında veritabanı yeniden kurulur).
- "Secrets in questions" listesi sorudan kesilen kısmı gösterir; normal soruda alarm olmadığı için orada `[NOT STORED]` hiç görünmez.

Gruba: "Admin artık normal soruların metnini görmüyor; yalnızca riskli soruları (gizli talimat ya da şifre) metniyle görüyor."
