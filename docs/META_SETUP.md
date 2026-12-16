# Meta hesap bağlantısı

Instagram Akış, Facebook fotoğraf ve Facebook bağlantı kartı işleyicileri worker'a bağlıdır. OAuth, token şifreleme, Instagram container ve Facebook çağrıları taklit HTTP yanıtları ve izole PostgreSQL ile doğrulandı. Hesap bağlamak canlı yayın anahtarını kapalı bırakır.

1. Yetkili yönetici Meta geliştirici hesabında uygun uygulamayı oluşturur, Facebook Sayfası ve Instagram profesyonel hesabı ilişkisini kontrol eder. Kullanım türüne göre Meta incelemesi, işletme doğrulaması veya Page Publishing Authorization gerekebilir.
2. `.env` içinde `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_API_VERSION` ve `META_REDIRECT_URI` değerlerini ayarlayın. Callback tam olarak `https://<uygulama-origin>/api/v1/oauth/meta/callback` olmalı ve Meta panelindeki izinli callback ile eşleşmelidir. `APP_BASE_URL` aynı HTTPS origin'i kullanmalıdır.
3. Uygulamada **Bağlantılar → Meta ile bağlan** seçeneğini kullanın, sonra **Yetkili sayfaları getir** ile seçimi yapın. Sayfa access token'ları sunucuda `TOKEN_ENCRYPTION_KEY` ile şifrelenir; bu anahtar yedekten ayrı ve gizli saklanmalıdır. Kullanıcı token'ı süresi dolduğunda yeniden yetkilendirme gerekir.
4. **Otomasyon** ekranında kanalın modunu ve hedef hesabı seçin. Facebook için **Gönderi biçimi** alanından fotoğraf veya bağlantı kartını seçin. Fotoğraf akışı görsel kullanım hakkı, bağlantı kartı ise metin kullanım hakkı gerektirir. Editör tam metni ve görseli ya da bağlantıyı onaylar. Kartın başlık ve görselini Facebook haber sayfasının Open Graph bilgileriyle oluşturur.
5. Canlı yayın açılacaksa `ALLOW_LIVE_PUBLISHING` ortam ayarını operatör etkinleştirir. **Otomasyon → Canlı API yayını** onaylı fotoğraf için imzalı JPEG'i genel `PUBLIC_MEDIA_BASE_URL` adresinden, onaylı bağlantı kartı için kaynak haber sayfasını HTTPS üzerinden doğrular. Etkinleştirme genel durdurmayı açık bırakır. Bekleyen işlerin ve hedef hesapların incelenmesinin ardından devam komutu ayrı verilir.

Gerçek hesap, uygulama incelemesi, gerçek izin kapsamı, token ömrü ve Meta'nın medya erişimi haricî kabul bekliyor. Bağlantısız Story API işleyicisi açık bir geliştirme maddesidir.

Instagram API'si medya dosyasına Meta tarafından erişilebilmesini gerektirir. İç ağ adresi, VPN arkasındaki bir dosya veya localhost buna kanıt değildir. Story'nin normal tıklanabilir bağlantı etiketi editör tarafından Instagram'da eklenir. X için API anahtarı veya ücretli entegrasyon kullanılmaz.

Resmî kaynaklar: [Facebook Login akışı](https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow), [Instagram yayınlama](https://developers.facebook.com/documentation/instagram-platform/content-publishing), [Story paylaşımı](https://developers.facebook.com/documentation/instagram-platform/sharing-to-stories).
