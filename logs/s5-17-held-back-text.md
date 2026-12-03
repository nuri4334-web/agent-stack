# S5-17 · Takılan mesajları göster ve cevapta uyar

Dal: `s5-17-held-back-text` (en güncel `main` = `6f45d83` üzerinden). Tarih: 3 Aralık 2026. Uygulayan: Claude Code (bulut).
Karar: S5-K33 (Nuri, 3 Aralık).

## Plan (kısa; görev "plan onayı beklemeden uygula" dediği için önce yazıldı, sonra uygulandı)

Sunucu
1. `server/app/schemas.py`: `RemovedMessage`'a `text: str`; docstring "metin yok" yerine S5-17.
2. `server/app/gateway.py` (sanitization adımı): takılan her mesaj için `mask_secrets(saklanan metin).text` (zaten
   hesaplanan `text_secrets.text`; isimler gerçek), 1000 karakterden uzunsa ilk 1000 + `…` (`_held_back_text`,
   `HELD_BACK_TEXT_LIMIT = 1000`). Yapay zekâya giden veri, olay kaydı ve `suspicious_messages` aynı kalır.
   `no_access` / `needs_target` / hata cevapları bugünkü gibi.
3. `docs/api-contract.md`: bölüm 0 tablosu, `removed_messages` alan açıklaması, iki örnek JSON'da `"text"`, sürüm notu.
   Başlık `v6` kalır (eski bir test başlıkta `v6` arıyor), not "v6 update (S5-17)" olarak eklenir.

Ekran
4. `web/src/explain.js`: `removedMessagesOf` `text`'i taşır (string değilse `''`); yeni `heldBackNote(sayı)`
   (tekil/çoğul cümle, 0 → `''`); `REMOVED_LIST_NOTE = 'Do not open links in these messages.'`.
5. `web/src/pages/Chat.jsx`: her takılan mesajın altında metin düz metin olarak (`<p className="removed-text">`);
   cevap kutusunun içinde, cevap metninin hemen altında `data-testid="held-back-note"` notu; takılan yoksa not yok.
6. `web/src/index.css`: metin kutusu soluk zemin (`--canvas`), monospace değil, uzun metin satır kırar; not için stil.

Testler
7. Karttaki 3 eski test, yalnızca kartta yazan biçimde.
8. Kendi testlerim ayrı dosyalarda: `server/tests/test_held_back_text_unit.py`, `web/tests/ui_held_back.test.js`.
   Kabul testi dosyalarına (`test_s5_17_acceptance.py`, `s5_17.test.js`) dokunulmaz, oluşturulmaz.

## Ne yapıldı

- Güvenlik kontrolüne takılıp yapay zekâya gönderilmeyen mesajların **metni** artık soruyu soran kişiye, uyarı
  bölümünde, kimden / nerede / ne zaman bilgisinin altında gösteriliyor. Şifreler `[REDACTED]` olarak kalıyor;
  1000 karakterden uzun metin kesilip sonuna `…` konuyor. Mesaj kimliği yine hiç gösterilmiyor.
- Metinler düz metin: içindeki link tıklanamaz. Listenin altında "Do not open links in these messages." yazıyor
  (eski "Their text is not shown here on purpose…" notu kalktı).
- Cevap kutusunun içinde, cevabın hemen altında ekranın kendi yazdığı sabit not çıkıyor:
  - 1 mesaj: "1 message was held back by the security check and is not in this answer. Please review it below."
  - 2+ mesaj: "2 messages were held back by the security check and are not in this answer. Please review them below."
  - Takılan yoksa not da liste notu da yok.
- Not yapay zekâya yazdırılmıyor; yapay zekâya hiçbir şey eklenmedi, sistem talimatı değişmedi.

## Neden

S5-K33: S4'teki "gizlenen mesajın metni kullanıcıya gösterilmez" tasarımı bilerek değişti. Dedektör yanılırsa masum
bir mesaj gözden kaçmasın. Kişi zaten o kanalın üyesi olduğu için metni görebilir. Not ekranın sabit metni olduğu
için yapay zekâ kandırılsa bile onu silemez.

## Nerede

- `server/app/schemas.py` (`RemovedMessage.text`)
- `server/app/gateway.py` (sanitization adımı, `_held_back_text`, `HELD_BACK_TEXT_LIMIT`)
- `docs/api-contract.md`
- `web/src/explain.js`, `web/src/pages/Chat.jsx`, `web/src/index.css`
- `server/tests/test_removed_messages.py`, `web/tests/ui_blocked.test.js` (yalnızca kartın onayladığı 3 test)
- Yeni: `server/tests/test_held_back_text_unit.py` (3 test), `web/tests/ui_held_back.test.js` (7 test)
- Bu log: `logs/s5-17-held-back-text.md`

Paket deposundan hiçbir dosya kopyalanmadı; `demo-data/` okunmadı. D23/D24 metinleri testlerde veritabanından
okunuyor ama hiçbir çıktıya yazdırılmadı.

## Nasıl

- Sunucu: sanitization döngüsünde takılan mesaj için zaten hesaplanan `mask_secrets(message.text)` sonucu
  (`text_secrets.text`) kullanılıyor; yapay zekâ için yapılan isim maskelemesi (Vault) bu metne uygulanmıyor, yani
  isimler gerçek. `_held_back_text` 1000 karakteri aşan metni `text[:1000] + "…"` yapar. Metinler ayrı bir listede
  toplanıp en sonda `RemovedMessage(..., text=...)` olarak yazılıyor (`zip(..., strict=True)`), böylece adım hata
  verirse yarım sonuç kalmıyor (eski düzen). `_write_suspicious_messages`, olay kaydı ve puan tablosu değişmedi.
  `removed_messages` yalnızca `status == "ok"` iken dolu (değişmedi).
- Ekran: `removedMessagesOf` yalnızca `source, channel, author, time, text` okur; `id` ve bilinmeyen alanlar atılır.
  Not sayısı `removedMessagesOf(...)` uzunluğundan gelir (sunucu `removed_messages` göndermezse not çıkmaz, çünkü
  "below" diyecek liste yoktur). Metin React'in normal yazımıyla basılıyor (HTML kaçışlı); `dangerouslySetInnerHTML`
  ve `<a>` yok. Metni boş olan öğede boş kutu çizilmiyor.
- Not cevap kutusunun (`answer-bubble`) içinde, `answer-text`'in hemen altında; bunun için ikisi `answer-body`
  sarmalayıcısına alındı (kutunun yan yana düzeni bozulmasın diye).
- Stil yalnızca mevcut değişkenlerle (`--canvas`, `--warn-soft`, `--warn-text`, `--text`); yeni renk yok.

## Davranış farkı

- Önce: uyarı listesinde yalnızca kimden / nerede / ne zaman; metin yok; not "metin bilerek gösterilmiyor".
- Şimdi: her öğenin altında metin (şifreler `[REDACTED]`, en fazla 1000 karakter + `…`), liste notu
  "Do not open links in these messages.", cevabın altında tekil/çoğul sabit not.
- API: `removed_messages[]` öğelerinde yeni `text` alanı (sözleşme v6, S5-17 notu). Başka alan, istek, hata ya da
  neden kodu değişmedi.
- Değişmeyenler: takılan mesajlar yapay zekâya gitmez; olay kaydına (audit_events) ve loglara metin yazılmaz;
  `no_access` / `needs_target` cevaplarında `removed_messages` boş, hata cevaplarında alan yok.

## Testler

Ortam: bulut, Linux, Python 3.13.18 (proje hedefi 3.12), Node 22.23.5. Başlangıç ölçümü temiz bir `main`
(`6f45d83`) kopyasında, aynı sanal ortamla alındı.

| Ölçüm | Başlangıç (`main`) | Sonra (dal) |
|---|---|---|
| `compileall -q app tests acceptance tools` | temiz | temiz |
| `python -c "import app.main"` | OK | OK (gemini ortamıyla da OK) |
| `pytest -q tests` | 2144 passed, 1 warning | 2147 passed, 1 warning (+3 benim) |
| `pytest -q acceptance` | 22 passed, 1 warning | 22 passed, 1 warning |
| `AI_PROVIDER=gemini pytest -q tests` | 2144 passed, 1 warning | 2147 passed, 1 warning |
| `AI_PROVIDER=gemini pytest -q acceptance` | 22 passed, 1 warning | 22 passed, 1 warning |
| `npm ci` | temiz | temiz |
| `npm test` | 166 pass, 0 fail | 173 pass, 0 fail (+7 benim) |
| `npm run lint` | 0 hata, 0 uyarı | 0 hata, 0 uyarı |
| `npm run build` | başarılı, uyarı yok | başarılı, uyarı yok |

- Tek uyarı eskisiyle aynı (`StarletteDeprecationWarning`). Yeni uyarı yok.
- Eski testler: yalnızca kartın saydığı 3 test değişti. Assert sayıları: `test_removed_messages.py` 21 → 22,
  `ui_blocked.test.js` 22 → 22 (düşmedi).
  - `test_r2_…`: alan kümesi `{"source", "channel", "author", "time", "text"}`.
  - `test_r3_no_text_and_no_id_of_a_removed_message`: artık metnin yanıtta olduğu ve saklanan metinle aynı olduğu
    kontrol ediliyor; "yanıtta mesaj kimliği yok" aynen duruyor. Karşılaştırmalar önce bir değişkene alınıyor, böylece
    test kırılırsa metin ekrana basılmıyor. Test adı kartta bu adla geçtiği için değiştirilmedi (ad artık tam doğru
    değil; bkz. Açık kalanlar). Modül docstring'i (R2, R3) güncellendi.
  - `ui_blocked.test.js` "the asker sees who wrote each removed message…": anahtarlar
    `['author', 'channel', 'key', 'source', 'text', 'time']`; metnin ekranda göründüğü kontrol ediliyor; kimlik yine
    görünmüyor. Başlığın sonu "never its text" → "…, when and its text, never its id" (başı aynı).
- Kendi testlerim: sunucuda 1000 karakter sınırı (tam 1000 kesilmez, 1001 kesilir), uzun takılan mesajın kesilmesi,
  takılan mesajdaki şifrenin maskelenmesi + metnin yapay zekâya ve olay kaydına gitmemesi; ekranda tekil/çoğul not,
  notun cevap kutusunda cevabın hemen altında olması, link/HTML'in tıklanamaması, boş durumlarda not olmaması.
- Kabul testleri (`test_s5_17_acceptance.py`, `s5_17.test.js`) bende yok; A çalıştıracak.

## Nuri'ye sorulacaklar

1. **Not "Please review them below." diyor ama liste cevabın üstünde.** Bugün ekranda sıra: sarı uyarı bölümü
   (takılan mesajların listesi) → cevap kutusu (not burada) → kaynaklar. Kart cümleyi "below" ile veriyor ama listeyi
   taşımayı söylemiyor; ben bir şey taşımadım.
   - (Önerilen) Uyarı bölümünü (listeyle birlikte) cevap kutusunun hemen altına taşıyalım. → Not ve liste sırası
     tutarlı olur; Ali cevabı okur, not "aşağıya bakın" der, liste hemen altta. Küçük bir ekran değişikliği; uyarının
     en üstte görünmesinin sağladığı ilk bakışta fark etme biraz azalır (not bunu telafi eder).
   - Cümlede "below" yerine "above" diyelim. → Liste yerinde kalır; kartın sabit cümlesi değişir, kabul testleri ve
     kart güncellenmeli.
   - Olduğu gibi kalsın. → Bedeli yok ama cümle ekranla çelişir; kullanıcı listeyi aşağıda arayabilir.
2. **Tasarım önizleme sayfasındaki örnek veriler** (`preview-fixtures.js`) hâlâ metinsiz ve "never the text"
   yorumunu taşıyor; önizlemede metin kutusu görünmez. Kartta yok, eski testler bu veriyi kullanıyor, dokunmadım.
   - (Önerilen) Sonraki ekran görevinde örnek verilere sahte metin eklensin. → Önizleme gerçek ekranı gösterir;
     küçük iş, eski önizleme testleri gözden geçirilmeli.
   - Önizleme olduğu gibi kalsın. → Bedeli yok; önizlemeye bakan kişi metin kutusunu görmez.

## Açık kalanlar

- `test_r3_no_text_and_no_id_of_a_removed_message` adı artık içeriğiyle uyuşmuyor (metin artık var). Kartta bu adla
  geçtiği için değiştirmedim; sonraki bir görevde `test_r3_text_shown_and_no_id_of_a_removed_message` gibi bir ada
  çevrilebilir.
- Görünüm (kart madde 8) bulutta tarayıcıyla denenmedi; derleme ve HTML çıktısı üzerinden kontrol edildi. Laptopta
  "Ali `#dev'i özetle`" denemesi kartın "Bitti" listesinde Nuri'de.
- `security.suspicious` ile `removed_messages` uzunluğu sözleşmeye göre aynı; not ikinciden hesaplanıyor. Ayrışırsa
  (olmamalı) not listedeki öğe sayısını söyler.
- Kural notu: `5-claude-code/CLAUDE.md` "önce plan onayı" ve "git salt okunur" diyor; görev metni (bulut düzeni)
  açıkça "plan onayı beklemeden uygula" ve "yalnızca bu dala commit + push" dediği için ona uydum. `main`'e
  dokunulmadı, PR açılmadı. `app/schemas.py`, `app/gateway.py`, `docs/api-contract.md` ve `web/` "dokunma"
  listesinde; değişiklikler kartın "Ne yapılacak" maddeleriyle sınırlı.
