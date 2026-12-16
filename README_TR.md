<div align="center">
  <img src="apps/web/public/presspell-mark.png" width="100" align="middle" alt="Presspell logosu" />
  <img src="docs/assets/presspell-wordmark.svg" width="255" align="middle" alt="presspell" />

  <h1>Haber merkezinizin sıradaki adımı, daha kolay.</h1>

  <p><strong>Bir haber. Tek iş akışı. Dünyalarca kanal.</strong></p>
  <p>Presspell; haber keşfini, görsel hazırlamayı ve sosyal medya dağıtımını kendi sunucunuzda çalışan tek bir haber merkezinde buluşturur.</p>

  <a href="README.md"><img src="docs/assets/button-en.svg" width="245" alt="Read the English documentation" /></a>

  <br /><br />
  <img src="https://img.shields.io/badge/Haber%20merkezi-Kendi%20sunucunuzda-5b3de4?style=for-the-badge" alt="Kendi sunucunuzda haber merkezi" />
  <img src="https://img.shields.io/badge/%C4%B0%C5%9F%20ak%C4%B1%C5%9F%C4%B1-Spell-315cf2?style=for-the-badge" alt="Spell iş akışı" />
  <img src="https://img.shields.io/badge/Hik%C3%A2ye-1080%20%C3%97%201920-7d32d9?style=for-the-badge" alt="1080 çarpı 1920 hikâye" />
  <br />
  <img src="https://img.shields.io/badge/Next.js-Web%20%26%20API-20243d?style=flat-square&logo=nextdotjs" alt="Next.js" />
  <img src="https://img.shields.io/badge/PostgreSQL-Kal%C4%B1c%C4%B1%20%C4%B0%C5%9Fler-4169e1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Docker-Compose-2496ed?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose" />
  <img src="https://img.shields.io/badge/Expo-Mobil%20Yard%C4%B1mc%C4%B1-1b1f35?style=flat-square&logo=expo" alt="Expo" />
</div>

---

## Uygulamadan görüntüler

<table>
  <tr>
    <td align="center"><strong>Haber merkezi</strong><br /><img src="docs/assets/screenshots/newsroom-mobile.png" width="260" alt="Mobil haber merkezi ve haber listesi" /></td>
    <td align="center"><strong>Haber paylaşımı</strong><br /><img src="docs/assets/screenshots/sharing-mobile.png" width="260" alt="Haber paylaşımı ve Spell girişi" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Platform seçimi</strong><br /><img src="docs/assets/screenshots/platforms-mobile.png" width="260" alt="Platform seçimi ve paylaşım kontrolleri" /></td>
    <td align="center"><strong>Spell modu</strong><br /><img src="docs/assets/screenshots/spell-mobile.png" width="260" alt="Spell modu ve hazırlanmış kanal işlemleri" /></td>
  </tr>
</table>

---

## Haber merkeziniz daha iyi bir iş akışını hak ediyor

Bir haber bir kez yazılır; ancak etrafındaki işler çoğu zaman burada bitmez. Editör bağlantıyı alır, doğru fotoğrafı bulur, dikey bir görsel hazırlar, açıklamayı uyarlar, platformlar arasında geçiş yapar ve sonunda neyin gerçekten paylaşıldığını takip eder. Presspell bu adımları tek bir çalışma alanında bir araya getirir; gazeteci haberine odaklanırken sistem tekrarlanan hazırlık işlerini üstlenir.

**Presspell basit bir fikir etrafında tasarlandı:** Yayımlanmış bir haberi kaynağından almak, kanallara uygun içeriklere dönüştürmek ve sıradaki işlemi anlaşılır hâle getirmek. RSS, elle yapıştırılan bağlantı ve imzalı webhook aynı iş akışına beslenir. Spell işleri bir araya getirirken her platformun gerçek koşulları korunur.

> [!IMPORTANT]
> Presspell aktif olarak geliştirilen bir uygulamadır. Yerel iş akışları kontrollü veriler ve izole veritabanlarıyla test edildi; ancak gerçek hesap izinleri, mobil cihaz kabulü, üretim güvenlik incelemesi ve ilk şartnamenin bazı bölümleri hâlâ açıktır. Otomasyon platform yeteneklerine, kimlik bilgilerine, ayarlara ve izinlere bağlıdır; hesap bağlamak her kanalda otomatik yayın anlamına gelmez.

## İçindekiler

- [Presspell deneyimi](#presspell-deneyimi)
- [Spell modu](#spell-modu)
- [Kanallar ve kullanım sınırları](#kanallar-ve-kullanım-sınırları)
- [Mimari ve veri akışı](#mimari-ve-veri-akışı)
- [Teknoloji yığını](#teknoloji-yığını)
- [Başlangıç](#başlangıç)
- [Haber merkezinizi bağlayın](#haber-merkezinizi-bağlayın)
- [Güvenlik ve işletim yaklaşımı](#güvenlik-ve-işletim-yaklaşımı)
- [Mobil yardımcı uygulama](#mobil-yardımcı-uygulama)
- [Geliştirme ve test](#geliştirme-ve-test)
- [Depo yapısı](#depo-yapısı)
- [Proje durumu ve belgeler](#proje-durumu-ve-belgeler)

---

## Presspell deneyimi

### Haberi içeri alın

- **RSS izleme**, yapılandırılmış ve doğrulanmış akışlardaki yeni haberleri keşfeder. İlk başlangıç kaydı mevcut haberleri topluca yeni yayın olarak göndermez.
- **Manuel bağlantı**, editörün yayımlanmış bir URL'yi doğrudan eklemesini sağlar. İşleme öncesinde kaynak ve alan adı kontrolleri uygulanır.
- **İmzalı webhook**, HMAC imzası, zaman kontrolü ve olay tekilleştirmesiyle CMS olayını kabul eder. Bunun için CMS tarafında gerçek entegrasyon gerekir; bu mümkün değilse RSS kullanılabilir.
- **İçerik ayıklama ve sürümleme**, haber metnini, kaynak bilgilerini ve güncel sürümü saklayarak hazırlanan işlerin doğru haberle karşılaştırılmasını sağlar.

### Kanallara uygun içerikleri hazırlayın

- **Hikâye görseli:** İsteğe bağlı capture profili, temizlenmiş mobil haber görünümünü ağdan izole Chromium ortamında 1080 × 1920 PNG olarak üretir. Başlık ve öncü görsel kontrol edilir; güvenilir yakalama yapılamazsa incelenebilir yedek kart hazırlanır.
- **Özgün fotoğraf ve açıklama:** Instagram gönderisi hazırlığında haber görseli kullanılır. Uzun metin, açıklama sınırına sığması için kaynak cümlelerinden seçim yapılarak kısaltılabilir. İsteğe bağlı Gemini ücretsiz katmanı veya yerel Ollama işletmeci tarafından yapılandırılır; bunlar olmadan yerel metin işleme de vardır.
- **Kaynak bazlı yetki:** Çalışma alanı, yayımlamaya yetkili olduğu kaynaklar için kalıcı hak tanımlayabilir. Böylece uygun yeni işlerde aynı görsel hakkı sorusu tekrarlanmaz; inceleme ve politika kontrolleri korunur.
- **Görünür sonuçlar:** Hazırlık, inceleme, planlama, uygulamaya aktarım, yayın ve sonucu belirsiz işler ayrı durumlarla gösterilir. Haricî paylaşım ekranının açılması, yayın kanıtı sayılmaz.

### Kontroller elinizin altında

Presspell; sade bir haber ekranını kaynak, sosyal hesap, kanal tercihi, Spell, ekip ve sistem durumu ayarlarıyla birleştirir. Yetkili kullanıcılar gerektiğinde taslağı inceleyebilir ve haber veya kanalın ihtiyaç duyduğu ayarları değiştirebilir.

## Spell modu

**Spell, “bir haber, her yerde” yaklaşımının koordinasyon katmanıdır.** Bir habere ait uygun işleri bir araya getirir, kanal durumlarını gösterir ve kullanılabilir sonraki işlem için doğrudan eylemler sunar.

1. **Haber gelir:** RSS, manuel bağlantı veya doğrulanmış CMS olayı kullanılır.
2. **Worker hazırlar:** Yapılandırılmış kaynak ve kurallara göre içerik, medya ve kanal işleri oluşturulur.
3. **Spell sonraki adımı gösterir:** Uygun otomatik işleri onaylama, desteklenen paylaşım ekranını açma ya da gereken kurulum/incelemeyi gösterme.
4. **Sistem sonucu takip eder:** Platformdan doğrulanmayan bir işlem başarılıymış gibi gösterilmez.

Kalıcı kaynak yetkisi, uygun yeni işlerde aynı görsel hakkı sorusunu tekrarlamadan hazırlığa izin verebilir. Kaldırılan veya değişen haberler, geçersiz medya, açık inceleme kuralları, zamanlama kısıtları ve eksik hesap izinleri ayrıca ele alınır. Otomatik canlı yayın başlangıçta kapalıdır.

## Kanallar ve kullanım sınırları

| Hedef | Presspell akışı | Platforma veya işletmeciye bağlı kalanlar |
| --- | --- | --- |
| **Instagram gönderi** | Özgün görsel ve açıklama hazırlanır; uygun bağlı hesaplarda resmî Meta yayın yolu veya yapılandırılmış yardımcı paylaşım kullanılır. | API yayını için Meta izinleri, uygun hesap türü ve herkese açık HTTPS medya; yardımcı aktarım için uyumlu cihaz gerekir. |
| **Instagram hikâye** | Dikey PNG hazırlanır ve desteklenen cihaz paylaşım akışı sunulur. Android yardımcı uygulamada Story köprüsü bulunur. | Kullanılabilirlik cihaz ve Instagram kurulumuna bağlıdır; tıklanabilir bağlantı etiketi ve son yayın kullanıcıya aittir. |
| **Facebook sayfası** | Sayfa fotoğrafı veya bağlantı işi hazırlanır ve resmî Meta entegrasyonu kullanılır. | Yetkilendirilmiş sayfa, gerekli izinler ve canlı yayın yapılandırması gerekir. |
| **Telegram kanalı** | Haber bağlantısı yapılandırılmış bot için kuyruğa alınır. | Botun kanala gönderi yetkisi olmalı; canlı yayın ve çalışma alanı kontrolleri gönderime izin vermelidir. |
| **WhatsApp durum** | Hikâye görseli desteklenen cihazın paylaşım mekanizmasına sunulur ve bağlantı kopyalanmaya çalışılır. | Hedefi kullanıcı seçer ve durumu tamamlar; davranış cihaz ve uygulamaya göre değişir. |
| **WhatsApp kanalı** | Kayıtlı kanal adresi açılır ve haber bağlantısı kopyalanmaya çalışılır. | Kullanıcı bağlantıyı yapıştırıp gönderir. Business mesajlaşma API'si Kanal veya Durum yayınının karşılığı değildir. |
| **X** | Hazırlanan içerik ve bağlantıyla X paylaşım ekranı açılır. | Gönderiyi kullanıcı X'te tamamlar; ekranı açmak yayınlandığını doğrulamaz. |

Cihazın paylaşım menüsü her tarayıcıda bulunmayabilir ve hedef uygulama her veri biçimini kabul etmeyebilir. Platform API'leri, kotalar, onay süreçleri ve ücretler değişebilir. Presspell bütün kanallar için sıfır hesap riski veya garantili ücretsiz otomatik yayın vaat etmez.

## Mimari ve veri akışı

```mermaid
flowchart LR
    RSS["RSS akışları"] --> INGEST["Kaynak alımı"]
    URL["Manuel haber bağlantısı"] --> INGEST
    CMS["İmzalı CMS webhook'u"] --> INGEST
    INGEST --> CONTENT["Ayıkla ve sürümle"]
    CONTENT --> DB[("PostgreSQL\nhaberler · işler · outbox")]
    DB --> WORKER["Hazırlama ve yayın worker'ı"]
    WORKER --> CAPTURE["İzole Chromium\n9:16 PNG"]
    WORKER --> SPELL["Spell çalışma alanı"]
    SPELL --> API["Meta / Telegram\nyapılandırılmış API"]
    SPELL --> HANDOFF["X / Story / WhatsApp\nyardımcı paylaşım"]
    MOBILE["Mobil yardımcı"] --> HANDOFF
```

Worker ve web uygulaması iş kurallarını ayrı ayrı kopyalamak yerine ortak alan paketlerini kullanır. PostgreSQL işleri ve outbox olaylarını kalıcı tutar. Capture konteynerinin ağ erişimi yoktur; uygulama izin verilen kaynak içeriğini izole oluşturucuya göndermeden önce hazırlar ve temizler. Gönderim korumaları, yeniden denenebilir yerel işleri sonucu belirsiz dış işlemlerden ayırır.

## Teknoloji yığını

| Katman | Teknoloji | Görev |
| --- | --- | --- |
| Web ve API | Next.js, React, TypeScript | Haber ekranı, ayarlar, API ve editör akışları |
| Arka plan | TypeScript worker | Haber alma, hazırlama, planlama ve gönderim |
| Veri | PostgreSQL, Prisma | Çalışma alanları, haberler, medya, işler ve outbox |
| Medya | Chromium, FFmpeg | İzole sayfa yakalama ve medya işleme |
| Mobil | Expo, React Native | Yardımcı uygulama ve Android yerel paylaşım köprüsü |
| Çalıştırma | Docker Compose | Yerel servisler, migration ve isteğe bağlı capture profili |
| Doğrulama | Vitest, Playwright | Birim, entegrasyon ve tarayıcı kontrolleri |

## Başlangıç

### Gereksinimler

- Docker Engine ve Docker Compose.
- Bootstrap betiği için Node.js 22 veya üzeri.
- Kaynaktan geliştirme ve test için pnpm 12.14.0.
- Yeterli kalıcı depolama ve ağ erişimine sahip bir sistem.

### 1. İlk yapılandırma ve başlatma

```sh
node scripts/bootstrap.mjs
docker compose up -d --build --wait
```

Bootstrap betiği bağımsız anahtarlar ve veritabanı parolasıyla yerel `.env` dosyasını oluşturur. Mevcut dosyanın **üzerine yazmaz**. Bu dosyayı gizli tutun; `.env.example` kendi sırlarınızı içermeden yapılandırma alanlarını belgeler.

### 2. İlk yöneticiyi oluşturun

[http://127.0.0.1:3000/setup](http://127.0.0.1:3000/setup) adresini açın; yerel `.env` içindeki `BOOTSTRAP_TOKEN` ile yönetici hesabını oluşturun. Varsayılan Compose bağlantısı yalnız bu bilgisayarda dinler. Yerel HTTP geliştirme kolaylığıdır; diğer cihazlar ve dış dönüş adresleri için doğru yapılandırılmış HTTPS gerekir.

### 3. Mobil haber görünümünü etkinleştirin

`.env` içinde `PAGE_CAPTURE_ENABLED=true` ayarlayın ve izole capture profilini başlatın:

```sh
docker compose -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline up -d --build --wait
```

Gazetenin izin verilen görsel ve stil alan adlarını Ayarlar bölümüne ekleyin. Bazı site düzenleri, erişilemeyen kaynaklar veya onay ekranları güvenilir yakalamayı engelleyebilir ve inceleme ya da kaynak yapılandırması gerektirebilir.

## Haber merkezinizi bağlayın

1. **Ayarlar** üzerinden yayın kaynağını, izin verilen alan adlarını ve doğrulanmış RSS akışını yapılandırın.
2. Gerekli haklara sahipseniz kaynak bazlı kalıcı yetkiyi ve istediğiniz Spell davranışını ayarlayın.
3. Meta ve/veya Telegram bağlantılarını kurup kullanacağınız kanal modlarını seçin.
4. Otomatik gönderim için platforma özgü izinleri tamamlayın ve canlı yayını açıkça yapılandırın.
5. Meta'nın istediği durumlarda herkese açık HTTPS dönüş adresi ve medya sağlayın. Uzak CMS webhook'u da dışarıdan erişilebilir HTTPS gerektirir.

Meta App ID/secret ve isteğe bağlı Gemini ayarları uygulamadan girilebilir. Telegram için bot anahtarı ve kanal hedefi gerekir. Ücretsiz yapay zekâ kullanımı sağlayıcının uygunluk, kota ve faturalandırma koşullarına bağlıdır; Presspell bunları bağımsız olarak garanti edemez. [Spell otomasyonu](docs/SPELL_AUTOMATION.md), [Meta kurulumu](docs/META_SETUP.md) ve [ücretsiz metin işleme](docs/AI_FREE_ONLY.md).

## Güvenlik ve işletim yaklaşımı

- **Çalışma alanı sınırı ve roller:** Kimlik doğrulanmış işlemler çalışma alanı ve üye yetkileri kapsamında yürütülür.
- **Korunan kimlik bilgileri:** Uygulamanın yönettiği sırlar şifreli saklanır; oturum, yetki ve durum değiştiren işlem kontrolleri uygulanır.
- **Sınırlı kaynak erişimi:** Kaynak ve medya alan adları izinli listeyle sınırlandırılır; ağ alımında adres ve yönlendirmeler kontrol edilerek SSRF riski azaltılır.
- **İzole yakalama:** Oluşturucu konteyner ağ bağlantısı olmadan çalışır ve temizlenmiş girdi alır.
- **Sürüme bağlı işlemler:** Onaylar işin anlık görüntüsüne bağlıdır; değişen içerik sessizce eski onayla işlem görmez.
- **İşletim görünürlüğü:** Sağlık uçları, kayıtlar, denetim olayları, kuyruklar ve yedek araçları inceleme ve kurtarmayı destekler. Dış gönderimin sonucu bilinmiyorsa otomatik olarak başarılı varsayılmaz.

Bu kontroller bağımsız üretim güvenlik incelemesinin yerine geçmez. `.env`, özel anahtarları, medya volume'larını veya yedekleri commit'lemeyin. Şifreleme anahtarlarını korudukları verilerden ayrı ve güvenli biçimde yedekleyin.

## Mobil yardımcı uygulama

`apps/mobile` altındaki yardımcı uygulama Expo ve React Native ile geliştirilmiştir. Cihaz eşleştirme ve hazırlanmış içerik akışlarını destekler; Android yerel modülü paylaşım entegrasyonları sağlar. Erişilebilir HTTPS sunucusu ve cihaz eşleştirmesi gerekir.

```sh
pnpm install --frozen-lockfile
pnpm mobile:apk
```

APK komutu tam **JDK 17** ve Android SDK gerektirir; önce `JAVA_HOME`, `ANDROID_HOME` ve `ANDROID_SDK_ROOT` ayarlanmalıdır. Üretilen ARM64 release paketi test amacıyla yerel debug anahtarı kullanır; genel dağıtım için değildir. Özel yayın anahtarı ve gerçek cihaz kabulü gerekir. iOS için macOS/Xcode gerekir ve iOS henüz doğrulanmamıştır. [Mobil kılavuz](docs/MOBILE.md)

## Geliştirme ve test

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm typecheck
pnpm lint
pnpm test
pnpm test:e2e
```

Playwright için uygun tarayıcı ve çalışan veya derlenebilir web sunucusu gerekir. Bazı entegrasyon testleri isteğe bağlıdır ve ayrı yapılandırılmış **izole test veritabanı** ister. Taklit sağlayıcı yanıtları ve yerel testler, gerçek platform onayını veya gerçek cihaz davranışını kanıtlamaz. Gerçek hesaplara açık izin olmadan test gönderisi yapmayın. [Test kılavuzu](docs/TESTING.md)

Yararlı yerel kontroller:

```sh
docker compose ps --all
docker compose logs --tail=100 web
docker compose logs --tail=100 worker
```

`/health/live` web sürecini, `/health/ready` web/veritabanı hazırlığını kontrol eder; ikisi de sosyal hesapların veya haricî gönderimin tek başına sağlıklı olduğunu kanıtlamaz. Güncellemelerden önce veritabanı ve medyayı yedekleyin. [İşletim ve kurtarma](docs/OPERATIONS.md)

## Depo yapısı

```text
apps/
  web/                 Next.js haber merkezi ve API
  worker/              Haber alma, hazırlama ve gönderim worker'ı
  mobile/              Expo yardımcı ve yerel paylaşım modülü
packages/
  auth/                Kimlik doğrulama ve gizli bilgi işlemleri
  captions/            Açıklama hazırlama
  core/                Ortak kurallar, politikalar ve zamanlama
  db/                  Prisma şeması, migration ve veri erişimi
  media/               Medya hazırlama ve oluşturma
  publishing/          Platform yayın adaptörleri
  sources/             RSS, haber ayıklama ve güvenli alım
infra/                 Konteyner, HTTPS ve capture yapılandırması
scripts/               Bootstrap, yedek ve webhook yardımcıları
docs/                  Kurulum, işletim ve platform kılavuzları
tests/                 Tarayıcı ve mobil testleri
```

## Proje durumu ve belgeler

Presspell, sade bir haber merkezi için çalışan yerel servisleri ve test edilmiş iş akışı bileşenleriyle kapsamlı bir temel sunar. Gerçek platform izinleri, cihaz paylaşımı ve daha geniş işletim/güvenlik doğrulaması dahil olmak üzere ilk gereksinimlerin tamamının üretim kabulü devam etmektedir.

| Kılavuz | İçerik |
| --- | --- |
| [Kurulum](docs/INSTALLATION.md) | Compose, bootstrap, HTTPS ve dağıtım önkoşulları |
| [Spell otomasyonu](docs/SPELL_AUTOMATION.md) | Kalıcı kaynak yetkisi, RSS, webhook ve yayın sınırları |
| [Haber kaynakları](docs/NEWS_SOURCES.md) | Kaynak keşfi ve yapılandırması |
| [Meta kurulumu](docs/META_SETUP.md) | Hesap bağlantısı ve Meta önkoşulları |
| [Mobil yardımcı](docs/MOBILE.md) | Eşleştirme, derleme ve paylaşım sınırları |
| [Güvenlik](docs/SECURITY.md) | Güvenlik modeli ve bildirim bilgileri |
| [Test](docs/TESTING.md) | Test komutları ve izolasyon koşulları |
| [İşletim](docs/OPERATIONS.md) | Sağlık, yedekleme ve kurtarma uygulamaları |

## Lisans

Proje kodu şu anda **UNLICENSED** durumundadır. Bu deponun herkese açık olması tek başına kodu kullanma, değiştirme veya yeniden dağıtma lisansı vermez. Üçüncü taraf bileşenlerin kendi lisansları geçerlidir.

---

<div align="center"><strong>Presspell</strong><br />Bir haber. Tek iş akışı. Dünyalarca kanal.</div>
