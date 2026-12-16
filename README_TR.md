<div align="center">
  <img src="apps/web/public/presspell-mark.png" width="88" align="middle" alt="Presspell logosu" />
  <img src="docs/assets/presspell-wordmark.svg" width="225" align="middle" alt="presspell" />
  <h3>Bir haber. Her yerde.</h3>
  <p>Haber odaları için daha kolay bir iş akışı.</p>
  <a href="README.md"><img src="docs/assets/button-en.svg" width="245" alt="Read the English documentation" /></a>
</div>

---

Presspell, haberleri farklı kaynaklardan alıp sosyal platformlarda dağıtım için hazırlayan, kendi sunucunuzda çalıştırabileceğiniz bir haber odası uygulamasıdır. Spell akışı kaynak yetkisini, içerik hazırlamayı, kanal kurallarını ve kalıcı yayın kuyruğunu bir araya getirir.

> **Proje durumu:** Yerel akışlar kontrollü veriler ve izole veritabanlarıyla test edildi. Gerçek hesap izinleri, cihaz kabulü, üretim güvenlik incelemesi ve ilk şartnamenin bazı bölümleri henüz tamamlanmadı. Hesapları bağlamak bütün platformlarda otomatik yayını garanti etmez.

## Özellikler

- RSS, manuel bağlantı veya imzalı CMS webhook'u ile haber alma; ilk RSS taramasında eski haberlerin yayınlanmasını önleyen başlangıç kaydı.
- Haber içeriğini ayıklama ve sürümleme, kanal kurallarını uygulama, özgün görsel ve açıklama hazırlama. Çalışma alanı kendi kaynakları için kalıcı kullanım yetkisi verebilir.
- Ağ erişimi olmayan izole Chromium ile temizlenmiş mobil haber görünümünden 1080 × 1920 PNG üretimi. Yakalama doğrulanamazsa yedek kart incelemeye bırakılır.
- Instagram ve Facebook gönderilerini resmî Meta entegrasyonuyla hazırlama; yapılandırılmış Telegram botuyla kanala bağlantı gönderme.
- Instagram hikâyesi, WhatsApp ve X için kullanıcıyla tamamlanan paylaşım akışları. Platforma göre kullanıcı işlemi gerekir.
- Açıklama seçimi için isteğe bağlı ücretsiz Gemini katmanı veya yerel Ollama. Bunlar olmadan da yerel metin işleme kullanılabilir.
- Duyarlı Türkçe web arayüzü ve Android yardımcı uygulama. iOS ve gerçek cihaz paylaşımı ek doğrulama gerektirir.

## Gereksinimler ve hızlı başlangıç

Docker Engine ve Compose ile Node.js 22 veya üzerini kurun. Kaynaktan geliştirme için pnpm 12.14.0 gerekir. Proje kökünde:

```sh
node scripts/bootstrap.mjs
docker compose up -d --build --wait
```

Bootstrap, benzersiz anahtarlar ve veritabanı parolası içeren `.env` dosyasını oluşturur; mevcut dosyanın üzerine yazmaz. [Kurulum sayfasını](http://127.0.0.1:3000/setup) açın, yerel `.env` dosyasındaki `BOOTSTRAP_TOKEN` ile ilk yöneticiyi oluşturun. Anahtarları gizli tutun. Yerel HTTP yalnız localhost içindir.

Mobil sayfa görüntüsü için `.env` içinde `PAGE_CAPTURE_ENABLED=true` ayarlayıp izole servisi başlatın:

```sh
docker compose -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline up -d --build --wait
```

Sitenin görsel ve stil alan adlarını çalışma alanı ayarlarında izinli listeye ekleyin. Desteklenmeyen düzenler ve erişilemeyen kaynaklar için kaynak ayarı veya manuel inceleme gerekebilir.

## Yapılandırma ve platform sınırları

Ayarlar'dan kaynakları, alan adlarını, Spell yetkilerini, kanal modlarını ve isteğe bağlı Meta/Gemini anahtarlarını yönetin. Meta ve Telegram hesaplarını uygulamadan bağlayın. Anahtarlar şifreli saklanır; `.env`, özel anahtarları, veritabanını ve yedekleri depoya eklemeyin. Canlı yayın başlangıçta kapalıdır.

Meta için uygun hesaplar, izinler, erişilebilir HTTPS dönüş adresi ve gerektiğinde herkese açık HTTPS medya gerekir. Uzak CMS webhook'u da erişilebilir HTTPS adresi gerektirir. Telegram botuna kanala gönderi yetkisi verilmelidir. `scripts/publish_webhook.py` imzalı istek gönderir; CMS'e otomatik eklenti kurmaz.

X için kullanıcıyla tamamlanan paylaşım kullanılır. WhatsApp Business mesajları, WhatsApp Kanalı veya Durum yayınıyla aynı değildir. Instagram bağlantı etiketi ve diğer bazı aktarımlar kullanıcı işlemi gerektirir. Paylaşım ekranının açılması gönderinin yayınlandığını göstermez. Platform kuralları, fiyatları ve kotaları değişebilir.

## Geliştirme ve test

```sh
pnpm install --frozen-lockfile
pnpm db:generate
pnpm typecheck
pnpm lint
pnpm test
```

`pnpm test:e2e`, Playwright, uygun tarayıcı ve çalışan veya derlenebilir web sunucusu gerektirir. Bazı entegrasyon testleri izole PostgreSQL ister; [test kılavuzuna](docs/TESTING.md) bakın. Gerçek hesaplara izinsiz test gönderisi yapmayın.

## Android

`JAVA_HOME` değerini tam JDK 17 dizinine, `ANDROID_HOME` ve `ANDROID_SDK_ROOT` değerlerini Android SDK dizinine ayarlayıp `pnpm mobile:apk` çalıştırın. ARM64 release paketi yalnız test için debug anahtarıyla imzalanır. Dağıtım için özel yayın anahtarı ve cihaz doğrulaması gerekir. [Mobil kurulum](docs/MOBILE.md).

## Mimari

`apps/web` Next.js arayüzü ve API'yi, `apps/worker` haber alma ve gönderim işlerini, `apps/mobile` Expo/React Native yardımcı uygulamasını içerir. Ortak paketlerde kimlik doğrulama, veri erişimi, kaynak, medya, açıklama ve yayın adaptörleri bulunur. PostgreSQL kalıcı işleri ve outbox'ı saklar; Docker Compose servisleri çalıştırır.

Ayrıntılar: [kurulum](docs/INSTALLATION.md), [Spell otomasyonu](docs/SPELL_AUTOMATION.md), [haber kaynakları](docs/NEWS_SOURCES.md), [güvenlik](docs/SECURITY.md), [işletim](docs/OPERATIONS.md).

## Lisans

Proje kodu için henüz lisans verilmemiştir (`UNLICENSED`). Üçüncü taraf bileşenlerin kendi lisansları geçerlidir.
