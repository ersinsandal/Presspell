# Presspell işletimi

`docker compose ps --all` PostgreSQL, web ve worker sağlığını gösterir. Bir defalık `migrate` servisi başarıyla tamamlandığında `Exited (0)` görünür. Web'in `/health/live` ucu süreci, `/health/ready` ucu veritabanı erişimini kontrol eder. Worker sağlık denetimi son 90 saniyede güncellenen sinyali ve son dört dakikada tamamlanan çalışma döngüsünü veya yeni başlangıcı doğrular. Worker durduğunda RSS taraması ve bekleyen hazırlık işleri ilerlemez.

`docker compose logs --tail=100 worker` ve `docker compose logs --tail=100 web` ile son çıktıyı inceleyin. Compose yerel logları 10 MB boyutunda en fazla üç dosyaya döndürür. **Ayarlar → Sistem sağlığı** worker döngüsünü, FFmpeg, boş disk, RSS ve Meta hesap durumlarını gösterir. **Paylaşım → Bildirimler** hazır işleri, gerekli incelemeleri, sonucu belirsiz işleri ve tekrarlanan RSS hatalarını gösterir. Yayımlama sonucu belirsizse gerçek hesabı kontrol edin ve iş ayrıntısındaki yönetici uzlaştırmasına kanıt ve gerekçe girin.

## Yedek alma ve geri yükleme tatbikatı

Proje kökünden çalıştırın. `create` komutu varsayılan olarak `backups/presspell-<tarih>-<kimlik>` oluşturur ve başarıyla tamamladığı dizini yazdırır. Komutlar için Node.js 22 ve çalışan Docker gerekir.

```powershell
node scripts/backup.mjs create
node scripts/backup.mjs verify "backups/<yedek-dizini>"
node scripts/backup.mjs restore-test "backups/<yedek-dizini>"
node scripts/backup.mjs daily backups
node scripts/backup.mjs retention backups
```

Yedekleme PostgreSQL'i açık tutar, çalışmakta olan web ve worker'ı tutarlılık için geçici olarak durdurur ve kopyalama tamamlandığında yeniden başlatır. İşlem kapsamına `pg_dump` arşivi, medya dosyaları ve SHA-256 manifesti girer. `.env` ve şifreleme/imzalama anahtarlarını işletmeci ayrı korur. Yedek özel haber, hesap ve kullanıcı bilgileri içerebilir. Erişimi kısıtlayın ve ayrı, güvenilir depolamada şifreli kopyasını tutun.

Geri yükleme tatbikatı ağ bağlantısı ve host volume'u bulunmayan bir PostgreSQL kapsayıcısı oluşturur. Arşivi ve medyayı doğrular, arşivden migration/iş/haber/medya kayıtlarını kontrol eder, kopyada canlı yayını kapatır ve geçici kapsayıcıyı kaldırır. Tatbikatta 1 GiB geçici PostgreSQL alanı ayrılır. Büyük yedekler daha fazla geçici alan gerektirir. Çalışan kuruluma yerinde geri yükleme henüz desteklenmiyor.

`daily` o gün doğrulanmış yedek yoksa yeni yedek oluşturur. `retention` yedi günlük ve dört eski haftalık saklama planını gösterir. Planı inceledikten sonra temizliği başlatmak için `--prune` eklenebilir. Yedek kökünde yazma yetkisini güvenilir operatörle sınırlayın. İşletim sistemi zamanlaması oluşturulmadı. HTTPS profili kullanıldığında yedek komutlarında da aynı Compose dosyalarının seçili olması için `COMPOSE_FILE` ve `COMPOSE_PROFILES` değerlerini ayarlayın.

## Güncelleme ve arıza

1. Güncelleme öncesi yedek alıp tatbikatı çalıştırın ve mevcut uygulama sürümünü kaydedin.
2. `docker compose up -d --build --wait` ile güncelleyin. `docker compose ps --all` ve `/health/ready` sonuçlarını kontrol edin.
3. Kapsayıcıları durdurup tekrar açmak gerektiğinde `docker compose stop` ve `docker compose up -d --wait` kalıcı volume'ları korur. `docker compose down --volumes` veritabanı ve medya volume'larını siler.
4. Şema değiştiyse eski imaja dönmeden önce sürüm uyumunu kontrol edin. Arızalı kurulumun verilerini koruyun ve kurtarma yedeğini ayrı ortamda doğrulayın. Canlı yayın için onaylı iş ve medya doğrulaması gerekir. [Meta kurulumu](META_SETUP.md)
