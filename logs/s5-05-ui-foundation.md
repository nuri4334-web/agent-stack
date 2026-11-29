# S5-05: Ekran temeli — kabul edilen tasarım, koyu tema ve bileşenler

Dal: `s5-05-ui-foundation` (başlangıç: `main` = `a6803be`).

## Ne yapıldı
- **Tema ve tasarım değişkenleri (`web/src/theme.css`, `web/src/theme.js`):**
  - Tüm renk, boşluk, yarıçap, gölge ve yazı tipi değişkenleri iki takım halinde (`:root` açık, `[data-theme="dark"]` ve `@media (prefers-color-scheme: dark)` koyu) `web/src/theme.css` dosyasına toplandı.
  - Bileşen ve sayfa dosyaları ile `theme.css` dışındaki stillerden tüm ham renk kodları (`#...`, `rgb(`, `rgba(`, `hsl(`) kaldırıldı.
  - Her iki temada temel metin/zemin çiftlerinin WCAG AA (>= 4.5:1) kontrast oranı doğrulandı.
  - `web/src/theme.js` saf mantık olarak korundu (kayıtlı seçim → sistem ayarı → açık; `localStorage` kapalıyken hata vermeden bellekte çalışır).
- **Modüler bileşenler (`web/src/components/`):**
  - `TopBar`, `Card`, `Banner`, `Badge`, `StatTile`, `Avatar`, `Button`, `Input`, `SideNav`, `StepTrack`, `ScoreBar`, `EmptyState`, `ErrorBox`, `Spinner` ayrı dosyalar halinde oluşturuldu ve mevcut ekranlarla entegre edildi.
- **Sayfalar ve ince `App.jsx` (`web/src/pages/`, `web/src/router.js`):**
  - `Login`, `Chat`, `Security`, `Invite` (S5-06 iskeleti) ayrı sayfa bileşenlerine ayrıldı.
  - `web/src/App.jsx` **136 satıra** indirildi (< 200 satır); mevcut testlerin kullandığı named export'lar korundu.
  - Ek yönlendirme kütüphanesi eklenmeden `window.location.pathname`, `history.pushState` ve `popstate` ile `/`, `/security/<bölüm>`, `/security/requests/<id>`, `/invite/<token>` eşlemesi eklendi.
- **Tasarımdan bilinçli sapmalar:**
  - `"Connected Server Address (Read from Settings)"` geliştirme satırı kaldırıldı.
  - `Blocked: … | Masked: … | Suspicious: … · Request ID …` ham kod satırı küçük rozetlere dönüştürüldü; istek kimliği yalnızca admin oturumunda gösterilir.
  - `"Preview · sample data"` rozeti yalnızca önizleme modunda bırakıldı.

## Neden
S5-06 (kullanıcı ekranları) ve S5-07 (admin Security ekranları) kartlarının tek tip bileşenler, net tema değişkenleri, URL yönlendirmesi ve bakımı kolay küçük dosyalar üzerinde ilerleyebilmesi için.

## Nerede
- Yeni:
  - `web/src/theme.css`, `web/src/router.js`, `web/src/format.js`
  - `web/src/components/` (`TopBar.jsx`, `Card.jsx`, `Banner.jsx`, `Badge.jsx`, `StatTile.jsx`, `Avatar.jsx`, `Button.jsx`, `Input.jsx`, `SideNav.jsx`, `StepTrack.jsx`, `ScoreBar.jsx`, `EmptyState.jsx`, `ErrorBox.jsx`, `Spinner.jsx`)
  - `web/src/pages/` (`Login.jsx`, `Chat.jsx`, `Security.jsx`, `Invite.jsx`)
  - `web/tests/s5_05.test.js`
- Değişen: `web/src/App.jsx`, `web/src/index.css`, `web/src/theme.js`, `web/src/ThemeToggle.jsx`, `web/src/AdminViews.jsx`, `web/src/Charts.jsx`, `web/src/Icon.jsx`, `web/src/SecurityExplain.jsx`, `web/src/useMotion.js`
- Değişmeyen: `web/package.json`, `web/package-lock.json`, `server/`

## Testler
- Baseline (`a6803be`, `web/`): 76 geçti, 0 başarısız.
- Sonra (`web/`): **95 geçti** (+19 yeni S5-05 kabul testi: K1–K8), 0 başarısız.
- `npm run lint`: temiz (0 hata, 0 uyarı).
- `npm run build`: temiz (`vite build`, 47 modül).
- Anahtar taraması (`xoxb-`, `ATATT`, `AIza`, `-----BEGIN`): temiz.
- Var olan hiçbir testin beklentisi değişmedi (76/76 olduğu gibi yeşil).

## Açık kalanlar
- `Invite` sayfası S5-05 kapsamı gereği temel yönlendirme/iskelet düzeyindedir; form ve API bağlaması S5-06'da tamamlanacaktır.
- Admin Security alt sayfalarının v6 API uçlarına tam hizalanması S5-07 kapsamında yapılacaktır.
