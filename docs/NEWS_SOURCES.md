# Haber kaynakları

İlk çalışma alanı Manşet Alanya, kaynak sitesi `https://www.mansetalanya.com`, dil Türkçe ve saat dilimi `Europe/Istanbul` olarak önerilir. Presspell mevcut haber yönetim panelini değiştirmez ve panel parolası istemez. RSS izlemesi ve elle bağlantı ekleme bağımsız ayarlardır; RSS kapalı veya hatalıyken manuel yol açık kalabilir.

## RSS bulma ve etkinleştirme

1. Yönetici olarak **Kaynaklar** ekranını açın ve **RSS kaynaklarını keşfet** seçeneğini kullanın. Sistem adayları denemeye çalışır; görünen adayın seçilmesi tek başına etkinleştirme değildir.
2. Doğrulanmış adayı seçin veya RSS/Atom adresini elle girip **Doğrula ve ekle** deyin. Kaynak XML yapısı ve erişilebilirliği kontrol edilir. Ardından liste satırında **Etkinleştir**, kaynak bölümünde **RSS izlemeyi aç** işlemlerini ayrı ayrı kullanın.
3. İlk başarılı tarama, mevcut öğeleri başlangıç kaydı olarak işaretler; bu geçmiş haberleri otomatik paylaşmaz. Sonraki öğeler worker açıkken değerlendirilir. RSS kontrol aralığı yapılandırması 30–600 saniye aralığındadır; ilk değer 60 saniyedir.

`https://www.mansetalanya.com/rss-baglantilari` kaynak keşfi için başlangıç sayfasıdır. `/rss` otomatik olarak güvenilir veya etkin kabul edilmez. 8 Aralık 2026'daki bir keşif denemesinde dokuz aday doğrulanmış, hiçbir aday etkinleştirilmemiştir; site ve ağ koşulları değişebileceğinden kurulumda yeniden doğrulayın. RSS'nin gecikmesi veya sınırlı geçmiş içermesi Presspell tarafından giderilemez.

İlk tarama, feed başına kalıcı başlangıç kaydı tutmayı; sonraki taramalarda ETag/Last-Modified ve yeniden deneme kullanmayı hedefler. RSS ve manuel bağlantı aynı kanonik haberde birleşecek şekilde tasarlanmıştır. Sentetik içerik ve izole PostgreSQL ile ilk tarama ve eşzamanlı tespit testi çalıştırılmıştır; bu, tüm gerçek site varyantlarının veya kesinti senaryolarının doğrulandığı anlamına gelmez.

## Elle haber ekleme

Yönetici **Kaynaklar → Haber ayrıştırmasını test et** bölümüne örnek haber adresini girerek seçilen içeriği, başlığı, karakter sayısını, öncü görsel adresini, kredileri ve kalite bulgularını inceleyebilir. Test sonucu haber arşivine kaydedilmez. **Şimdi RSS tara**, doğrulanmış ve etkin feed'leri worker kuyruğunda öne alır. Devam eden bir tarama ve kaynak hata bekleme süresi korunur.

Varsayılan ayrıştırma yetersizse **Haber ayrıştırmasını test et** bölümünde başlık, gövde, öncü görsel ve kategori için seçici girin. Örneğin `article .content` seçicisini gerçek bir örnekte test edin. Eşleşme ve kalite denetimlerini geçen ayar aynı kaynak için kaydedilir. Boş alanlarda varsayılan ayrıştırma çalışır. Kaydedilen seçiciler yeni RSS ve manuel alımlara uygulanır.

**Haberler → + Haber ekle** bölümüne izin verilen kaynaktan bir veya birden fazla bağlantı yapıştırın; her satıra bir bağlantı ve en fazla 20 bağlantı kullanılabilir. Hiç kanal seçmeden **Haberi getir** isteği yalnızca getirip inceleme için kaydeder. X veya **Hikâye kartı hazırla** seçerseniz **Getir ve hazırla** hazırlama işi oluşturur; bu eylem kendi başına sosyal platforma gönderi yapmaz. Hikâye için görsel kullanım hakkını açıkça onaylamanız gerekir.

Hikâye kartı başlık ve görseli kaynak makaleden alır. Görsel başka bir CDN alan adındaysa tam alan adını **Ayarlar → İzin verilen görsel alan adları** bölümüne ekleyin. Görsel erişimi, içerik kalitesi ve kullanım hakkı editör onayından önce kontrol edilir. Instagram Akış ve Facebook fotoğraf hazırlama işleri gerçek PostgreSQL ve sentetik medya ile test edildi. **Otomasyon kurallarını uygula** seçimi kayıtlı kuralları açık kanallarda değerlendirir. Fotoğraf ve hikâye işlerinde görsel hakkı açıkça onaylanır.

Facebook kanalı bağlantı kartı biçimindeyse manuel hazırlamada haber metninin kullanım hakkını ayrıca onaylayın. RSS bağlantısından metin hakkı çıkarılmaz. RSS üzerinden oluşan kartı onaylamak için haberi aynı kanalda metin hakkıyla yeniden hazırlayın.

Kaydedilmiş RSS öğesinin başlığı veya diğer izlenen alanları değiştiğinde Presspell kanonik adresi yeniden alır. Yeni içerik sürümü bekleyen işlerin önceki onayını düşürür. Bekleyen işi bulunan ve son kontrolü beş dakikayı geçen haberler yeniden denetlenir. Art arda iki 404/410 yanıtı alan kanonik adres kaldırıldı olarak işaretlenir ve gönderimi başlamamış işler iptal edilir. Yayımlanmış işlere ilişkin bildirim editöre iletilir.

**Haberler → Haber ayrıntısı** ekranında kaynak sürümlerini karşılaştırın. **Dağıtım işleri** bölümünden her paylaşımın hangi haber sürümünü kullandığını ve iş ayrıntısını açın.

Yayımlanmış iş yeni kaynak sürümüne bağlanabiliyorsa iş ayrıntısındaki **Düzeltme gerekli** paneli görünür. Kaynak sürümlerini karşılaştırın, gerekçeyi yazın, varsa kullanım hakkını onaylayın ve **Düzeltme işini hazırla** seçeneğini kullanın. Yeni iş aynı kanalda ayrı nesil olarak hazırlanır ve editör onayına gider. Önceki iş yayın geçmişinde kalır.

## Sorun giderme

- RSS açılmıyorsa feed'in doğrulanıp ayrıca etkinleştirildiğini, kaynakta RSS izlemenin açık olduğunu ve worker'ın çalıştığını kontrol edin. Kaynak hata verirse manuel bağlantı yolu ayrı olarak denenebilir.
- Haber veya görsel alınamıyorsa adresin izin verilen hostta, herkese açık ve erişilebilir olduğunu kontrol edin. İç ağ/yerel IP adreslerine yönelen kaynaklar güvenlik kontrolleri nedeniyle reddedilir. Başka hosta yönlendirmeler de yeniden kontrol edilir.
- Haber **İnceleme gerekli** durumundaysa başlık, metin, görsel, kaynak ve kullanım haklarını insan olarak kontrol edin. Mevcut arayüzde bazı inceleme durumlarını çözme ve yeniden hazırlama adımları henüz tamamlanmamıştır; bunu yayınlandı olarak yorumlamayın.
- Kaynak ekranı ve ayrıştırıcı belirli karmaşık TE Bilişim sayfalarında eksik alan döndürebilir. Sınırsız sayfa düzeni, tam yakalama, tüm geçmişin kurtarılması veya kaynak düzenleyici desteği henüz doğrulanmış değildir.
