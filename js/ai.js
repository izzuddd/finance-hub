// AI receipt scanning — calls Claude vision directly from the browser.
// The API key is the user's own, stored on THIS device only (localStorage, never synced to the sheet).
// We constrain the answer with a single tool + strict schema and tool_choice:auto (forced tool_choice
// returns 400 on current models), then read the tool_use block.

const API = 'https://api.anthropic.com/v1/messages';

export const aiKey = () => (localStorage.getItem('hub.aiKey') || '').trim();
export const aiModel = () => localStorage.getItem('hub.aiModel') || 'claude-haiku-5-5';
export const setAiKey = (v) => localStorage.setItem('hub.aiKey', (v || '').trim());
export const setAiModel = (v) => localStorage.setItem('hub.aiModel', v || 'claude-haiku-5-5');
export const hasAI = () => !!aiKey();

// Downscale a camera photo so the upload is small and cheap (long edge ≤ 1568 px, JPEG q0.82).
// Robust across iOS Safari: tries createImageBitmap (handles EXIF), falls back to <img>.
export async function fileToImageData(file, max = 1568) {
  const img = await loadBitmap(file);
  const w0 = img.width || img.naturalWidth, h0 = img.height || img.naturalHeight;
  if (!w0 || !h0) { cleanup(img); throw new Error('Foto tidak terbaca. Coba foto ulang yang lebih terang/jelas.'); }
  const scale = Math.min(1, max / Math.max(w0, h0)) || 1;
  const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(img, 0, 0, w, h);
  cleanup(img);
  return cv.toDataURL('image/jpeg', 0.82); // data:image/jpeg;base64,....
}
function cleanup(img) { if (img && img.close) img.close(); if (img && img.src && img.src.startsWith('blob:')) URL.revokeObjectURL(img.src); }
async function loadBitmap(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {}
    try { return await createImageBitmap(file); } catch {}
  }
  return await new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Foto tidak terbaca (format tak didukung). Coba JPG/PNG.')); };
    im.src = url;
  });
}

// dataUrl: "data:image/jpeg;base64,..."; ctx: { categories:[names], today:'YYYY-MM-DD' }
// Returns { amount, currency, desc, category, side, date, note, confidence }.
export async function scanReceipt(dataUrl, ctx) {
  const key = aiKey();
  if (!key) throw new Error('Isi API key AI dulu di Pengaturan → AI');
  if (!key.startsWith('sk-ant-')) throw new Error('API key salah — yang ditempel harus NILAI key (diawali "sk-ant-…"), bukan alamat web seperti console.anthropic.com. Perbaiki di Pengaturan → AI.');
  const m = /^data:(image\/[a-zA-Z]+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Gambar tidak valid');
  const [, media, b64] = m;
  const cats = ctx.categories;

  const tool = {
    name: 'catat_struk',
    description: 'Isi 1 transaksi dari foto struk belanja.',
    input_schema: {
      type: 'object', additionalProperties: false,
      required: ['amount', 'currency', 'desc', 'category', 'side', 'date', 'confidence'],
      properties: {
        amount: { type: 'number', description: 'Total akhir yang dibayar, angka POSITIF (bukan subtotal).' },
        currency: { type: 'string', enum: ['TRY', 'IDR'], description: 'Struk Turki/₺ = TRY, struk Indonesia/Rp = IDR.' },
        desc: { type: 'string', description: 'Nama merchant/toko singkat, mis. "Migros", "Onur Market".' },
        category: { type: 'string', enum: cats, description: 'Pilih HANYA dari daftar ini; kalau ragu ambil yang terdekat & turunkan confidence.' },
        side: { type: 'string', enum: ['out', 'in'], description: 'out = pengeluaran (hampir selalu), in = pemasukan/refund.' },
        date: { type: 'string', description: 'Tanggal struk YYYY-MM-DD; kalau tak terbaca pakai hari ini.' },
        note: { type: 'string', description: 'Catatan singkat opsional (mis. item utama).' },
        confidence: { type: 'number', description: 'Keyakinan pada kategori, 0..1.' },
        items: {
          type: 'array',
          description: 'Rincian tiap baris barang di struk (untuk lacak harga per item). Kosongkan kalau struk tak merinci item.',
          items: {
            type: 'object', additionalProperties: false, required: ['name', 'canonical', 'price', 'category'],
            properties: {
              name: { type: 'string', description: 'Nama barang apa adanya di struk, mis. "Havuç", "Süt 1L".' },
              qty: { type: 'number', description: 'Barang timbang (ada KG/berat di baris itu): berat dalam kg PERSIS dari baris barang itu sendiri (mis. 0.358) — jangan ambil berat baris lain. Barang satuan: jumlah barang. Multipack (6x200ml): jumlah kemasan. Default 1 kalau tak jelas.' },
              unit: { type: 'string', description: 'Satuan: "kg" untuk barang timbang, "adet" untuk barang satuan/kemasan, "lt" untuk cairan curah. Kosong kalau tak ada.' },
              price: { type: 'number', description: 'Harga total baris itu (positif) = angka di kolom kanan baris nama barang.' },
              unitPrice: { type: 'number', description: 'Harga per satuan dari baris pengali ("2 X 75,00" → 75; "0,420 kg X 35,90" → 35.9). Kosongkan kalau tak ada baris pengali.' },
              canonical: { type: 'string', description: 'Nama BAKU & generik barang ini dalam Bahasa Indonesia — tanpa merek, varietas, atau berat. Mis. "Apel" (dari Elma/M ELMA LEYDI), "Wortel" (Havuç), "Susu" (Süt), "Pisang" (Muz), "Bawang Bombay" (Soğan kuru/sarı), "Bawang Merah" (Soğan mor/kırmızı), "Daun Bawang" (Taze soğan), "Selada" (Kıvırcık/Marul), "Cokelat" (Çikolata, Nestlé Damak, Ülker), "Minyak Zaitun" (Zeytinyağı, Riviera) vs "Minyak Bunga Matahari" (Ayçiçek yağı). Dipakai mengelompokkan barang sama walau namanya beda antar toko.' },
              category: { type: 'string', enum: cats, description: 'Kategori untuk BARANG INI: bahan masak/sayur/buah/daging=Food, sabun/pembersih/rumah tangga=Household, cemilan/cokelat/granola/mie instan/kopi=Wants. Dari enum.' },
            },
          },
        },
      },
    },
  };

  const sys = 'Kamu asisten pencatat keuangan pribadi. Baca foto struk dan panggil tool catat_struk '
    + 'dengan 1 transaksi. amount = total akhir dibayar (positif). Mata uang: ₺/TL/Turki = TRY, Rp/Indonesia = IDR. '
    + 'category WAJIB dari daftar enum; kalau tidak yakin pilih yang paling mendekati dan set confidence rendah. '
    + 'Jangan mengarang nominal — kalau total tak terbaca, perkirakan dari item dan turunkan confidence. '
    + 'Isi juga "items": tiap baris barang di struk dengan nama apa adanya (name), nama baku generik Bahasa Indonesia '
    + '(canonical, mis. "Apel" dari "M ELMA LEYDI KG"), qty/berat, satuan, harga baris, DAN category per barang '
    + '(bahan masak/sayur/buah/daging=Needs-Food, sabun/pembersih=Needs-Household, cemilan/cokelat/granola/mie instan/kopi=Wants). '
    + 'canonical dipakai mengelompokkan barang sama lintas toko — pakai nama paling generik tanpa merek/varietas. '
    + 'WAJIB isi canonical DAN category untuk SETIAP item (jangan dikosongkan). Tiap baris struk = tepat 1 item, jangan diulang. '
    + 'Barang timbang: qty = berat kg dari baris itu sendiri, unit "kg", price = harga baris. '
    + 'PENTING (A101, BİM, Şok, Migros): baris pengali seperti "2 X 75,00" atau "0,420 kg X 35,90" dicetak DI ATAS nama barangnya — '
    + 'pasangkan dengan barang DI BAWAHNYA, bukan barang di atasnya. Barang tanpa baris pengali di atasnya = qty 1. '
    + 'Cek tiap item: qty × unitPrice = price; dan jumlah semua price = total struk (TOPLAM). Kalau tidak cocok, baca ulang pasangannya. '
    + 'Kosongkan array items hanya kalau struk benar-benar tidak merinci barang.';

  const model = aiModel();
  const body = {
    model, max_tokens: 8192, system: sys,
    tools: [tool], tool_choice: { type: 'auto' },
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64', media_type: media, data: b64 } },
      { type: 'text', text: `Kategori valid: ${cats.join(', ')}.\nHari ini: ${ctx.today}.\nEkstrak transaksinya dan panggil tool catat_struk.` },
    ] }],
  };
  // OCR struk tidak butuh "berpikir" — matikan di Haiku (default) biar jatah token penuh untuk hasil + lebih cepat.
  // (Opus/Sonnet 5.x menolak thinking:disabled, jadi dibiarkan di sana; max_tokens 8192 sudah cukup lega.)
  if (model === 'claude-haiku-5-5') body.thinking = { type: 'disabled' };

  let res;
  try {
    res = await fetch(API, { method: 'POST', headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    }, body: JSON.stringify(body) });
  } catch (e) { throw new Error('Gagal menghubungi AI (jaringan/CORS): ' + e.message); }

  if (!res.ok) {
    let msg = res.status + '';
    try { const j = await res.json(); msg = (j.error && j.error.message) || JSON.stringify(j); } catch { try { msg = await res.text(); } catch {} }
    if (res.status === 401) throw new Error('API key AI ditolak (401). Pastikan yang ditempel NILAI key "sk-ant-…" yang benar (bukan nama/alamat web). Cek di Pengaturan → AI.');
    if (res.status === 400 && /credit|balance/i.test(String(msg))) throw new Error('Saldo kredit Anthropic habis. Isi saldo di console.anthropic.com → Billing.');
    throw new Error('AI gagal (' + res.status + '): ' + String(msg).slice(0, 180));
  }
  const data = await res.json();
  const use = (data.content || []).find((b) => b.type === 'tool_use' && b.name === 'catat_struk');
  let r = use && use.input;
  if (!r) { // model replied with text instead of calling the tool — try to parse JSON out of it
    const txt = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const mj = txt.match(/\{[\s\S]*\}/);
    if (mj) { try { r = JSON.parse(mj[0]); } catch {} }
  }
  if (!r) {
    const why = data.stop_reason === 'max_tokens' ? ' (jawaban kepanjangan/terpotong — coba lagi)'
      : data.stop_reason === 'refusal' ? ' (ditolak filter — coba foto lain)'
      : data.stop_reason ? ' (alasan: ' + data.stop_reason + ')' : '';
    throw new Error('AI tidak mengembalikan hasil' + why + '. Coba foto struk lebih jelas/terang.');
  }
  // normalise
  r.amount = Math.abs(Number(r.amount) || 0);
  r.currency = r.currency === 'IDR' ? 'IDR' : 'TRY';
  r.side = r.side === 'in' ? 'in' : 'out';
  if (!cats.includes(r.category)) r.category = '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) r.date = ctx.today;
  r.confidence = Math.max(0, Math.min(1, Number(r.confidence) || 0));
  r.items = Array.isArray(r.items) ? r.items
    .map((it) => ({ name: String(it.name || '').trim(), canonical: String(it.canonical || '').trim(), qty: Math.abs(Number(it.qty) || 0) || 1, unit: String(it.unit || '').trim(), price: Math.abs(Number(it.price) || 0), category: cats.includes(it.category) ? it.category : (r.category || '') }))
    .filter((it) => it.name && it.price) : [];
  return r;
}
