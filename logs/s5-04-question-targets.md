# S5-04: Soru hedefi (kanal sözcüğü, Türkçe katlama, hedefsiz soru)

Dal: `s5-04-question-targets` (başlangıç: `origin/main` = `a6803be`).

## Ne yapıldı
- "dev kanalını özetle" artık `#dev'i özetle` ile aynı çalışıyor (kanal, kanalı, kanalın, kanalını, kanalında, kanalinda, channel sözcükleri).
- Türkçe harfler katlanıyor: `#yönetim`, "Yönetim kanalı", `#İK` → `yonetim`, `yonetim`, `ik`.
- Hedefsiz soruda (ne `#`, ne kanal sözcüğü, ne `@KEY`) cevap veriliyor yerine "Which channel or project? Pick one with # or @." deniyor. Yapay zekâ çağrılmaz, ücret yok, `masked_texts` satırı yazılmaz. Olay: `data_selection / stopped / NO_TARGET`. Eskiden bütün okunabilir kanallardan cevap geliyordu (karar K2).
- Ret cümlesi her `no_access`'te: "There is no channel or project you can ask about with this name."

## Neden
Karar K2 (Nuri, 28 Kasım): kanalsız soru artık "bütün kanallar" demek değil, kullanıcıya soruyoruz. Ret cümlesi Jira'yı da kapsasın.

## Nerede
- `server/app/database/rules.py`: `fold_text`, `normalize_channel_name` (Türkçe katlama; `İ` küçük harften ÖNCE çevrilir).
- `server/app/data_selection/rules.py`: `channel_words_in_question`, `slack_targets_in_question` (tek hedef kararı). `find_target_channels`, `decide_access`, `named_channel_id` bunu kullanır. Hedefsizse eski "bütün kanallar" yolu kalktı (`"no_target"` sonucu).
- `server/app/data_selection/selection.py`: `allowed_channel_names` (yalnızca ad listesi okur).
- `server/app/gateway.py`: yeni ret cümlesi, `_names_a_slack_channel` ve `_jira_only_question` aynı kararı kullanır, `data_selection` adımında `NO_TARGET`.
- Belgeler: `docs/api-contract.md` (satır 21, 205, 221, 277, 495, 501), `docs/data-model.md` (hedef kuralları), `server/README.md` (kısa bölüm).
- Yeni test: `server/tests/test_s5_04_targets_unit.py` (katlama, kelime kuralı, tek karar, kapıdaki cevaplar). Kabul test dosyası (`test_s5_04_acceptance.py`) eklenmedi.
- `main.py`, `jira.py`, `schema.py`, sync ve seed'e dokunulmadı.

## Nasıl
- Kelime biçimi yalnızca soru anında `allowed` olan kanal adlarını bilir. `ik kanalını özetle` ile `xyz kanalı` aynı cevabı alır (`needs_target`), böylece `ik` adının var olduğu sızmaz. `#ik` ve `#xyz` aynı `no_access` gövdesini alır.
- Tam kelime eşleşir (`devops kanalı` ≠ `dev`); çıplak ad (`dev'i özetle`) ve `kanal dev` hedef değil; `#17`, `PR #17`, `@Ali`, e-posta, `<@U…>` hedef değil.
- Sıra: önce `#` adları, sonra sözcük adları. Aynı katlanmış adla iki kanal varsa iki biçimde de ret.
- Slack hesabı olmayan kişi hedefsiz soruda yine önce `NO_SLACK_ACCOUNT` alır (Slack kuralı önce çalışır). Hedef kontrolü `NO_SLACK_DATA`'dan önce gelir (boş tablo + hedefsiz soru → `needs_target`).
- `@KEY`'li ve Slack hedefsiz soruda Slack kuralı yine çalışmaz (P2 testi değişmedi): yalnızca kanal adları okunur, hesap ya da mesaj okunmaz.

## Davranış farkı
- Hedefsiz soru: `ok` (bütün kanallar) → `needs_target`. Yetkili kanalı olmayan kişi için eskiden "No messages were found" idi, o da `needs_target` oldu.
- `GET /api/channels` adları katlanmış döner (`yönetim` → `yonetim`); demo kanal adları zaten ASCII, görünür fark yok (T9).
- Ret cümlesi değişti (Jira eklendi).

## Testler
- Baseline (dal açılışında, `a6803be`): 1849 geçti.
- Sonra: **1902 geçti** (+53), 0 başarısız. Aynı sayı bozuk ortamla da yeşil (`AI_PROVIDER=gemini`, boş Jira ayarları).
- compileall (`app tests acceptance`) temiz, `import app.main` tamam. Anahtar taraması temiz.
- Assert sayısı azalmadı: eski testlerde silinen assert satırı 17, eklenen 27.
- A'nın kabul testleri (K1–K7) bu oturumda çalıştırılmadı (dosya açılmadı); dala eklenince çalıştırılmalı.

### Değişen eski testler (eski → yeni → neden)
Türler: **A** = soruya hedef eklendi, beklenti aynı. **B** = beklenti `needs_target`/`no_target`'a döndü (karar K2). **C** = yalnızca ret cümlesi.

| Dosya :: test | Tür | Eski → Yeni → Neden |
|---|---|---|
| test_access_rules :: `test_no_name_gives_allowed_channels_of_the_member` → `…_gives_no_channel_even_to_a_member` | B | Hedefsiz soruda üyenin bütün kanalları → boş küme → hedefsiz soru hiçbir şey okutmaz |
| test_access_rules :: `test_no_name_never_gives_a_channel_that_is_not_allowed` → `…_never_gives_any_channel` | B | Her yerde üye olan kişiye 5 kanal → boş → aynı neden |
| test_access_rules :: `test_digits_only_hash_is_not_a_channel_name` | B | "PR #17" → üyenin kanalları → boş küme |
| test_access_rules :: `test_same_channel_rule_as_find_target_channels…` | A | "neler oldu?" → "neler oldu? #dev"; üç sözcük biçimi örneği eklendi |
| test_access_rules :: yeni `test_no_target_is_no_target_for_both_rules` | yeni | `no_target` iki kuralda da aynı |
| test_data_selection :: `test_channel_name_without_hash_not_recognized_goes_to_all_allowed_channels` ×3 → `…_is_no_target` | B | Çıplak ad "ok, 3 kanal" → `("no_target", [])` |
| test_data_selection :: `test_digits_only_hash_is_not_a_channel_name` ×3 | B | "ok, 3 kanal" → `("no_target", [])` |
| test_data_selection :: `test_target_channel_decision` | B | "neler oldu?" → `("no_target", [])`; ret satırları aynı |
| test_data_selection :: `test_no_name_only_allowed_channels` → `test_no_name_reads_nothing_and_named_channels_only_allowed_channels` | B+A | Hedefsiz → `no_target`; üç kanal adıyla sorulunca yine 39 mesaj, excluded okunmaz |
| test_data_selection :: `test_question_time_blocklist_wins` | A | Hedefsiz ikinci soru → "#genel ve #yonetim"; aynı beklenti (genel ve yönetim) |
| test_authorization :: `test_ali_question_without_channel_gets_no_yonetim` → `…_naming_his_channels_…` | A | Hedefsiz → "#dev #genel"; aynı beklenti (31 kaynak, yönetim yok) |
| test_authorization :: `test_ayse_question_without_channel_gets_all_three` → `…_naming_all_three_…` | A | Hedefsiz → üç kanal adı; 37 kaynak |
| test_authorization :: `test_ik_is_never_read_even_with_a_stale_allowed_row_and_a_membership` | A | İkinci soru "#dev #genel"; ik mesajı yine gitmiyor |
| test_authorization :: `test_question_without_channel_reads_at_most_50_of_own_channels` → `…_naming_own_channels_reads_at_most_50` | A | Hedefsiz → "#dev #genel"; 50 sınırı ve yönetim sızmaması aynı |
| test_authorization :: `test_sources_are_the_messages_sent_to_the_ai_in_the_same_order`, `test_source_ids_are_unique_and_match_the_messages`, `test_source_time_is_utc` | A | Hedefsiz → adlandırılmış kanallar (Ali: 2, Ayşe: 3); beklentiler aynı |
| test_authorization :: `test_blocked_at_question_time_is_not_read_with_a_membership`, `test_removed_from_allow_list_is_not_read` | A | Hedefsiz → "#genel"; yalnızca genel okunur (aynı) |
| test_authorization :: `test_select_messages_reads_only_readable_channels` | A | Hedefsiz → "#dev #genel" ama yalnızca genel okunabilir; aynı beklenti |
| test_authorization :: `test_linked_without_memberships_no_channel_name` | B | `ok` + "No messages were found" (`NO_MESSAGES`) → `needs_target` + `NO_TARGET`; hedefsiz soru artık sorar |
| test_authorization :: `test_no_slack_data_for_a_linked_person[geçen hafta…]` | B | `NO_SLACK_DATA` → `needs_target` (`NO_TARGET`); `#dev` parametresi aynı (T6) |
| test_authorization :: `test_every_refusal_has_the_same_body` | C | Yeni ret cümlesi |
| test_authorization_attacks :: `test_ali_general_question_does_not_leak_yonetim` | A (güvenlik) | "geçen hafta neler oldu?" → "… #dev #genel"; Ali'ye yalnızca dev ve genel gidiyor beklentisi aynı |
| test_ai :: `test_gemini_does_not_leak_key_on_error_and_timeout` | A (güvenlik) | "test question" → "test question #dev" (504 ve 502 yolları aynı) |
| test_audit_events :: `test_question_without_channel_name_has_no_channel` → `…_naming_two_channels_has_no_single_channel` | A | Hedefsiz → "#dev #genel"; 7 olay, kanal yok, sayılar aynı |
| test_auth_fixtures :: `test_channels_sent_to_ai_no_channel_name` → `…_three_named_channels` | A | Hedefsiz → üç kanal adı; aynı kanallar |
| test_end_to_end :: `test_no_channel_name_only_allowed_channels` → `test_named_channels_only_allowed_channels` | A | Hedefsiz → üç kanal adı; 37 satır, excluded yok |
| test_end_to_end :: `test_pr_number_does_not_get_no_access_goes_to_all_allowed_channels` → `…_asks_which_one` | B | "PR #17" → `ok` (3 kanal) → `needs_target`, kaynak yok, yapay zekâ yok |
| test_end_to_end :: `test_blocked_id_no_access_even_if_table_says_allowed` | A | İkinci soru üç kanal adıyla; ik mesajı yine gitmiyor |
| test_end_to_end :: `test_old_name_settings_logged_once` | A | İkinci soru "… #genel"; eski ad ayarı hiçbir kanal açmaz → `no_access` (eskiden hedefsiz `NO_MESSAGES`); uyarı bir kez loglanır (aynı) |
| test_s4_01_contract_v5 :: `test_k3_no_access_answer_constant`, `…_member_blocked_and_missing_channel_get_the_same_body`, `…_same_body_also_for_unlinked_and_admin` | C | Yeni ret cümlesi (sözleşme testleri `docs/api-contract.md`'yi de okur) |
| test_s4_01_helpers :: `test_no_access_answer_text` | C | Yeni ret cümlesi |
| test_s4_02_detector_gate :: `test_k2_question_without_channel_removes_the_same_two` → `…_naming_both_channels_…` | A (güvenlik) | Hedefsiz → "#dev #genel"; aynı iki mesaj çıkarılır |
| test_s4_02_detector_gate :: `test_k5_unavailable_also_without_a_channel_name` → `…_with_two_channel_names` | A (güvenlik) | Hedefsiz → "#dev #genel"; aynı 503 |
| test_s5_01_acceptance :: `test_k4_no_target_question_unchanged` → `test_k4_no_target_question_now_needs_target` | B | `ok` + kaynaklar → `needs_target`, cevap metni, kaynak ve kaldırılan mesaj boş, security sıfır, yapay zekâ çağrılmadı (assert sayısı 4 → 5) |
| test_s5_01_gate_split :: `test_k3_an_at_key_question_is_no_access…` ×6 | C | Yeni ret cümlesi |
| test_s5_01_gate_split :: `test_k3c_a_lower_case_at_word_alone_does_not_refuse_the_question` | B | `ok` → `needs_target` (ret yok, yapay zekâ yok) |
| test_s5_01_gate_split :: `test_k4_a_question_without_a_channel_is_as_before` → `…_with_named_channels_…` | A | Hedefsiz → "#dev #genel"; kaynaklar Slack |
| test_s5_01_gate_split :: `test_no_normal_question_produces_needs_target` → `test_only_a_question_without_a_target_produces_needs_target` | B | "hedefsiz soru `needs_target` vermez" → "hedefli vermez, hedefsiz verir" (assert sayısı arttı) |

Değişmeyen: `test_p2_a_jira_only_question_never_reads_slack` (P2 testi), diğer bütün güvenlik testleri.

## Açık kalanlar
- NASIL-CALISIR.md için tek satır (paket deposunda, bu depoda değil): "Artık 'dev kanalını özetle' de çalışıyor; kanalsız soruda sistem soruyor."
- A'nın kabul testleri dala eklenince çalıştırılmalı (K1–K7).
- `GET /api/channels` adları katlanmış döner (T9); demo adlarında fark yok.
- Kart "sync ve seed de `normalize_channel_name` kullanır" diyordu; bugünkü kodda kullanmıyorlar, dokunulmadı (T8).
