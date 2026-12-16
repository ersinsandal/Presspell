# Güvenlik ve mevcut sınırlar

Bu belge uygulanan kontrolleri ve eksikleri açıklar; bağımsız bir güvenlik denetimi veya üretime uygunluk sertifikası değildir. Presspell internetteki haber sayfalarını ve görselleri işler, hesap erişim belirteçleri saklayabilir ve dağıtım işlemleri oluşturur. Sunucu, veritabanı, medya volume'u ve anahtarlar operatörün sorumluluğundadır.

## Uygulanan başlıca kontroller

- Kaynak getirme kodu çalışma alanının izinli host listesini kontrol eder; DNS sonuçlarının tamamını inceler, özel/loopback adresleri reddeder ve kontrol edilen IP'ye bağlanır. Yönlendirmelerde doğrulama tekrarlanır; süre ve yanıt boyutu sınırları vardır. Makale ve görsel host izinleri ayrıdır.
- Yönetici parolası Argon2id ile özetlenir. Web oturumu rastgele belirteç özeti, HttpOnly çerez, sona erme ve iptal bilgisi kullanır; çerezle yapılan değişikliklerde Origin kontrolü uygulanır. Giriş ve cihaz kodu denemelerinde sınırlama bulunur.
- Davet ve parola kodları süreli, tek kullanımlık ve hash olarak saklanır. Sahiplik devri ve rol değişikliği erişimleri iptal eder. Son etkin sahip korunur ve çalışma alanı seçimi sunucuda üyelikle doğrulanır. [Üye yönetimi](MEMBER_MANAGEMENT.md)
- Mobil cihaz eşleştirme kodu tek kullanımlık ve beş dakika geçerlidir. Cihaz erişim belirteçleri kısa sürelidir; yenileme belirteci döndürülür ve önceki belirtecin yeniden kullanımı cihaz iptaline yol açar. Yetki ve çalışma alanı erişimi sunucuda kontrol edilir; mobil istemci sırları işletim sisteminin güvenli deposunda tutar.
- Meta erişim belirteçleri için kimlik doğrulamalı şifreleme kodu ve çalışma alanına bağlı bağlam vardır. İmzalı medya adresi kodu belirli asset ve süreye bağlıdır. Kullanıcıya ait Story medyası yetkili GET sırasında boyut ve SHA-256 ile doğrulanır; PWA servis çalışanı özel API yanıtlarını önbelleğe almaz.
- Canlı yayın genel ortam anahtarı varsayılan kapalıdır. İşlem sonucu belirsiz Meta POST'u `UNKNOWN` olarak ele alan ayrı işleyici kodu ve testleri vardır; tekrar deneme sonucu otomatik olarak güvenli kabul edilmez. Story/X son paylaşımı editörün eylemidir.

## TLS ve ters vekil sınırı

Uzak web ve mobil erişim HTTPS gerektirir. Güvenilir vekil, istemciden gelen `X-Forwarded-Proto` ve istemci IP'si başlıklarını temizlemeli ve doğrudan web portu erişilemez olmalıdır. İsteğe bağlı Caddy profili bu portu dışarı açmaz ve imzalı medya yolundan Cookie/Authorization başlıklarını kaldırır. Profil yerel CA ile sınandı. [HTTPS kurulumu](INSTALLATION.md)

Bootstrap'ın açtığı `ALLOW_INSECURE_LOCALHOST=true` yalnız aynı makinede yerel HTTP geliştirmesi içindir. Dışarı açılan ortamda kapatın. Gizli anahtarları, `.env` dosyasını, sosyal belirteçlerini, imzalama anahtarlarını ve yedekleri kaynak kontrolüne veya destek taleplerine eklemeyin. Farklı amaçlar için farklı rastgele anahtarlar kullanın; yerel `.env` sahibi dışında erişimi sınırlandırın.

## Eksikler ve işletme önlemleri

- İsteğe bağlı Chromium profili ağsız, ayrıcalıksız çalışır ve yalnız sınırlı iş hacmini kullanır. Bu profilde güvenli ön alım ile görünür başlık ve görsel denetimi uygulanır. Ana kurulumda haber kartı varsayılandır. Tarayıcı veya kaynak koşulları sağlanmazsa güvenli haber kartı kullanılır. [Yakalama sınırları](../infra/capture/README.md)
- Günlük yedekleme komutu, saklama planı ve izole geri yükleme tatbikatı vardır. İşletim sistemi zamanlaması, yerinde geri yükleme, tüm şifreleme anahtarı rotasyonu ve kapsamlı güvenlik incelemesi açık. Yedekleri ve anahtarları ayrı güvenli konumlarda saklayın. [İşletim kılavuzu](OPERATIONS.md)
- Tüm istekler için dağıtık hız sınırlama, tüm olaylar için güvenlik gözlemlenebilirliği, bağımlılık ve lisans denetimi, tam erişilebilirlik ve üretim yük testleri tamamlanmamıştır. Mevcut kod üretim saldırılarına karşı eksiksiz koruma iddiası taşımaz.
- Meta uygulaması, izinler, hesap eşleşmesi, genel HTTPS medya erişimi ve platform davranışı gerçek hesapla doğrulanmadı. Meta istemcisi veya protokol testi, yayın izni ya da sorunsuz üretim entegrasyonu kanıtı değildir. X API/otomatik gönderimi kullanılmaz.
- `REVIEW` ve `UNKNOWN` durumları kullanıcı kontrolü gerektirir; tüm düzeltme ve sonuç uzlaştırma ekranları henüz mevcut değildir. Gerçek hesapta belirsiz sonuç oluşursa platformu kontrol edin ve desteklenmeyen bir işlemi zorlamayın.

Güvenlik sorununu yayımlamadan önce yetkili proje yöneticisine gizli biçimde iletin; uygulamanın belirteçlerini veya özel haber verilerini rapora eklemeyin. Test kapsamı ve doğrulama sınırları için [TESTING.md](TESTING.md), kurulum ayrıntıları için [INSTALLATION.md](INSTALLATION.md) dosyasını kullanın.
