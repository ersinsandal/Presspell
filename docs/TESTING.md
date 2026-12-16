# Test ve doğrulama

Testler sentetik haber, yerel medya ve gerektiğinde taklit HTTP yanıtları kullanır. Kurulum, test veya önizleme sırasında gerçek sosyal hesaba gönderi yapılmamalıdır. Yerel test başarısı, Meta uygulama onayı veya gerçek cihaz/platform uyumluluğu anlamına gelmez.

## Genel komutlar

Proje kökünden:

```powershell
pnpm install --frozen-lockfile
pnpm db:generate
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

`lint` mevcut paketlerde esas olarak TypeScript denetimidir; bağımsız bir kapsamlı güvenlik veya erişilebilirlik taraması değildir. `pnpm build` web derlemesidir, Android APK üretmez. Playwright testleri varsayılan olarak derlenmiş Next sunucusu ve kullanılabilir Chromium gerektirir; sistem Chromium yolu `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` ile belirtilebilir. Geliştirme sunucusu ile ayrı çalıştırılıyorsa `PRESSPELL_EXTERNAL_WEB=1` kullanılır. Testler `/api/v1` yanıtlarını taklit ettiği yerlerde gerçek sunucu/veritabanı davranışını kanıtlamaz.

Bazı entegrasyon testleri **varsayılan test çalışmasında atlanır**. Worker testleri `PRESSPELL_INTEGRATION_TEST=true`, web veritabanı testi `PRESSPELL_INTEGRATION_DB=1`, Meta bağlantısı veritabanı testi `PRESSPELL_META_INTEGRATION=1` ile açılır. Bu bayrakları yalnız izole bir test PostgreSQL veritabanında, o test dosyasının kontrol ettiği `DATABASE_URL` koşulları ve gerekli migration uygulandıktan sonra kullanın; üretim veritabanına doğrultmayın. Testlerde veri oluşturma ve temizleme işlemleri vardır. Worker ve Meta testleri `presspell_integration_*` adlı yerel veritabanı koşulunu kontrol eder; web API testi kendi sabit test veritabanı adı koşulunu kontrol eder.

## Bu çalışmada doğrulananlar

- Altı PostgreSQL migration'ı boş, izole veritabanına uygulandı. Web 63/63 ve worker 40/40 testten geçti. Üye daveti, rol ve sahiplik değişiklikleri, parola sıfırlama, çalışma alanı sınırı, sessiz saatler, gün kotası ve isteğe bağlı metin seçimi bütçesi sınandı. Meta ve AI ağ yanıtları taklit edildi.
- Ayrı bir gerçek PostgreSQL/sentetik MP4 denemesinde Story asset GET, dosya özeti, editör onayı ve handoff sınandı; değişmiş snapshot ve dosya reddi kontrol edildi. FFmpeg ile üretilen içerik sentetiktir.
- Chrome tarayıcı testleri 14/14 geçti. 13 senaryo kontrollü API yanıtlarını kullandı. Üretim imajıyla çalışan izole PostgreSQL kurulumunda ilk hesap, giriş, kaynak, kanal ve sessiz saat ayarı, davet kabulü ve izleyici yetkileri, kural kaydı, 390 px CSV indirme ve GA4 yükleme doğrulandı.
- Yerel ARM64 Android test APK'sının v2 imzası, paket kimliği, gömülü JavaScript'i ve yerel kitaplıkları doğrulandı. Instagram aktarımı için gerçek cihaz kabulü ayrıca gerekiyor. [Mobil doğrulama](MOBILE.md)
- Gerçek Manşet Alanya örneği, canlı yayını kapalı ayrı bir PostgreSQL ortamında ve ağsız Chromium ile tek bir 1080 × 1920 PNG'ye dönüştü. Editör onayı, web önizlemesi, kaynak bağlantısının panoya kopyalanması ve dosya indirme yerelde doğrulandı.
- Veritabanı ve medya yedekleme, SHA-256 doğrulaması ve ağsız bir PostgreSQL kapsayıcısında geri yükleme tatbikatı sentetik haber, iş ve medya ile geçti.
- Güvenlik güncellemelerinin ardından üretim imajında beş migration ve API/worker denemeleri internete kapalı PostgreSQL ağında yeniden geçti. Canlı bir Manşet Alanya makalesi için salt okuma önizlemesi çalıştırıldı.
- 8 Aralık 2026'da kaynak keşif denemesinde dokuz RSS adayı doğrulandı; hiçbir feed etkinleştirilmedi. Bu sonuç daha sonra sitenin erişilebilirliğini veya içerik düzenini garanti etmez.
- Expo yerel modül autolinking çözümlemesi Android ve iOS modüllerini buldu. Android SDK/adb ve gerçek cihaz bulunmadığından APK/native test ve Instagram/X uygulama aktarımı yapılmadı; iOS derleme de yapılmadı.

Build devam ediyorsa tamamlanmış saymayın. Tarayıcı ve veritabanı fixture sonuçlarını canlı platform testi olarak raporlamayın.

## Gerçek cihaz ve isteğe bağlı platform kabulü

Android'de APK'yı yetkili cihaza kurup güvenilir HTTPS sunucuyla eşleştirin. PNG önizlemesini, FileProvider URI'sini, Instagram'a geçişi, elle eklenen Bağlantı etiketini ve manuel onayı doğrulayın. iOS derlemesi ve pano davranışı için macOS ve iPhone gerekir. Sentetik içerik ve yetkili test hesabı kullanın. Operatör açıkça istemedikçe Instagram'daki son paylaşım düğmesine basmayın. Cihaz, işletim sistemi ve Instagram sürümünü sonuçla birlikte kaydedin. [Mobil kurulum](MOBILE.md)
