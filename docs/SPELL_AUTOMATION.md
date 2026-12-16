# Otomatik Spell kurulumu

Ayarlar → Otomatik Spell bölümünde kaynak bazlı kalıcı içerik/görsel iznini ve otomatik işlemeyi seçin. Sonraki RSS, manuel bağlantı ve imzalı webhook olayları aynı PostgreSQL kuyruğuna girer. Worker 5 saniyelik döngüyle içerik/görsel hazırlama, kalıcı yetkiye dayalı onay ve yayın aşamalarını yürütür. Ek n8n, Redis, Python sunucusu veya ücretli hizmet gerekmez.

CMS tarafında haber gerçekten yayımlandıktan sonra şu betik çağrılabilir:

```
python scripts/publish_webhook.py https://www.mansetalanya.com/haber --event-id cms-publish-123
```

Ortam değişkenleri: PRESSPELL_WEBHOOK_URL (Ayarlar'daki endpoint), PRESSPELL_WEBHOOK_SECRET (bir kez gösterilen anahtar), PRESSPELL_SOURCE_ID (kaynak UUID). Sırları kaynak koduna eklemeyin. JSON alanları eventId/sourceId/url; X-Presspell-Timestamp Unix saniyesi; X-Presspell-Signature sha256=HMAC-SHA256(secret,timestamp+'.'+hamJSON). Aynı olay ID'sini aynı haber için tekrar kullanmak yeni iş üretmez; aynı ID ile farklı içerik reddedilir. Beş dakikadan eski imzalar, yetkisiz alan adları, kapalı kaynak, fazla büyük gövde ve aşırı trafik reddedilir. Uzak CMS, bu bilgisayarın localhost adresine erişemez; operatörün sağladığı erişilebilir HTTPS adresi gerekir. TE Bilişim panelinde webhook desteği veya sunucu eklentisi ayrıca doğrulanmalıdır; bu görevde dış CMS'ye giriş yapılmadı. Webhook yoksa doğrulanmış RSS kullanılmaya devam eder.

Instagram/Facebook için Ayarlar → Meta uygulaması alanında App ID, Secret ve sürümü kaydedin, sonra Bağlantılar üzerinden resmî OAuth ile hesapları yetkilendirin. HTTPS callback ve fotoğraf yayını için erişilebilir medya gereklidir. Telegram token/kanal ayarı Bağlantılar'dadır. Gemini anahtarı ve doğrulanmış ücretsiz model Ayarlar → Açıklama ve yapay zekâ bölümündedir; faturalandırması kapalı proje ve sınırlı kota gerekir. Anahtarlar şifreli saklanır.

X API genel garantili ücretsiz yazma hizmeti değildir (https://docs.x.com/x-api/getting-started/pricing). WhatsApp Business API mesaj gönderimi, WhatsApp Kanalı/Durum yayını değildir; mesajlarda da ücretlendirme/ücretsiz istisna koşulları vardır (https://business.whatsapp.com/products/platform-pricing). Bu nedenle zorunlu ücretli X/WhatsApp adaptörü eklenmedi. Tarayıcı botu gizleme, CAPTCHA aşma veya sıfır hesap kapanma riski garantisi yoktur.

Kaynak izni tek başına hesap bağlantısı veya canlı yayın anahtarını açmaz. Genel durdurma, eski içerik, özel editör onayı kuralı, hassas haber, eksik/bozuk medya ve hesap izinleri korunur. Kalıcı Spell yetkisinden önceki işler topluca gönderilmez. Normal yeni, geçerli işlerde görsel hakkı ve tek tek onay sorulmaz. Kanal APPROVAL modundaysa açıkça istenen editör onayı korunur; arka planda yayın için AUTO seçilir. Instagram Story/X/WhatsApp destekli son adımları devam eder.
