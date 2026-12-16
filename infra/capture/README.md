# Ağsız Chromium sayfa yakalama

Standart Docker kurulumunda kaynak görseliyle hazırlanmış haber kartı kullanılır. İsteğe bağlı profil, yayıncının kaynak HTML ve güvenli stil kurallarıyla telefon ekranını ayrı Chromium konteynerinde yakalar. Kaynak sayfaya yalnız önceden izin verilmiş, herkese açık alan adlarında erişilir. Alım her yönlendirmeyi ve DNS sonucunu denetler. Etkileşimli içerik, ek görseller ve dış kaynakların bir kısmı güvenlik nedeniyle kaldırılır.

## Etkinleştirme

Operatör, işlediği yayıncıya ait görsel ve stil alan adlarını **Ayarlar → İzin verilen görsel alan adları** bölümünde tek tek onaylar. **Ayarlar → Sistem sağlığı** sayfası izole tarayıcı sinyalini gösterir. Özellik `.env` içinde `PAGE_CAPTURE_ENABLED=true` ve aşağıdaki profille açılabilir:

```sh
docker compose -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline up -d --build --wait
```

Chromium başlığın ve öncü görselin tamamının telefon ekranına sığdığını doğrular; kesilmiş fotoğraf veya yatay taşan başlık kabul edilmez. Bağlı stil dosyalarının tümü engellenirse kaynak sayfası görünümü doğrulanmış sayılmaz. İş ayrıntısında 1080 × 1920 boyutunda tek PNG önizlenip indirilir. Yakalama tamamlanamazsa haber kartı hazırlanır; bu beklenmeyen kart Spell tarafından otomatik onaylanmaz. Doğrulanmış bir kaynak değişikliğinde iş incelemeye döner. Açıkça seçilmiş stüdyo şablonları da PNG üretir.

## İzolasyon ve sınama

Chromium ayrıcalıksız `1000:1000` kullanıcıyla, ağsız ve salt okunur kök dosya sisteminde çalışır. Port açılmaz. Yalnız `capture-jobs` hacmi paylaşılır. Docker soketi, uygulama depolaması, sırlar ve PostgreSQL bu konteynere bağlanmaz. Linux seccomp sarmalayıcısı AF_UNIX dışındaki soketleri kapatır. Playwright Chromium sandbox, yeni tarayıcı bağlamı ve kapalı JavaScript ile çalışır. Açılır pencere, alt çerçeve ve dış kaynak isteği yakalamayı reddettirir.

```sh
docker compose -p presspellcaptureprobe -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline up -d --no-deps --build capture-offline
docker compose -p presspellcaptureprobe -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline exec -T --user 1000:1000 capture-offline node /opt/capture/smoke.mjs
docker compose -p presspellcaptureprobe -f docker-compose.yml -f infra/compose.capture.yml --profile capture-offline rm -s -f capture-offline
```

10 Aralık'ta varsayılan Docker seccomp profilinde Chromium sandbox başlatılamadı. [Playwright v1.55.1 profili](https://github.com/microsoft/playwright/blob/v1.55.1/utils/docker/seccomp_profile.json) `chroot` çağrısını dış konteyner yetkisine bağladığından ilk uyarlama da durdu. Sürümdeki profil, bu tek sistem çağrısının dış capability koşulunu kaldırır. Çekirdeğin capability denetimi, `cap_drop: ALL`, `no-new-privileges` ve ağ kapısı korunur. Apache 2.0 lisansı `LICENSE.playwright-apache-2.0` dosyasındadır. Node tabanı digest ile sabitlenmiştir. Debian paket deposu snapshot'a sabitlenmeyi bekliyor.

## Dosya protokolü

Güvenilir worker en çok 2 MiB UTF-8 JSON'u atomik biçimde `<uuidv4>.request.json` olarak yazar. Ürün isteği `{ "version": 1, "html": "...", "requireArticle": true }` biçimindedir. Tek işleyici, temizlenmiş belgede tekil ve görünür başlık ile çözümlenmiş öncü görseli doğrular. 1080×1920 PNG en çok 8 MiB olabilir. Dosya önce atomik `<uuid>.png`, sonra boyut ve SHA-256 özetli `<uuid>.ready.json` olarak yazılır. Geçerli gerçek haber işareti `articleVerified: true` içerir. Hata işareti sabit kod taşır. Worker çıktı boyutunu, imzayı, SHA-256 ve tazelik sinyalini yeniden denetler.
