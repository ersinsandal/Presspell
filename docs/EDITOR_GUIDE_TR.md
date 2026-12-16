# Editörün günlük kullanımı

Presspell geliştirme aşamasındadır. Bu kılavuz mevcut destekli akışları açıklar; gerçek platform hesabında paylaşım ancak yetkili editörün kendi seçimiyle yapılmalıdır.

## Haber ekle

1. Haberi mevcut haber sitesinde yayımlayın. Presspell haber sitesi içeriğini değiştirmez.
2. Ana ekrandaki **Haber bağlantısı** alanına adresi yapıştırıp **Haberi getir** deyin. Bu işlem yalnızca haberi alır. RSS açıksa otomatik gelen haberler de aynı listede görünür.
3. Listeden haberi açın. **Nerede paylaşalım?** bölümünde platformu seçin. Hazır bir paylaşım varsa açılır; yoksa hazırlama adımı gösterilir. Görsel veya metin hakkı gerektiğinde onaylayın.
4. İlk bağlantıları **Ayarlar → Sosyal medya hesapları**, kaynakları **Ayarlar → Otomatik haber alımı**, kanal modlarını **Ayarlar → Paylaşım tercihleri** bölümünden yönetin. Hazırlama, kayıtlı kanal kurallarına ve yayın izinlerine bağlıdır.
5. Haber metni, önceki sürümler ve paylaşım geçmişi haber ayrıntısında açılır bölümlerdedir. Paylaşım ekranındaki taslak ve planlama araçları da gerektiğinde açılır.

## X paylaşımı

**Paylaşım** kutusunda hazır X görevini açın, başlığı ve bağlantıyı kontrol edin, **Paylaşımı hazırla** ve **X’te paylaş** seçeneklerini kullanın. Gerekirse **Başlık ve bağlantıyı kopyala** ile metni elle taşıyın. Doğru hesabı seçip X'teki son gönderi düğmesine kendiniz basarsınız. X'in bağlantı kartı göstermesi garanti edilmez.

Presspell yalnızca ekranı açtığınız için paylaşılmış saymaz. Gerçekten paylaştıysanız geri dönüp **Evet, paylaştım** deyin; bu kayıt API ile yayınlandığı anlamına gelmez. Bağlantı kaybında onay sonucu belirsizse tekrar denemeden önce platformu kontrol edin.

## Instagram Hikâye

**Ayarlar → Hikâye görünümü** ekranında kart şablonu kaydedebilir ve 1080 × 1920 PNG önizleme üretebilirsiniz. Varsayılan telefon görünümünde başlık, spot ve haberin kaynak fotoğrafı görünür. Kullanım hakkını doğrulayın ve görseli önizlemede **Onayla** seçeneğiyle onaylayın. Onay süresi dolduğunda **Paylaşımı hazırla** medyayı ve haber bağlantısını açar.

1. **Bağlantıyı kopyala** ile haber adresini panoya alın.
2. Eşleştirilmiş telefon uygulamasında **Şimdi hikâyeyi paylaş** ile görseli Instagram'ın Hikâye düzenleyicisine aktarın. Bu adım için Instagram uygulaması ve yapılandırılmış Meta App ID gerekir. Web'de **Hikâyeyi indir** ile kaydedip Instagram'dan elle seçebilirsiniz.
3. Instagram'da **Bağlantı** etiketini açıp adresi yapıştırın ve isterseniz GIF veya başka bir çıkartma ekleyin. Instagram'da paylaştıktan sonra Presspell'de **Evet, paylaştım** seçeneğini kullanın.

iPhone'da aktarım panoyu değiştirebilir. Bu durumda Presspell'e dönüp bağlantıyı yeniden kopyalayın ve Instagram düzenleyicisine geri dönün. [Mobil kurulum ve cihaz testi](MOBILE.md)

## Acil durdurma ve hatalar

**Otomasyon → Acil durdur** genel durdurmayı kaydeder; başlatılmış haricî istekler geri alınamayabilir. RSS izleme genel yayın durdurmasından bağımsızdır. Devam etmeden önce bekleyen işleri ve içeriklerin güncelliğini inceleyin. Yanıtı kaybolan haricî bir işlem için **sonuç doğrulanamadı** görülürse sosyal hesabı kontrol edin; körlemesine yeniden göndermeyin. Bu sürümde tüm hata çözümleme ve yeniden deneme ekranları tamamlanmış değildir.

Instagram Akış ve Facebook fotoğraf işleri **Paylaşım** kutusunda editör onayı bekler. Canlı API yayını yetkili hesap ve dışarıdan erişilebilir HTTPS medya gerektirir. **Analiz** ekranı Presspell'deki iş sayılarını ve sonuçlarını CSV olarak indirir. [Meta kurulumu](META_SETUP.md)

Kaynak haber değiştiğinde bekleyen iş yeniden incelemeye alınır. Art arda iki 404/410 ile kaldırma doğrulanırsa gönderimi başlamamış işler iptal edilir. Daha önce yayımlanmış bir iş için **Paylaşım → Bildirimler** üzerinden görevi açıp platformdaki durumu kontrol edin. **Taslak ve zamanlama** bölümünde metin veya tarih değişirse tekrar onay verin.
