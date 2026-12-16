# Gizlilik ve veri saklama

Bu kurulum kullanıcı hesaplarını, haber metnini, iş geçmişini ve oluşturulmuş medyayı işletmecinin PostgreSQL ve medya depolamasında tutar. Meta bağlantısı yapılırsa hesap kimlikleri ve yetkilendirme bilgileri işlenir; token'lar `TOKEN_ENCRYPTION_KEY` ile şifrelenir. PWA önbelleği özel API yanıtlarını saklamaz. Uygulama geliştiricisine varsayılan analitik aktarımı uygulanmamıştır.

Haber metnini haricî AI hizmetine gönderen sağlayıcı uygulanmamıştır. Meta hesabını bağlamak, Meta'nın kendi politika ve izinlerine tabidir. Erişim iptalinde ilgili bağlantıyı uygulamadan kesin ve gerektiğinde Meta hesap ayarlarından uygulama yetkisini de kaldırın.

İş ölçümleri ve yetkili denetim geçmişi CSV olarak indirilebilir. Elle yüklenen GA4 raporu çalışma alanında kaynak bilgisiyle saklanır ve Google'a geri gönderilmez. Yedek saklama planı yedi günlük ve dört haftalık kopyayı tutar. Tam kullanıcı verisi dışa aktarma, çalışma alanı silme akışı ve Meta veri silme callback'i henüz mevcut değildir.
