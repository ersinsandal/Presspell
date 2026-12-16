# Ücretsiz metin işleme

Varsayılan caption işleyicisi çevrimdışı çalışır. Instagram metni sınır içindeyse kaynak metni korur; uzun metinde kaynak cümlelerinden seçim yapar. Facebook hazırlığında tam gövde kullanılır. Hiçbir zorunlu ücretli yapay zekâ çağrısı veya otomatik ücretli fallback uygulanmaz.

Varsayılan `AI_PROVIDER=disabled`. **Ayarlar → Açıklama ve yapay zekâ** bölümünden Gemini anahtarı ve model kaydedilebilir; `.env` düzenlemek gerekmez. Anahtar çalışma alanına bağlı şifreli saklanır. Ayrıca metin seçimi izni ve günlük kota ayarlanır. Yalnız tarihi doğrulanmış, yayımlanmış, hassas işaret taşımayan ve sınırı aşan Instagram Akış metinleri değerlendirilir. Model sadece kaynak cümle numaraları döndürür. İşleyici sıralamayı, gerekli giriş cümlesini, ilişkilendirilmiş bağlamı, özgün metni ve karakter sınırını kontrol eder. Spell kapalıyken editör onayı devam eder. Kalıcı kaynak yetkisiyle Spell açıksa normal yeni haberler ayrıca tek tek onay istemeden hazırlanabilir; hassas içerik ve açık onay kuralları korunur.

## Operatör ayarları

- Yerel Ollama için `.env` içinde `AI_PROVIDER=ollama`, `OLLAMA_MODEL` ve `OLLAMA_BASE_URL` ayarlanır. İzinli hedefler loopback, özel Compose ağındaki `ollama` ve Docker Desktop `host.docker.internal` adıdır. Operatör modelin yerelde kurulu olduğunu ve Ollama bulut özelliklerini kapattığını doğrulayarak `OLLAMA_LOCAL_ONLY_CONFIRMED=true` yazar. Presspell model indirmez. [Ollama API](https://docs.ollama.com/api/chat)
- Gemini için faturalandırması kapalı projede ücretsiz model uygunluğu doğrulanır. Öncelikli yol Ayarlar'daki anahtar/model formudur. Alternatif sunucu yapılandırması: `AI_PROVIDER=gemini_free`, `GEMINI_MODEL`, `GEMINI_API_KEY` ve `AI_FREE_TIER_CONFIRMED=true`. Kayıtlı çalışma alanı ayarı varsa önceliklidir. Presspell projenin faturalandırmasını kendi başına doğrulayamaz. Ücretsiz katmanın veri kullanım koşulları çalışma alanında onaylanmalıdır. [Model ve ücret tablosu](https://ai.google.dev/gemini-api/docs/pricing)
- **Sentetik metinle test et** yalnız örnek cümleleri gönderir ve aynı günlük sınırı kullanır. Zaman aşımı 15 saniye, veritabanıyla eşzamanlı sınır bir çağrı, üst sınır UTC takvim gününde kurulum başına 10 çağrıdır. Yönetici çalışma alanı sınırını daha düşük belirleyebilir. Geçersiz yanıt veya servis hatası 15 dakikalık bekleme başlatır ve yerel metin seçimi kullanılır.

Yerel kabulde protokol, rıza, bütçe ve hatalı yanıt denetimleri sentetik isteklerle sınandı. Gerçek sağlayıcı hesabı kullanılmadı.
