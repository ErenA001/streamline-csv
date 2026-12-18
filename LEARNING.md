# LEARNING.md — StreamLine ile Akış Tabanlı Veri İşleme

Bu doküman, projedeki kavramları, mimari kararları ve nedenlerini anlatır; sonunda alıştırmalar ve mülakat soruları vardır.

## 1. Kavramlar

### 1.1 Node.js Streams ve backpressure
Bir dosyayı `readFile` ile okumak tüm içeriği belleğe alır. Stream ise veriyi küçük parçalar (chunk) halinde işler. **Backpressure**, yavaş tüketicinin hızlı üreticiyi yavaşlatmasıdır: `write()` `false` dönerse üretici durmalı, `drain` olayını beklemelidir. `stream.pipeline` bunu bizim yerimize yapar ve ayrıca bir aşamada hata olursa tüm akışları yok eder (dosya tanıtıcısı sızmaz). `AbortSignal` da aynı mekanizmayla çalışır; SIGINT bu yüzden "düzgün kapanış" sağlar.

### 1.2 Durum makinesi ve chunk sınırı problemi
`line.split(',')` CSV için yanlıştır: tırnaklı alanda virgül, çift tırnak ve satır sonu olabilir. Ayrıca chunk herhangi bir yerde bitebilir: tırnağın ortasında, `\r` ile `\n` arasında, hatta çok baytlı bir UTF-8 karakterin ortasında. Çözüm: ayrıştırıcının tüm durumunu (`#state`, `#field`, `#skipLf`...) nesne alanlarında tutmak, böylece bir sonraki chunk kaldığı yerden devam eder. Baytlar için `StringDecoder` kullanılır.

### 1.3 Bloom filter
Küçük sabit bellekle "bu anahtar daha önce görüldü mü?" sorusunu yanıtlar. **Yanlış negatif yoktur** (görülmüş anahtara "hayır" demez), ama **yanlış pozitif** olabilir. Boyut: `m = -n ln(p) / (ln 2)^2`, `k = (m/n) ln 2`. Tek tek k hash yerine çift hash (`h1 + i*h2`) kullanılır.

### 1.4 Boru hattı ve eklenti mimarisi
Her adım `RowStep`'ten türeyen bağımsız bir `Transform`'dur ve saf `apply(row)` metodu vardır. Yeni adım eklemek = bir sınıf yazmak + `steps/index.js` içine kaydetmek. Tek sorumluluk ilkesi: parser ayrıştırır, adım dönüştürür, router yönlendirir, writer yazar.

### 1.5 Fail-soft ve karantina (dead-letter) deseni
Tek bir bozuk satır için 10 milyon satırlık işi durdurmak pahalıdır. Bozuk satır hata bilgisiyle işaretlenir, akış devam eder ve satır, orijinal metni ve satır numarasıyla karantina dosyasına yazılır. Böylece veri kaybolmaz, sonradan düzeltilip yeniden işlenebilir. Yalnızca **yapısal** hatalar (bozuk başlık, sınırsız büyüyen kayıt, CSV başlığında olmayan sütun) fail-fast'tir.

### 1.6 Sıfır bağımlılıklı CLI
`process.argv` elle ayrıştırılır; çıkış kodları (0/1/2/3/130) otomasyon için anlamlıdır. `main()` G/Ç'yi dışarıdan alır, bu yüzden test edilebilir; sinyal ve `process.exitCode` yönetimi `bin/` içinde kalır.

### 1.7 node:test ve akış testleri
Geçici klasörler (`mkdtemp`), `Readable.from(...)` ile yapay kaynaklar ve toplayıcı `Writable`'lar kullanılır. Chunk boyutunu 1'den başlatıp her boyutta aynı sonucu doğrulamak, durum makinesi için çok güçlü bir testtir.

### 1.8 Performans ölçümü
`process.memoryUsage()` her 10.000 satırda örneklenir (`StatsCollector`), rapora tepe değerler yazılır. `npm run bench` akış ile "hepsini belleğe al" yaklaşımını ayrı süreçlerde karşılaştırır (`maxRSS`).

### 1.9 Sessiz veri kaybı yerine yüksek sesle hata
CSV, şeması başlıkta sabitlenen bir formattır; NDJSON ise her satırda farklı anahtarlara izin verir. İlk satırdan başlık türetip sonraki satırlarda "başlıkta olmayan" sütunları atlamak, hata vermeden veri silmek demektir. Bu tür hatalar en pahalısıdır, çünkü kimse fark etmez. `CsvWriter` bu yüzden yeni bir sütunla karşılaşınca satır numarası ve sütun adıyla `OutputFormatError` fırlatır. Eksik sütunlar ise veri kaybı olmadığı için boş alan olarak yazılır. Kural: bilgi kaybedilecekse durup bağır; kaybedilmeyecekse esnek ol.

## 2. Mimari kararlar ve nedenleri

| Karar | Neden |
| --- | --- |
| Satır zarfı (`Row`: line, raw, data, errors) | Karantina için orijinal metin ve numara her aşamada korunur |
| Hatalı satırlar adımlardan geçmeden atlanır (`RowStep._transform`) | Karantinaya dönüştürülmemiş ham veri gider; `data: null` satırlar adımları çökertmez |
| Hata toplama (ilk hatada durmama) | Karantina dosyası satırın tüm sorunlarını gösterir |
| Çıktı yazıcıları 64K karakterlik toplu yazar | Satır başına küçük `write` çağrıları yavaştır |
| Karantina dosyası tembel (lazy) açılır | Hata yoksa boş dosya oluşmaz |
| Karantina `drain` bekler, router callback'i buna bağlı | Karantina da backpressure'a katılır |
| Maksimum kayıt uzunluğu (`MAX_RECORD_CHARS`) | Kapanmayan tırnak tüm dosyayı belleğe doldurmasın |
| Dedupe: Bloom (varsayılan) ve exact mod | Bellek/doğruluk ödünleşimi kullanıcıya açık seçim; exact modda Bloom yalnızca ön elemedir, bellek yine O(benzersiz anahtar) |
| Dedupe anahtar sütunu ilk satırda doğrulanır | Yazım hatası tüm satırları "kopya" yapıp veriyi sessizce silerdi |
| Tarihler `Date` kullanmadan doğrulanır | Saat dilimi ve `Date.UTC` yıl <100 tuzaklarından kaçınmak için |
| `toLowerCase` varsayılan, `locale` isteğe bağlı | Makinenin yerel ayarına bağlı sürpriz sonuç olmasın (Türkçe `I` → `ı`) |
| `CsvWriter` başlıkta olmayan sütunda `OutputFormatError` fırlatır | Heterojen NDJSON → CSV dönüşümünde fazla sütunlar sessizce silinirdi; eksik sütunlar ise boş yazılır, veri kaybı yoktur |

## 3. Kodda nereye bakılmalı

| Konu | Dosya |
| --- | --- |
| Durum makinesi, chunk sınırı, ham metin kurtarma | `src/csv-parser.js` (`#consume`) |
| Toplu yazma ve backpressure | `src/batched-writer.js` |
| CSV başlık sabitleme ve sütun kontrolü | `src/writers.js` (`CsvWriter.format`) |
| Bloom filter ve boyutlandırma | `src/bloom.js` |
| Dedupe modları | `src/steps/dedupe.js` |
| Şema derleme ve doğrulama | `src/schema.js` |
| Adım sözleşmesi | `src/steps/row-step.js` |
| Karantina ve router | `src/quarantine.js`, `src/router.js` |
| `pipeline` ve temizlik (`finally`) | `src/pipeline.js` |
| Argüman ayrıştırma, çıkış kodları | `src/cli.js`, `bin/streamline.js` |
| Chunk-bağımsızlık testi | `test/csv-parser.test.js` |
| Yazıcı sütun davranışı testi | `test/writers.test.js` |
| Backpressure ve abort testi | `test/pipeline.test.js` |
| Bellek testi | `test/memory.test.js` |

## 4. Alıştırmalar

1. **(Kolay)** `TrimStep`'e `collapseWhitespace` seçeneği ekle (ardışık boşlukları tek boşluğa indir). Birim test yaz.
2. **(Kolay-Orta)** `float` tipine `decimalSeparator: ","` seçeneği ekle (`"3,14"` → `3.14`). Şema derleme doğrulamasını ve testlerini güncelle.
3. **(Orta)** `--limit N` ekle: ilk N geçerli satırdan sonra akışı erken bitiren bir adım yaz. Erken sonlanmada `pipeline`'ın kaynağı nasıl kapattığını gözlemle ve "premature close" durumunu doğru ele al.
4. **(Orta)** `--max-errors N` ekle: reddedilen satır sayısı N'yi aşınca `Router` hata ile akışı durdursun. Hangi çıkış kodunu seçersin ve karantina dosyası yine de düzgün kapanıyor mu?
5. **(Orta)** `CsvWriter`'a `--csv-columns a,b,c` benzeri bir seçenekle başlığı dışarıdan verme imkânı ekle; böylece heterojen NDJSON de bilinçli olarak CSV'ye çevrilebilsin.
6. **(Zor)** *Scalable Bloom Filter* uygula: kapasite dolunca daha düşük hata oranlı yeni bir katman ekle, `has` tüm katmanlara baksın. Toplam yanlış pozitif oranının neden sınırlı kaldığını açıkla.
7. **(Çok zor)** Exact dedupe'u sabit bellekle yap: anahtarları parçalara bölüp diske sırala ve birleştir (external merge sort), ya da doğrulamayı `worker_threads` ile paralelleştir. Satır sırasını nasıl koruyacağını tasarla.

## 5. Mülakat soruları

1. **Backpressure nedir ve `stream.pipeline` neden `a.pipe(b).pipe(c)` zincirinden daha güvenlidir?**
   *İpucu:* `write()` dönüş değeri, `drain`, hata yayılımı ve kaynakların yok edilmesi; `pipe` ara aşamadaki hatada diğer akışları kapatmaz.
2. **Neden CSV'yi `split` ile değil durum makinesiyle ayrıştırdınız? Chunk sınırında hangi hatalar oluşur?**
   *İpucu:* tırnak içi satır sonu, `\r|\n` bölünmesi, UTF-8 çok baytlı karakter; durumun nesnede saklanması; her chunk boyutunu deneyen test.
3. **Bloom filter'da yanlış pozitif ile yanlış negatif farkı nedir? Kayıp veri kabul edilemezse ne yaparsınız?**
   *İpucu:* boyut formülü, exact mod (Set), harici sıralama; Bloom'un exact modda yalnızca ön eleme olduğu.
4. **Fail-fast yerine fail-soft ve karantina neden seçildi? Dezavantajları neler?**
   *İpucu:* yeniden işleme, denetlenebilirlik; ama hata eşiği olmazsa tüm dosya karantinaya gidebilir (ör. `--max-errors` eklenebilir); yapısal hatalar yine fail-fast.
5. **"Sabit bellek" iddiasını nasıl kanıtlar ve test edersiniz? Nerede sızabilir?**
   *İpucu:* tembel üretilen büyük girdi, `process.memoryUsage()` örnekleme, baseline karşılaştırması; sızıntı noktaları: sınırsız kayıt, exact dedupe Set'i, `push()` dönüş değerini yok sayan parser (burada chunk boyutuyla sınırlı), karantinada `drain` beklenmemesi.
6. **NDJSON'dan CSV'ye dönüştürürken satırların anahtarları farklıysa ne olmalı? Sessizce atlamak neden kötü?**
   *İpucu:* CSV başlığı sabittir; fazla sütun = bilgi kaybı → hata; eksik sütun = boş alan; alternatifler: tüm anahtarları önce tarayan iki geçişli mod (akışla çelişir), sütun listesini dışarıdan verme.

## 6. Bilinen sınırlamalar

- Exact dedupe belleği benzersiz anahtar sayısıyla büyür.
- CSV çıktısının sütunları ilk satırdan belirlenir; geçerli satır yoksa çıktıya başlık yazılmaz. Sonraki bir satırda başlıkta olmayan sütun görülürse akış `OutputFormatError` ile durur (çıktı dosyası o ana kadar yazılanla kalır).
- Yalnızca UTF-8 desteklenir; ondalık ayraç olarak sadece nokta kabul edilir (alıştırma 2).
- SIGINT sonrası çıktı dosyası yarım kalabilir; kapanış temizdir ama dosya atomik değildir.
- Hata eşiği yoktur: her satır bozuksa tüm dosya karantinaya gider (alıştırma 4).
