# S5-09 · Jira yetkisi, veri seçimi ve proje listesi

## Ne yapıldı
- `@DEV'i özetle` artık çalışıyor: DEV projesindeki en yeni kayıt ve yorumlardan cevap gelir, kaynaklarda `source: "jira"`, id `jira:<proje_id>:<kayıt_anahtarı>`, `channel` = proje anahtarı, `author` = Jira görünen adı.
- Yetki kuralı (sözleşme D sırası): Jira hesabı bağlı değil → `NO_JIRA_ACCOUNT`; anahtar tabloda yok / aynı anahtarla birden çok satır / durum `allowed` değil / kimlik şu an `BLOCKED_JIRA_PROJECTS`'te ya da `ALLOWED_JIRA_PROJECTS`'te değil → `PROJECT_NOT_ALLOWED`; kişinin Jira hesabı o projeyi göremiyor → `NOT_PROJECT_MEMBER`. İlk reddedilen hedef bütün soruyu reddeder; hepsinde aynı ret cümlesi, yapay zekâ çağrılmaz.
- Ayarlar soru anında yeniden okunur: `.env`'de bir proje engellenirse veritabanı değişmeden ret gelir.
- Veri seçiminde savunma derinliği: yalnızca soruda geçen, kararda olan ve tabloda + ayarda `allowed` olan projeler okunur. En fazla 50 kaynak (Slack ile birlikte).
- Jira'da senkronda gizlenmiş sırlar (`secret_counts`) "Masked" sayısına girer.
- Jira kişi adları da isim gizleme listesine girer (`PERSON_n`), cevapta geri açılır.
- `GET /api/jira/projects`: kişinin sorabileceği projeler, soru anındaki kararla **aynı fonksiyonla** (`decide_project_access`) hesaplanır.
- Hiç Jira verisi yokken (`jira_projects` boş) `@KEY` sorusu → `NO_JIRA_DATA`; cevap `NO_SLACK_DATA` ile aynı biçimde.

## Nerede
- `server/app/data_selection/jira.py`: S5-01'in güvenli varsayılanları gerçek kurallarla değişti (imzalar aynı).
- `server/app/main.py`: yalnızca `# --- S5-09 jira projects ---` bloğu.
- `server/app/gateway.py`: `_select_jira` içinde `NO_JIRA_DATA` için 6 satır (bkz. Açık kalanlar).
- `server/tests/test_s5_09_acceptance.py` (yeni, 35 test).

## Testler
- K1–K13'ün her biri için en az bir test (`test_k1_…` … `test_k13_…`).
- Değişen eski test beklentileri (eski → yeni → neden; neden hep aynı: S5-01'in "her `@KEY` reddedilir" geçici varsayılanı S5-09'da gerçek kuralla değişti):
  - `test_s5_01_acceptance.py::test_k3_jira_target_is_refused_without_calling_the_ai`: ali `@DEV` → `PROJECT_NOT_ALLOWED` yerine ali `@OPS` → `NOT_PROJECT_MEMBER` (ret ve Slack retiyle aynı gövde hâlâ kanıtlanıyor).
  - `test_s5_01_acceptance.py::test_k3_any_jira_target_stops_the_whole_question`: `#dev ve @DEV` → `#dev ve @OPS` (ali için ilki artık cevaplanıyor).
  - `test_s5_01_acceptance.py::test_k3b_…` ve `test_s5_01_gate_split.py::test_p2_an_admin_without_slack_…`: admin `@DEV` → `PROJECT_NOT_ALLOWED` yerine `NO_JIRA_ACCOUNT` (Slack kuralı hâlâ çalışmıyor; `NO_SLACK_ACCOUNT` değil).
  - `test_s5_01_gate_split.py::test_k3_an_at_key_question_…`: sorular `@HR`, `@XYZ`, `#dev ve @HR` (herkes için `PROJECT_NOT_ALLOWED`).
  - `test_s5_01_gate_split.py::test_p2_a_jira_only_question_never_reads_slack`: durum `no_access` → `ok`, kaynaklar yalnızca Jira.
  - `test_s5_01_gate_split.py::test_decide_jira_access_safe_default` / `test_the_empty_modules_return_safe_defaults`: veritabanı gerektirmeyen güvenli durumlar (hedef yok, hesap yok) test ediliyor.
  - `test_s5_04_targets_unit.py::test_jira_only_question_with_a_word_form_unknown_name_stays_jira_only`: `PROJECT_NOT_ALLOWED` → `NO_JIRA_ACCOUNT`.
  - `test_sanitization.py::test_vault_counts_reach_events_but_names_not_the_screen`: isim listesi artık Slack + Jira adları.

## Açık kalanlar
- `NO_JIRA_DATA` için kapıda (`gateway.py`, S5-01'in dosyası) `_select_jira`'ya küçük bir kontrol eklendi; `JiraSelection`'a `no_jira_data: bool = False` alanı eklendi (aynı dosyada, S5-09'un). Başka yol yoktu: kart bu kodu veri seçimi adımında istiyor.
- `BLOCKED_JIRA_PROJECTS`'te rakam olmayan bir değer varsa soru anında **bütün** projeler reddedilir (fail-closed). Sync zaten exit 2 ile duruyor.
- Pasif (`is_active = 0`) Jira kullanıcısı hiçbir projeyi göremez sayılır.

## Nuri'ye sorulacaklar
- Kart örneğinde kaynak yazarı "Mert Yılmaz", test verisinde "Mert Çelik"; testler test verisine göre yazıldı.
