# Spell modu

**Otomatik kullanım:** Ayarlar → Otomatik Spell üzerinden kaynak bazlı kalıcı izin verilir. Bu kaynakların yeni RSS, manuel bağlantı ve CMS webhook haberleri tek akışta hazırlanır. AUTO kanalları, mevcut yayın yetkileri ve güvenlik kontrolleri geçerliyse tekrar tekrar görsel onayı istemez. Ayrıntılar: [Otomatik Spell kurulumu](SPELL_AUTOMATION.md). Aşağıdaki toplu onay ekranı, ayrıca incelemek istediğiniz işler için alternatiftir.

Haber ayrıntısından **Spell’i aç** seçilir. Hazırlanmış paylaşım görselleri, açıklamaları ve hedef hesapları birlikte gösterilir. **Spell — paylaşımları onayla** düğmesi seçili içeriklerin yayın onayıdır; ek onay penceresi açılmaz. Otomatik kanallar mevcut kalıcı yayın motoruna aktarılır; uygulamada son işlem isteyenler hazır olarak kalır. Haber için henüz medya/iş hazırlanmamışsa önce haber ekranında kanallar topluca hazırlanır. RSS üzerinden önceden hazırlanmış işler doğrudan bu ekranda incelenebilir.

Bu sürüm uygulama içi sosyal medya tarayıcısı veya arka planda web düğmelerine basan bot içermez. Kullanıcının önerdiği optimal çözüm seçeneği, mevcut resmî yayın bağdaştırıcıları ve mobil destekli aktarım üzerinde uygulanmıştır. X, web sitesini betikle otomatik kullanmayı açıkça yasaklar: https://help.x.com/en/rules-and-policies/x-automation . Instagram gönderi API koşulları: https://developers.facebook.com/documentation/instagram-platform/content-publishing . Telegram kanal gönderimi bot yetkisi gerektirir: https://core.telegram.org/bots/api#sendmessage . Hesap bağlantıları ve yayın izinleri tamamlanmadan tüm kanallara otomatik gönderim mümkünmüş gibi gösterilmez.

- Instagram gönderi ve Facebook: bağlı/yetkili hesap, açık yayın ayarı, uygun medya ve mevcut kanal kurallarıyla arka planda yayın.
- Telegram: haber ekranındaki toplu işlemle mevcut bot kuyruğu; kanal durumu Spell ekranında gösterilir.
- Instagram bağlantılı hikâye ve WhatsApp durum: mevcut mobil aktarım; son düzenleme ve paylaşım uygulamada.
- WhatsApp kanalı: kayıtlı kanal bağlantısını açma ve haber bağlantısını kopyalama.
- X: hazır gönderiyi açma; son paylaşım kullanıcıya ait.

Spell onayı yalnız gönderilen iş kimliği, revizyon ve tam içerik özeti için geçerlidir. Kaynak veya önizleme değişirse yeniden inceleme gerekir. İş kapsamı hem çalışma alanı hem haber kimliğiyle kısıtlıdır. Her kanalın onayı bağımsızdır; bir hata diğerlerini engellemez. Kaybolan yanıttan sonra aynı onay tekrarlanırsa onaylanmış/gönderilmiş iş yeniden başlatılmaz. Genel durdurma, hak kontrolü, hesap izinleri, medya doğrulaması, zamanlama, günlük sınırlar ve belirsiz gönderim kontrolü korunur. Tarayıcı ekranını açmak gönderildi sayılmaz.
