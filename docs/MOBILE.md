# Mobil yardımcı uygulama

Mobil kaynak kodu `apps/mobile` içindedir. Expo Go, yerel Story köprüsünü içermez; geliştirme istemcisi veya yerel derleme gerekir. Sunucu adresi uygulamaya gömülmez; girişte HTTPS adresi ve kısa ömürlü tek kullanımlık cihaz kodu girilir. Belirteçler işletim sisteminin güvenli deposunda saklanır. Sunucu hesabını ve cihazı iptal etmek için web yönetimi gerekir.

Cihaz API'si için `APP_BASE_URL` HTTPS olmalı ve `TRUST_PROXY=true` yalnızca web sürecinin önünde güvenilir bir TLS ters vekili varsa ayarlanmalıdır. Bu vekil istemcinin gönderdiği `X-Forwarded-Proto` değerini kaldırıp kendi `https` değerini yazmalıdır. Web sürecine vekili atlayarak erişim engellenmelidir; aksi takdirde istemciler güvenlik sınırını aşabilir. Yerel düz HTTP eşleştirme için kabul edilmez.

## Android derlemesi ve mevcut doğrulama



APK oluşturmak için Node 22, pnpm, `java`, `javac` ve `jlink` içeren tam JDK 17 ile Android SDK platform 36, build-tools 35 ve 36, CMake 3.22.1 ve NDK 27.1.12297006 gerekir. Android SDK lisansları kabul edilmiş olmalıdır. Proje kökünden:

```powershell
pnpm install --frozen-lockfile
$env:JAVA_HOME = 'C:\path\to\full-jdk-17'
$env:ANDROID_HOME = 'C:\path\to\Android\Sdk'
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
pnpm mobile:apk
```

Betik Expo prebuild yapar ve bağımsız ARM64 release APK'yı `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` yoluna üretir. Windows'ta uzun pnpm yollarından kaynaklanan Ninja sorununu önlemek için kısa native derleme dizini kullanır. Başka mimariler bu komutun ürettiği pakette bulunmaz. Android Studio'nun veya IntelliJ'nin her Java çalışma ortamı tam JDK değildir; `jlink` eksikse betik durur. Bu bilgisayarda resmî Temurin 17 arşivi SHA-256 ile doğrulandı; `pnpm mobile:apk` bu tam JDK 17 ile başarıyla çalıştırıldı. Üretilen APK için v2 imzası, paket adı, ARM64 kütüphaneleri ve gömülü JavaScript ayrıca kontrol edildi.

Sunucuda eşleştirme, yenileme, iptal, gelen kutusu, medya, onay ve handoff uçları bulunur; bunların mobil cihazla uçtan uca doğrulaması yapılmadı. iOS yerel dağıtımı macOS, Xcode, cihaz ve Apple imzalama koşulları gerektirebilir; derlenmedi, cihazda denenmedi veya mağazada yayımlanmadı.

## Editör akışı

Yetkili yönetici sunucuda tek kullanımlık eşleştirme kodu oluşturduktan sonra HTTPS adresini ve kodu telefona girin. Gelen kutusundan PNG hikâyesini açın veya webdeki **Presspell uygulamasında aç** seçeneğiyle aynı göreve gidin. Uygulama dosya boyutunu ve SHA-256 özetini doğrular.

**Bağlantıyı kopyala** ile haber adresini alın. **Şimdi hikâyeyi paylaş** PNG'yi Instagram'ın Hikâye düzenleyicisine aktarır. Bu adım için Instagram kurulu olmalı ve sunucuda Meta App ID yapılandırılmalıdır. Instagram'da **Bağlantı** etiketine adresi yapıştırın, isterseniz GIF veya başka bir çıkartma ekleyin ve paylaşımı kendiniz tamamlayın. Android geçici okuma yetkili `content://` URI'si kullanır. iOS'ta paylaşım panoyu değiştirebilir. Gerekirse Presspell'den bağlantıyı yeniden kopyalayıp açık düzenleyiciye dönün.

[Meta'nın Instagram Hikâye aktarımı belgeleri](https://developers.facebook.com/documentation/instagram-platform/sharing-to-stories/)

X için hazırlanan metin ve URL, editörün açtığı X paylaşım ekranına iletilir; gönderiyi editörün kendisi yayımlar. Her iki durumda da başka uygulamayı açmak yayın olarak kaydedilmez. Yalnızca kullanıcının açık onayı sunucuya manuel onay olarak iletilir. Bağlantı yokken verilen açık onay niyeti yerelde tutulur, sunucuda başarılı kabul edilmez ve bağlantı döndüğünde aynı idempotency anahtarıyla yeniden denenir.

Yerel önbellek 200 MB ile sınırlandırılır; süresi 24 saati aşan geçici dosyalar sonraki indirmede temizlenir ve çıkışta uygulama önbelleği silinir. İşletim sistemi alanı daha önce de temizleyebilir. Uygulama açıkken gelen kutusu yenilenir; arka planda bildirim teslimi garanti edilmez.

## Gerçek cihaz kabulü

Yetkili test hesabı ve sentetik içerikle PNG önizlemesini, Instagram'da doğru görselin açılmasını, elle eklenen Bağlantı etiketini ve URL'yi kontrol edin. Android modelini ve Android ile Instagram sürümlerini kaydedin. Gerçek gönderi ancak operatör açıkça isterse yapılır. X ekranının başlık ve bağlantısını paylaşmadan kontrol edin. İnternet kaybını, Instagram'ın yüklü olmamasını, pano hatasını ve cihaz iptalini ayrıca deneyin.

Mobil uygulama kurulamadığında HTTPS üzerinden web arayüzündeki gelen kutusunu kullanın. Android Chrome'da tarayıcı menüsünden uygulamayı yükleme seçeneği, iPhone Safari'de Paylaş → Ana Ekrana Ekle kullanılabilir; seçenekler tarayıcıya göre değişir. Tarayıcıdan paylaşım menüsünün Instagram Story'yi açacağı garanti edilmez; görsel/video indirme, bağlantıyı kopyalama ve Instagram'da elle içe aktarma akışı kullanılmalıdır. Web önbelleği sadece statik simgeleri ve çevrimdışı uyarı sayfasını tutar; özel API yanıtlarını ve oturum açılmış sayfaları saklamaz. Çevrimdışıyken yayın yapılamaz.

Kaynaklar: [Meta Sharing to Stories](https://developers.facebook.com/documentation/instagram-platform/sharing-to-stories), [Android FileProvider](https://developer.android.com/reference/androidx/core/content/FileProvider), [Expo SDK 56](https://docs.expo.dev/versions/v56.0.0/).
