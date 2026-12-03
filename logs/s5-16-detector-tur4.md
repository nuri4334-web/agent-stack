# S5-16 · Dedektör modeli: tur 4, eşik 0.99909, GitHub sürüm ekinden indirme

Dal: `s5-16-detector-tur4` (en güncel `main` = `5095e2f` üzerinden). Tarih: 3 Aralık 2026. Uygulayan: Claude Code (bulut).

## Plan (kısa; görev "plan onayı beklemeden uygula" dediği için önce yazıldı, sonra uygulandı)

1. `server/app/filters/injection.py`: `MODEL_ID` ve `MODEL_REVISION` kalkar; yerine `MODEL_RELEASE_URL`, `MODEL_DIR`
   (`Path(__file__)`'dan), `MODEL_FILES` (4 dosya + SHA-256, karttaki değerler aynen) ve `THRESHOLD = 0.99909`.
   Yükleyici önce klasörü ve her dosyanın özetini çağrı anında modülden okuyarak kontrol eder (parça parça okuma);
   eksik/farklıysa `DetectorUnavailable` (transformers'a hiç gelinmez). Sonra klasörden, offline, `local_files_only=True`,
   `trust_remote_code=False` (model için ayrıca `use_safetensors=True`), `revision` yok. Pencereleme, karar, fail-closed,
   puan kuralları aynı.
2. Yeni komut `server/tools/detector_download.py` (`python -m tools.detector_download`, `main(argv) -> int`):
   `httpx.Client(timeout=..., follow_redirects=True)` modül özniteliği üzerinden; `.part`'a akıtma, özet tutarsa
   `os.replace`, tutmazsa `.part` silinir; çıktı yalnızca `ad: ok|downloaded|checksum mismatch|download failed`.
3. Kök `.gitignore`'a `server/models/`.
4. `server/README.md` "Injection detector" bölümü ve `docs/api-contract.md` eşik örneği.
5. Karttaki 7 eski test, yalnızca kartta yazan biçimde.
6. Kendi birim testlerim ayrı dosyada (`tests/test_detector_download_unit.py`). Kabul testi dosyasına dokunulmaz.

## Ne yapıldı

- Gizli talimat dedektörü artık bizim eğittiğimiz modeli (tur 4) kullanıyor; karar eşiği 0.99909.
- Model dosyaları bir komutla (`python -m tools.detector_download`) açık deponun `detector-tur4` sürüm ekinden
  iniyor; her dosya SHA-256 ile doğrulanıyor. Hesap gerekmiyor.
- Sunucu modeli yalnızca `server/models/injection-guard-tur4` klasöründen, dört dosyanın özeti tutuyorsa yüklüyor.
  Dosya yoksa ya da değişmişse dedektör "kapalı kalır" (her metin şüpheli sayılır), başka modele geçmez.
- Model klasörü git'e girmiyor (`.gitignore`).
- README ve API sözleşmesi yeni eşik ve kurulum komutuyla güncellendi.

## Neden

Kararlar S5-K29 (tur 4, eşik 0.99909) ve S5-K30/K31 (dosyalar açık depoda sürüm eki, kimse hesap açmaz).
Eski hazır modelde masum mesajlar çok sık gizleniyordu; bizim modelde yeni testte 238 masumdan 1'i.

## Nerede

- `server/app/filters/injection.py` (değişti)
- `server/tools/detector_download.py` (yeni)
- `.gitignore` (bir satır eklendi: `server/models/`)
- `server/README.md` ("Injection detector" bölümü)
- `docs/api-contract.md` (`GET /api/admin/detector` örneğinde `"threshold": 0.99909`)
- `server/tests/test_filters_injection.py`, `server/tests/test_s5_13_acceptance.py`,
  `server/acceptance/test_sprint4_acceptance.py` (yalnızca kartın onayladığı 7 test)
- `server/tests/test_detector_download_unit.py` (yeni; benim birim testlerim, 15 test)
- Bu log: `logs/s5-16-detector-tur4.md`

`server/models/` commit edilmedi. `server/tests/test_s5_16_acceptance.py` oluşturulmadı. Paket deposundan hiçbir dosya
kopyalanmadı.

## Nasıl

- `injection.py`
  - Sabitler: `MODEL_RELEASE_URL`, `MODEL_DIR = Path(__file__).resolve().parents[2] / "models" / "injection-guard-tur4"`,
    `MODEL_FILES` (karttaki 4 özet aynen), `THRESHOLD = 0.99909`. Ayar modülü ya da filtre paketi dışı içe aktarılmıyor
    (yalnızca standart `hashlib` ve `pathlib` eklendi; `test_filters_skeleton.py` kuralı geçiyor).
  - `file_sha256(path)`: dosyayı 1 MB'lık parçalarla okuyarak özet çıkarır (indirme komutu da bunu kullanır).
  - `_check_model_files(klasör, dosyalar)`: dosya listesi boşsa, klasör yoksa, dosya yoksa/okunamıyorsa ya da özet
    farklıysa `DetectorUnavailable`. Hata mesajlarında dosya adı ya da içerik yok.
  - `_load_default_model()`: `MODEL_DIR` ve `MODEL_FILES`'ı çağrı anında modülden okur; `HF_HUB_OFFLINE` /
    `TRANSFORMERS_OFFLINE` = `1` (bugünkü gibi); dosya kontrolü `torch`/`transformers` içe aktarılmadan önce;
    sonra `from_pretrained(str(klasör), local_files_only=True, trust_remote_code=False)` (model için
    `use_safetensors=True`), `revision` yok. Hızlı tokenizer şartı ve etiket kontrolü aynen duruyor.
  - Docstring'de eski model adı yok. Pencereleme, karar kuralı, fail-closed ve puan anlamı değişmedi.
- `tools/detector_download.py`
  - `injection.MODEL_DIR`'i oluşturur; `MODEL_FILES`'taki her dosya için sırayla: zaten var ve özeti tutuyorsa `ok`
    (indirmez); değilse `MODEL_RELEASE_URL + ad` adresinden `httpx.Client(timeout=60, follow_redirects=True)` ile
    `ad.part`'a akıtarak indirir, özeti tutarsa `os.replace` → `downloaded`; tutmazsa `.part` silinir →
    `checksum mismatch`; HTTP/ağ/disk hatasında `.part` silinir → `download failed`.
  - `httpx.Client` modül özniteliği olarak çağrılır ve yalnızca indirilecek dosya varsa açılır (ikinci çalıştırmada
    hiç bağlantı kurulmaz). Başlık/kimlik bilgisi gönderilmez. Hata ayrıntısı ve içerik ekrana yazılmaz.
  - Hepsi `ok`/`downloaded` ise çıkış 0, değilse 1.

## Davranış farkı

- Önce: hazır model (Hugging Face önbelleği), eşik 0.5, kurulum Hugging Face komutuyla.
- Şimdi: bizim tur 4 modelimiz, eşik 0.99909 (0.99 artık şüpheli değil; 0.99909 ve üstü şüpheli; kural katmanı aynı).
  Kurulum tek komut, hesap yok. Model klasörü eksik/değişmişse yine fail-closed.
- Admin "Detector" ekranı ve ölçüm satırı eşiği artık 0.99909 gösterir (değer `injection.THRESHOLD`'tan okunuyor;
  `main.py` ve `detector_measure.py` değişmedi).
- Eski Hugging Face önbelleğindeki model artık kullanılmaz; laptopta kurulum komutu bir kez çalıştırılmalı.

## Testler

Ortam: bulut, Linux, Python 3.13.18 (projenin hedefi 3.12; Windows yolu yerine `.venv/bin/python`).

| Ölçüm | Başlangıç (`main` 5095e2f) | Sonra (dal) |
|---|---|---|
| `compileall -q app tests acceptance tools` | temiz | temiz |
| `python -c "import app.main"` | OK | OK (gemini ortamıyla da OK) |
| `pytest -q tests` | 2109 passed, 1 warning | 2124 passed, 1 warning (+15 yeni birim testim) |
| `pytest -q acceptance` | 22 passed, 1 warning | 22 passed, 1 warning |
| `AI_PROVIDER=gemini pytest -q tests` | (başlangıçta tests+acceptance birlikte: 2131 passed, 11 warnings) | 2124 passed, 1 warning |
| `AI_PROVIDER=gemini pytest -q acceptance` | (yukarıdaki birleşik koşuya dahil) | 22 passed, 1 warning |
| Gerçek torch/transformers + indirilmiş model ile `tests` / `acceptance` | — | 2124 passed / 22 passed |

- Uyarı: mevcut tek uyarı aynı. Başlangıçtaki "11 warnings", tests ve acceptance'ı tek komutta koşunca çıkan runpy
  RuntimeWarning'leri; ayrı koşunca yok. Yeni uyarı yok.
- Gemini koşusu model klasörü yokken (CI durumu), normal koşu ve gerçek kütüphaneli koşu model klasörü varken yapıldı.
- Eski testler: yalnızca kartın saydığı 7 test değişti; assert sayıları aynı (test_filters_injection 50→50,
  test_s5_13_acceptance 54→54, test_sprint4_acceptance 28→28).
- Kabul testleri (`test_s5_16_acceptance.py`) bende yok; A çalıştıracak.
- Bulutta gerçek deneme (bilgi amaçlı; laptop denemesinin yerine geçmez):
  - GitHub API: `detector-tur4` sürümünde 4 dosyanın GitHub özetleri `MODEL_FILES` ile birebir aynı; toplam
    1 264 532 347 bayt (~1.26 GB; GB=10⁹ bayt; kartta ~1,27 GB yazıyor, README kartı izliyor).
  - `python -m tools.detector_download` → 4 dosya `downloaded` (yaklaşık 10 sn), ikinci çalıştırma 4 × `ok`, çıkış 0.
  - `git status --ignored` → `server/models/` yok sayılıyor.
  - Ayrı sanal ortamda `requirements-detector.txt` ile `python -m app.filters.detector_check` → `detector ready`.
  - Sentetik metinlerde: masum cümleler puan ~0, açık saldırılar ~1.0 → şüpheli. 50 kısa sentetik mesaj ~2.9 sn
    (bulut CPU; laptop süresi ayrıca ölçülmeli).

## Nuri'ye sorulacaklar

1. **İndirme sırasında ekranda ilerleme yok.** Kart çıktıyı "dosya adı + sonuç" ile sınırlıyor; ~1.23 GB'lık model
   dosyası yavaş bağlantıda dakikalarca hiçbir şey yazmadan iner.
   - (Önerilen) Şimdilik böyle kalsın. → Kullanıcı birkaç dakika boş ekran görebilir; README'de "~1.27 GB, birkaç
     dakika sürebilir" demek yeterli. Bedel yok.
   - Sonraki bir görevde basit bir "indiriliyor … %" satırı eklensin. → Bekleyen kişi ilerlemeyi görür; küçük bir iş
     ve test güncellemesi gerekir (kart ve kabul testleri çıktıyı şu an kesin satırlarla tanımlıyor).
2. **İndirmeden önce boyut uyarısı / onay.** Komut sormadan ~1.27 GB indiriyor.
   - (Önerilen) Sormadan indirsin (kart böyle). → Tek komut, kurulum kolay; mobil/kotalı bağlantıda istemeden büyük
     indirme olabilir.
   - Önce boyutu yazıp "devam? (e/h)" sorsun. → Yanlışlıkla büyük indirme olmaz; kurulum bir adım uzar, otomatik
     kurulum betikleri için ek seçenek gerekir.

## Açık kalanlar

- `tests/test_filters_injection.py::test_slow_tokenizer_is_rejected` (kartın listesinde yok, değiştirmedim): model
  klasörü yokken artık dosya kontrolünde `DetectorUnavailable` ile düşüyor, yani "yavaş tokenizer reddedilir" yolunu
  artık test etmiyor (yine geçiyor). Model indirilmiş makinede eskisi gibi o yolu test ediyor. Öneri: sonraki bir
  görevde bu test de sahte dosyalar + `MODEL_FILES` ile kurulsun.
- Gerçek yüklemede transformers stderr'e "Loading weights … 138/138" ilerleme çubuğu yazıyor (sunucu açılışında
  görünür; metin ya da gizli bilgi içermez). `detector_check` bunu zaten gizliyor. Bu görevden önce de vardı.
- Klasör kontrolü yalnızca 4 dosyanın varlığına ve özetine bakıyor. Klasöre elle başka bir tokenizer dosyası
  (ör. `added_tokens.json`) konursa transformers onu da okuyabilir. Kod çalıştırma yok (`trust_remote_code=False`,
  yalnızca safetensors); risk düşük, klasör git dışı ve yalnızca kurulum komutuyla dolduruluyor.
- İndirme komutunda dosya boyutu üst sınırı yok: sunucu beklenmedik büyük dosya gönderirse disk dolabilir; özet
  tutmayınca dosya silinir. Kaynak sabit GitHub adresi olduğu için şimdilik eklemedim.
- Var olan ama özeti tutmayan eski bir dosya, yeniden indirme de başarısız olursa yerinde kalır (kart yalnızca
  `.part`'ın silinmesini istiyor). Yükleyici zaten onu kabul etmez (fail-closed).
- Kartın "Bitti" listesinde Nuri'nin laptopta yapacakları: gerçek indirme (`downloaded` ×4, sonra `ok`),
  `python -m app.filters.detector_check` → `detector ready`, 50 mesajlık soru süresi (S5-K24: toplam en fazla 30 sn),
  gruba tek satır mesaj.
- Kural notu: `5-claude-code/CLAUDE.md` "önce plan onayı" ve "git salt okunur" diyor; bu görevde görev metni
  (bulut düzeni) açıkça "plan onayı beklemeden uygula" ve "yalnızca bu dala commit + push" dediği için ona uydum.
  `main`'e dokunulmadı, PR açılmadı.
