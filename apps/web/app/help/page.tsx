import Link from 'next/link';

export default function HelpPage() {
  return <main className="content">
    <p><Link href="/dashboard">← Ana sayfa</Link></p>
    <div className="heading"><h1>Yardım</h1></div>
    <section className="panel">
      <h2>Haber alınmıyor</h2>
      <p>Kaynak ekranında RSS adresini önce doğrulayın, ardından etkinleştirin. İlk tarama mevcut haberleri kayıt altına alır. RSS beklerken yayımlanmış haber bağlantısını elle ekleyebilirsiniz.</p>
      <div className="actions"><Link className="button" href="/sources">Kaynak ayarları</Link><Link className="button" href="/articles#haber-ekle">Haber bağlantısı ekle</Link></div>
    </section>
    <section className="panel">
      <h2>Telefondan paylaşım</h2>
      <p>Hikâyeyi açın, medyayı Instagram’a aktarın ve kopyalanan adresi Instagram’ın Bağlantı etiketiyle ekleyin. X’te gönderiyi açtıktan sonra Paylaş’a basın. Paylaşımın ardından Presspell’e dönüp sonucu onaylayın.</p>
      <p>Mobil eşleştirme için telefonun erişebildiği güvenilir bir HTTPS adresi gerekir.</p>
      <div className="actions"><Link className="button" href="/inbox">Paylaşım kutusu</Link><Link className="button" href="/settings">Cihaz ayarları</Link></div>
    </section>
    <section className="panel">
      <h2>Meta hesabı veya yayın sonucu</h2>
      <p>Meta Sayfasını yetkilendirip kanal hesabını seçin. Fotoğraf tabanlı API yayınları için Meta’nın erişebildiği imzalı HTTPS medya adresi gerekir. Sonuç belirsizse önce ilgili platformdaki gönderiyi kontrol edin.</p>
      <div className="actions"><Link className="button" href="/connections">Hesap bağlantıları</Link><Link className="button" href="/queue">Yayın kuyruğu</Link></div>
    </section>
    <section className="panel">
      <h2>Gizlilik ve destek</h2>
      <p>Bu kurulumun verilerini çalışma alanı yöneticiniz yönetir. Hesabınıza veya verilerinize ilişkin talepleri yöneticinize iletin. Bir işlemi bildirirken hata mesajındaki referansı ve işlem zamanını paylaşın.</p>
      <p>Presspell 1.0 · <Link href="/settings">Sistem sağlığı</Link></p>
    </section>
  </main>;
}
