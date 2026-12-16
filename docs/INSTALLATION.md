# Kurulum ve işletim başlangıcı

Presspell'in yerel Compose kurulumu, veritabanına bağlı web arayüzü ve worker'ı doğrulandı. Üretim kabulü için gerçek sayfa ekran görüntüsü, tam otomasyon kuralları ve gerçek cihaz/platform kabulü açık. Gerçek sosyal hesaba test gönderisi yapılmadı.

## Gereksinimler

- Yerel Compose kurulumu için Node.js 22 ve Docker Engine ile Compose kullanın. Kaynaktan geliştirme için ayrıca pnpm 12.14.0 gerekir. Compose worker imajı FFmpeg ve yazı tiplerini içerir.
- Windows'ta Linux kapsayıcıları için uygun Docker/WSL2 kurulumuna ihtiyaç vardır. Docker Desktop'ın lisans koşullarını kendi kullanımınız için kontrol edin.
- Mobil derleme için ayrıca Android SDK/JDK gerekir. iOS yerel derlemesi için macOS ve Xcode gerekir; ayrıntılar [MOBILE.md](MOBILE.md) içindedir.
- Uygulamanın sürekli çalışması için açık bir bilgisayar, kalıcı depolama, ağ ve elektrik gerekir. Presspell zorunlu ücretli API veya abonelik istemez; donanım ve bağlantı giderleri yine de olabilir.

## Yerel deneme

Proje kökünde aşağıdaki komutlar bağımlılıkları ve ilk yapılandırmayı hazırlar. `bootstrap.mjs` mevcut `.env` dosyasını **değiştirmez**; örnek dosyayı önceden `.env` adıyla kopyalamayın. Mevcut yapılandırma varsa güvenle koruyup elle inceleyin.

```powershell
node scripts/bootstrap.mjs
docker compose config --quiet
docker compose up -d --build --wait
```

Bootstrap, bağımsız rastgele anahtarlar ve PostgreSQL parolası oluşturur; `BOOTSTRAP_TOKEN` değerini bir defalık kurulum ekranında kullanın. `.env` ve yedeklerini paylaşmayın. Bu betik yerel HTTP denemesi için `ALLOW_INSECURE_LOCALHOST=true` ayarlar; bu istisnayı uzaktan erişim için kullanmayın. İlk kez açıldığında `http://localhost:3000/setup` adresinde en az 12 karakterli yönetici parolası oluşturulur. Kurulum bir kez tamamlanır; herkese açık kayıt yoktur.

Compose `db`, bir defalık `migrate`, `web` ve `worker` servislerini ve kalıcı PostgreSQL/medya volume'larını tanımlar. Web `127.0.0.1:3000` üzerinden erişilir. PostgreSQL kapsayıcı ağı içinde kalır. Migration servisi başarıyla tamamlandığında web ve worker başlar.

Hizmet ve hata incelemesi:

```powershell
docker compose ps --all
docker compose logs --tail=100 web
docker compose logs --tail=100 worker
docker compose logs --tail=100 migrate
```

Yalnız web sürecinin yaşadığını kontrol etmek için `http://localhost:3000/health/live`, veritabanına hazır oluşunu kontrol etmek için `/health/ready` kullanılabilir. Bunlar sosyal hesap, medya veya worker sağlığının tam doğrulaması değildir.

## HTTPS ve dış erişim

Varsayılan HTTP kurulumu bu bilgisayardaki web erişimi içindir. Başka cihazlardan erişim gerektiğinde `infra/compose.https.yml`, web'in doğrudan host portunu kaldırır ve TLS'yi Caddy'de sonlandırır. Caddy, gelen `X-Forwarded-Proto`, `X-Forwarded-For` ve `X-Forwarded-Host` değerlerini istemciden almaz. Uygulama sağlığı dışında veritabanı ve worker için host portu açılmaz. [Caddy ters vekil başlıkları](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

Mevcut alan adınızın DNS kaydını ve ağ erişimini operatör olarak hazırladıktan sonra `.env` içindeki `PRESSPELL_HTTPS_HOST` alanına şema veya port içermeyen bu adı yazın. `PRESSPELL_BIND_IP` varsayılan olarak yalnız `127.0.0.1` adresini dinler. Başka ağlardan erişim istediğinizde uygun host ağ arayüzünün IP adresini bilinçli olarak seçin. HTTPS profilini aynı dosya bileşimiyle çalıştırın:

```powershell
docker compose -f docker-compose.yml -f infra/compose.https.yml --profile https config --quiet
docker compose -f docker-compose.yml -f infra/compose.https.yml --profile https up -d --build --wait
```

Genel sertifika ve Meta medya erişimi için alan adının doğru çözülmesi ve standart 80/443 portlarından gelen erişimin operatör tarafından sağlanması gerekir. Caddy, localhost veya LAN IP adresi için kendi CA sertifikasını oluşturabilir. PWA veya mobil istemci kullanılacaksa cihazın o sertifika otoritesine güvenmesi gerekir. LAN'daki bir adres Meta'nın internetten erişebildiği medya adresi değildir. Profil yönlendiriciyi, güvenlik duvarını veya DNS'i değiştirmez. [Otomatik HTTPS koşulları](https://caddyserver.com/docs/automatic-https)

Meta kullanılacaksa `.env` içinde `PUBLIC_MEDIA_BASE_URL` değerini gerçekten genel erişilebilir HTTPS kökü olarak ayarlayın. Ayrı bir yetkili vekil kullanılacaksa `APP_BASE_URL` ile giriş adresini eşleştirin. `TRUST_PROXY=true` yalnızca istemcinin başlıklarını temizleyen vekil web'e tek erişim yolu olduğunda kullanılmalıdır.

Meta uygulaması, izinler ve erişilebilir medya adresi operatör tarafından sağlanır. Instagram Akış ve Facebook fotoğraf bağdaştırıcıları, taklit HTTP yanıtlarıyla doğrulandı. Canlı yayın anahtarı varsayılan olarak kapalıdır. [Meta kurulumu](META_SETUP.md)

## Veriler, güncelleme ve kurtarma

`postgres_data` veritabanını, `media_data` üretilen dosyaları tutar. Güncellemeden önce `node scripts/backup.mjs create` ile yedek alın ve `node scripts/backup.mjs restore-test <yedek>` ile ayrı bir PostgreSQL kapsayıcısında deneyin. Şifreleme ve imzalama anahtarlarını yedekten ayrı koruyun. Otomatik saklama ve çalışan sistemin üzerine geri yükleme akışları açık. [İşletim kılavuzu](OPERATIONS.md)

Kaynak ayarları için [NEWS_SOURCES.md](NEWS_SOURCES.md), kullanıcı akışı için [EDITOR_GUIDE_TR.md](EDITOR_GUIDE_TR.md), doğrulama sınırları için [TESTING.md](TESTING.md) ve güvenlik açıkları için [SECURITY.md](SECURITY.md) dosyasına bakın.
