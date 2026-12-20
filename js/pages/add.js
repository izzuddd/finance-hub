// Catat: one tab-less form for all entries. The Kategori dropdown (grouped by Needs/Wants/… ) drives it —
// pick a Transfer category and the transfer fields appear; a small Keluar/Masuk switch sets the direction.
import * as db from '../db.js';
import * as M from '../model.js';
import * as ai from '../ai.js';
import * as price from '../price.js';
import { esc, fmtIDR, fmtTL, fmtMoney, parseAmount, todayStr, cycleOf, cycleLabel, uid } from '../util.js';
import { $, toast, openModal, closeModal, row } from '../ui.js';

const st = { draft: {} };

const isTransfer = (cat) => M.categoryGroup(cat) === 'Transfer';
const defaultSide = (cat) => (M.categoryGroup(cat) === 'Income' ? 'in' : 'out'); // most categories are money out
const sideOf = (cat) => (isTransfer(cat) ? '' : (st.draft.sign || defaultSide(cat)));
const defaultCat = () => (M.categories().find((c) => c.group === 'Needs') || M.categories()[0] || {}).name || 'Needs - Food';

export function render(el, S) {
  document.body.removeAttribute('data-catat'); // single card with its own 2-column grid
  el.innerHTML = form(st.draft.category || defaultCat());
  bindForm(el, S);
}

// grouped Kategori dropdown: each big group is an <optgroup>, options show the short name
function catSelect(selected) {
  const ORDER = ['Income', 'Needs', 'Wants', 'Invest', 'Giving', 'Saving', 'Loan', 'Pulkam', 'Transfer'];
  const groups = {};
  M.categories().forEach((c) => { (groups[c.group] = groups[c.group] || []).push(c.name); });
  const keys = Object.keys(groups).sort((a, b) => ((ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99)));
  return `<select id="fCategory">${keys.map((g) => `<optgroup label="${esc(g)}">${groups[g]
    .map((n) => `<option value="${esc(n)}"${n === selected ? ' selected' : ''}>${esc(n.replace(g + ' - ', ''))}</option>`).join('')}</optgroup>`).join('')}</select>`;
}

// ------------------------------------------------------------------ form
function form(cat) {
  const accs = M.accountNames();
  const d = st.draft;
  const transfer = isTransfer(cat);
  const side = sideOf(cat);
  const from = d.from || (transfer ? 'Mandiri' : 'AKBANK');
  const date = d.date || todayStr();

  // LEFT column: rate (TRY), amount, direction switch (non-transfer), date, from-account
  let left = rateCard(cycleOf(date));
  left += `<label>Jumlah — bisa rumus, mis. 1155.88-240-150</label><input id="fAmount" class="amount-input" inputmode="decimal" autocomplete="off" value="${esc(d.amount || '')}" placeholder="0"><div class="hint" id="convHint"></div>`;
  if (!transfer) {
    left += `<div class="seg dir-seg" id="dirSeg"><button data-dir="out" class="${side === 'out' ? 'active' : ''}">− Keluar</button><button data-dir="in" class="${side === 'in' ? 'active' : ''}">＋ Masuk</button></div>`;
  }
  left += `<div class="flex2"><div><label>Tanggal</label><input id="fDate" type="date" value="${date}"><div class="note" id="cycleNote"></div></div>
        <div><label>${side === 'in' ? 'Masuk ke akun' : 'Dari akun'}</label><select id="fFrom">${accs.map((a) => `<option${a === from ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></div></div>`;

  // RIGHT column: category dropdown, then transfer fields (if transfer) or a hint, then description & note
  let right = `<label>Kategori</label>${catSelect(cat)}`;
  if (transfer) {
    const to = d.to || 'AKBANK';
    right += `<label>Ke akun</label><select id="fTo">${accs.map((a) => `<option${a === to ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select>
      <div class="flex2"><div><label>Biaya admin (IDR)</label><input id="fAdmin" inputmode="decimal" value="${esc(d.admin || '')}" placeholder="mis. 2500"></div>
      <div><label>TL diterima (top up)</label><input id="fTl" inputmode="decimal" value="${esc(d.tl || '')}" placeholder="mis. 5000"></div></div>
      <div class="flex2"><div><label>Flip biaya tetap</label><input id="fFlipFixed" inputmode="decimal" value="${db.setting('flip', {}).fixed ?? 68000}"></div>
      <div><label>Flip fee (%)</label><input id="fFlipPct" inputmode="decimal" value="${db.setting('flip', {}).pct ?? 1.5}"></div></div><div class="note" id="flipHint"></div>`;
  } else {
    right += `<div class="note" id="catHint">${catHint(cat)}</div>`;
  }
  right += `<label>Keterangan</label><input id="fDesc" list="descList" value="${esc(d.desc || '')}" placeholder="mis. Migros"><datalist id="descList">${recentDescs(side === 'in').map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        <label>Catatan (opsional)</label><input id="fNote" value="${esc(d.note || '')}">`;

  return `<div class="card catat-card">
    <div class="scanrow"><label class="btn ghost filebtn" id="scanBtn">📷 Scan struk (AI)<input type="file" id="scanFile" accept="image/*" capture="environment" hidden></label>
      <span class="note" id="scanHint">${ai.hasAI() ? 'Foto struk → AI isi otomatis, tetap bisa kamu edit.' : 'Aktifkan dulu di Pengaturan → AI.'}</span></div>
    <div class="catat-2col"><div class="c2col">${left}</div><div class="c2col">${right}</div></div>
    <button class="btn" id="btnSave">Simpan</button></div>`;
}
// Scan a receipt photo → AI fills the draft; every field stays editable before Simpan.
async function onScan(el, S, file) {
  if (!file) return;
  if (!ai.hasAI()) return toast('Set API key AI dulu di Pengaturan → AI', 4000);
  const hint = $('scanHint'), btn = $('scanBtn');
  try {
    if (hint) hint.textContent = '📷 Membaca struk…';
    if (btn) btn.classList.add('busy');
    const img = await ai.fileToImageData(file);
    const r = await ai.scanReceipt(img, { categories: M.categoryNames(), today: todayStr() });
    saveDraft();
    const distinct = new Set((r.items || []).map((i) => i.category).filter(Boolean));
    if (btn) btn.classList.remove('busy');
    if ((r.items || []).length && distinct.size > 1) { // struk campur → layar pisah per kategori
      if (hint) hint.textContent = '';
      openSplitReview(el, S, r);
      return;
    }
    st.draft = { ...st.draft, amount: r.amount ? String(r.amount) : '', category: r.category || st.draft.category || defaultCat(),
      sign: r.side, desc: r.desc || '', date: r.date, from: r.currency === 'TRY' ? 'AKBANK' : 'Mandiri', to: st.draft.to, note: r.note || '',
      _items: r.items || [], _cur: r.currency };
    render(el, S);
    const pct = Math.round(r.confidence * 100);
    const nItem = (r.items || []).length;
    toast(`Struk terbaca ✓ ${r.category || '(kategori?)'}${nItem ? ` · ${nItem} item harga` : ''} — cek & edit dulu (yakin ${pct}%)`, 4500);
  } catch (e) {
    if (hint) hint.textContent = '';
    if (btn) btn.classList.remove('busy');
    toast(e.message || 'Scan gagal', 6000);
  }
}
// Group items by category; amounts scaled pro-rata so they sum to the receipt total (spreads discounts).
function splitGroups(items, total) {
  const r2 = (x) => Math.round(x * 100) / 100;
  const allSum = items.reduce((a, i) => a + (Number(i.price) || 0), 0);
  const scale = allSum > 0 && total > 0 ? total / allSum : 1;
  const map = new Map();
  items.forEach((it) => { const c = it.category || ''; const g = map.get(c) || { category: c, items: [], raw: 0 }; g.items.push(it); g.raw += Number(it.price) || 0; map.set(c, g); });
  const groups = [...map.values()].map((g) => ({ category: g.category, items: g.items, amount: r2(g.raw * scale) }));
  if (total > 0 && groups.length) { // fix rounding drift onto the biggest group
    const diff = r2(total - groups.reduce((a, g) => a + g.amount, 0));
    if (diff) { const big = groups.reduce((m, g) => (g.amount > m.amount ? g : m), groups[0]); big.amount = r2(big.amount + diff); }
  }
  groups.sort((a, b) => b.amount - a.amount);
  return groups;
}
// Review screen for a mixed receipt: one line per item (category editable), live subtotals, save as N transactions.
function openSplitReview(el, S, r) {
  const m = $('modal'), items = (r.items || []).map((it) => ({ ...it })), cur = r.currency === 'IDR' ? 'IDR' : 'TRY';
  const total = Number(r.amount) || items.reduce((a, i) => a + (Number(i.price) || 0), 0);
  const cats = M.categoryNames(), fmt = (n) => fmtMoney(n, cur);
  let acct = cur === 'TRY' ? 'AKBANK' : 'Mandiri', date = /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : todayStr();
  const sumHTML = () => { const g = splitGroups(items, total);
    return g.map((x) => `<div class="s sub"><span>${esc(x.category || '(tanpa kategori)')} <span class="m">${x.items.length}×</span></span><span><b>${fmt(x.amount)}</b></span></div>`).join('')
      + `<div class="s"><span><b>Total ${g.length} transaksi</b></span><span><b>${fmt(total)}</b></span></div>`; };
  m.innerHTML = `<div class="grab"></div><h2>Pisah per kategori</h2>
    <div class="sub">${esc(r.desc || 'Struk')} · ${fmt(total)} · ubah kategori barang bila ada yang salah</div>
    <div class="mbody">
      <div class="flex2"><div><label>Tanggal</label><input id="spDate" type="date" value="${date}"></div>
        <div><label>Akun</label><select id="spAcct">${M.accountNames().map((a) => `<option${a === acct ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></div></div>
      <div class="splitsum" id="spSum">${sumHTML()}</div>
      <div class="note warn" id="spChk" style="display:none"></div>
      <label>Barang (${items.length})</label>
      <div class="splititems">${items.map((it, i) => `<div class="s sub splititem"><span>${esc(it.name)}${it.unitPrice ? ` <span class="m">${it.qty} × ${it.unitPrice}</span>` : ''}</span>
        <select data-ic="${i}">${cats.map((c) => `<option${c === it.category ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
        <div class="spx"><input class="c" data-ix="${i}" data-f="canonical" value="${esc(it.canonical || '')}" placeholder="nama baku">
        <input class="p" data-ix="${i}" data-f="price" type="number" step="any" value="${Number(it.price) || 0}" title="harga baris"><input class="q" data-ix="${i}" data-f="qty" type="number" step="any" value="${it.qty ?? 1}"><input class="u" data-ix="${i}" data-f="unit" value="${esc(it.unit || '')}" placeholder="kg/adet">
        <span class="m" id="spw${i}"></span></div>`).join('')}</div>
      <div class="note">Per barang: nama baku · harga baris · jumlah/berat · satuan. Dipakai untuk kategori & membandingkan harga antar toko. ⚠ = kemungkinan salah baca.</div>
    </div>
    <div class="mbtns"><button class="btn ghost" id="spCancel">Batal</button><button class="btn" id="spSave"></button></div>`;
  // item prices should add up to the receipt total; a gap usually means a misread/shifted line
  const check = () => { const s = items.reduce((a, i) => a + (Number(i.price) || 0), 0), gap = Math.round((total - s) * 100) / 100, c = $('spChk');
    c.style.display = Math.abs(gap) > 0.5 ? '' : 'none';
    c.innerHTML = `⚠ Jumlah harga barang ${fmt(s)} ≠ total struk ${fmt(total)} (selisih ${fmt(gap)}). Cek harga per barang — mungkin baris "2 X …" terpasang ke barang yang salah.`; };
  const refresh = () => { $('spSum').innerHTML = sumHTML(); $('spSave').textContent = 'Simpan ' + splitGroups(items, total).length + ' transaksi'; check(); };
  $('spDate').onchange = () => { date = $('spDate').value || date; };
  $('spAcct').onchange = () => { acct = $('spAcct').value; };
  m.querySelectorAll('[data-ic]').forEach((sel) => sel.addEventListener('change', () => { items[+sel.dataset.ic].category = sel.value; refresh(); }));
  // per-item unit price + sanity check against earlier records of the same item
  const peek = (i) => { const it = items[i], { qty, unit } = price.normUnit(Math.abs(Number(it.qty) || 0) || 1, it.unit);
    const up = Math.round(((Number(it.price) || 0) / qty) * 100) / 100;
    const q0 = Math.abs(Number(it.qty) || 0) || 1, u0 = Number(it.unitPrice) || 0; // qty × printed unit price must equal the line
    const w = u0 && Math.abs(q0 * u0 - (Number(it.price) || 0)) > 0.05 ? `qty × ${u0} ≠ harga baris`
      : price.suspect({ name: it.name, norm: price.normName(it.canonical || it.name), unit, unitPrice: up });
    $('spw' + i).innerHTML = `${fmt(up)}/${unit || 'unit'}${w ? ` <span class="badge w">⚠ ${esc(w)}</span>` : ''}`; };
  items.forEach((_, i) => peek(i));
  m.querySelectorAll('[data-ix]').forEach((n) => n.addEventListener('input', () => {
    const i = +n.dataset.ix; items[i][n.dataset.f] = n.dataset.f === 'price' ? Math.abs(parseFloat(n.value) || 0) : n.value;
    if (n.dataset.f !== 'canonical') items[i].unitPrice = 0; // edited by hand: drop the AI's qty×price check
    peek(i); if (n.dataset.f === 'price') refresh(); }));
  $('spCancel').onclick = closeModal;
  $('spSave').onclick = () => {
    const groups = splitGroups(items, total).filter((g) => g.amount > 0 && g.category);
    if (!groups.length) return toast('Isi kategori minimal 1 barang');
    const link = uid('lk-');
    groups.forEach((g) => M.saveTx({ id: uid('tx-'), date, desc: r.desc || 'Struk', category: g.category, amount: -Math.abs(g.amount), account: acct, to: '', note: 'struk (split)', link }));
    price.logItems(items, { date, currency: cur, store: r.desc || '', link });
    closeModal();
    toast(`Tersimpan ✓ ${groups.length} transaksi · ${fmt(total)}`, 4500);
    st.draft = { from: acct, date, category: groups[0].category, sign: 'out' };
    render(el, S);
  };
  refresh();
  $('overlay').classList.add('show');
}
function recentDescs(income) {
  const seen = new Set();
  const list = M.txSorted(db.all('transactions')).filter((t) => (income ? t.amount > 0 : t.amount < 0));
  for (const t of list) { if (t.desc) seen.add(t.desc); if (seen.size > 40) break; }
  return [...seen];
}
function rateCard(cycle) {
  const r = M.rateFor(cycle), own = M.hasOwnRate(cycle), rec = M.rateRecommendation(cycle);
  return `<div class="ratebar"><div><b>Kurs ${cycleLabel(cycle)}:</b> ₺1 = Rp ${r ? r.toLocaleString('id-ID') : '–'}${own ? '' : ' <span class="badge w">dari siklus lalu</span>'}
    ${rec.recommended ? `<div class="m">Dari top-up siklus ini: <b>${rec.recommended}</b></div>` : ''}</div>
    <div><button class="btn small ghost" data-rate="${cycle}" data-rec="${rec.recommended}">ubah</button></div></div>`;
}
function editRate(cycle, rec) {
  openModal({ title: 'Kurs TL — siklus ' + cycleLabel(cycle, true), sub: 'Semua transaksi TL di siklus ini dikonversi dengan kurs ini (seperti sel L1). Ubah kurs → jumlah TL tiap pos di Budget dihitung ulang otomatis (rupiahnya tetap).',
    fields: [{ k: 'rate', label: 'IDR per ₺1', type: 'number', value: M.rateFor(cycle) || '', note: rec ? 'Rekomendasi dari top-up: <b>' + rec + '</b>' : '' }],
    onSave: (v) => {
      if (!v.rate) throw new Error('Isi kurs');
      // setel kurs + hitung ulang jumlah TL tiap pos (IDR patokan tetap)
      const res = M.applyTLRate(cycle, v.rate);
      toast(res ? 'Kurs disimpan ✓ pos TL dihitung ulang (total ' + fmtTL(res.sumTL) + ')' : 'Kurs disimpan ✓');
      try { window.__hub && window.__hub.refresh && window.__hub.refresh(); } catch (e) {}
    } });
}
function bindForm(el, S) {
  const upd = () => {
    const amt = parseAmount($('fAmount').value);
    const from = $('fFrom').value;
    const date = $('fDate').value || todayStr();
    const c = cycleOf(date);
    $('cycleNote').textContent = '→ siklus ' + cycleLabel(c, true);
    $('convHint').textContent = amt ? (M.isTRY(from) ? fmtTL(amt) + ' ≈ ' + fmtIDR(amt * M.rateFor(c)) : fmtIDR(amt)) : '';
    if ($('flipHint')) {
      const fixed = parseAmount($('fFlipFixed').value), p = parseAmount($('fFlipPct').value), tl = parseAmount($('fTl').value);
      const parts = [];
      const fi = (amt - fixed) / (1 + p / 100);
      if (amt && fi > 0) parts.push(`Input di Flip: <b>${fmtIDR(fi)}</b> (+ ${fmtIDR(fixed)} + ${p}% = ${fmtIDR(amt)})`);
      if (amt && tl > 0) parts.push(`Kurs efektif: <b>₺1 = Rp ${Math.round(amt / tl).toLocaleString('id-ID')}</b>`);
      $('flipHint').innerHTML = parts.join('<br>');
    }
  };
  ['fAmount', 'fDate', 'fFrom', 'fAdmin', 'fTl', 'fFlipFixed', 'fFlipPct'].forEach((id) => $(id) && $(id).addEventListener('input', upd));
  $('fFrom').addEventListener('change', upd);
  // changing category may switch to/from transfer and reset the natural direction → re-render
  $('fCategory').addEventListener('change', () => { saveDraft(); st.draft.category = $('fCategory').value; st.draft.sign = ''; render(el, S); });
  el.querySelectorAll('#dirSeg button').forEach((b) => (b.onclick = () => { saveDraft(); st.draft.sign = b.dataset.dir; render(el, S); }));
  el.querySelectorAll('[data-rate]').forEach((n) => n.addEventListener('click', () => editRate(n.dataset.rate, Number(n.dataset.rec) || 0)));
  if ($('scanFile')) $('scanFile').addEventListener('change', (e) => onScan(el, S, e.target.files[0]));
  upd();
  $('btnSave').onclick = () => save(el, S);
}
function saveDraft() {
  if (!$('fAmount')) return;
  st.draft = { ...st.draft, amount: $('fAmount').value, date: $('fDate').value, from: $('fFrom').value, desc: $('fDesc').value, note: $('fNote').value,
    category: $('fCategory')?.value, to: $('fTo')?.value, admin: $('fAdmin')?.value, tl: $('fTl')?.value };
}
// Trip / mudik spending (tickets, costs during the trip) is paid from the Travelling pocket: it lives in
// the saving domain, so the Pulkam group is kept out of the daily cash flow (Needs/Wants/… totals).
function catHint(c) {
  if (M.categoryGroup(c) === 'Pulkam') return '✈ Biaya trip/mudik (tiket, selama trip) — dibayar dari kantong <b>Travelling</b>, <b>tidak masuk</b> cashflow harian.';
  if (/Transport/i.test(c)) return 'Transport harian (Istanbul Kart, dll.). Tiket mudik/liburan pakai kategori ✈ Pulkam.';
  if (M.categoryGroup(c) === 'Loan') return 'Utang-piutang. Pakai <b>Keluar</b> saat meminjamkan/bayar, <b>Masuk</b> saat menerima.';
  return '';
}
function save(el, S) {
  const amt = parseAmount($('fAmount').value);
  const cat = $('fCategory').value;
  let desc = $('fDesc').value.trim();
  const date = $('fDate').value || todayStr();
  const from = $('fFrom').value, note = $('fNote').value.trim();
  if (!amt) return toast('Isi jumlah');
  if (isTransfer(cat)) {
    const to = $('fTo').value, admin = parseAmount($('fAdmin').value), tl = parseAmount($('fTl').value);
    if (!desc) desc = tl > 0 ? 'Top Up TL' : 'Transfer ' + from + ' to ' + to;
    const link = uid('lk-'), base = { date, category: '', note, link };
    // IDR out (To only for IDR→IDR), admin, +TL on the TL account
    M.saveTx({ ...base, id: uid('tx-'), desc, amount: -Math.abs(amt), account: from, to: tl > 0 ? '' : to });
    if (admin > 0) M.saveTx({ ...base, id: uid('tx-'), desc: 'Admin ' + desc, amount: -Math.abs(admin), account: from, to: '' });
    if (tl > 0) M.saveTx({ ...base, id: uid('tx-'), desc, amount: Math.abs(tl), account: to, to: '' });
    const f = db.setting('flip', {}); const fx = parseAmount($('fFlipFixed').value), fp = parseAmount($('fFlipPct').value);
    if (fx !== f.fixed || fp !== f.pct) db.setSetting('flip', { fixed: fx, pct: fp });
    toast('Transfer tersimpan ✓ (' + (1 + (admin > 0) + (tl > 0)) + ' baris)');
  } else {
    if (!desc) return toast('Isi keterangan');
    const income = (st.draft.sign || defaultSide(cat)) === 'in';
    const txId = uid('tx-');
    M.saveTx({ id: txId, date, desc, category: cat, amount: income ? Math.abs(amt) : -Math.abs(amt), account: from, to: '', note, link: '' });
    let extra = '';
    if (!income && st.draft._items && st.draft._items.length) {
      const nn = price.logItems(st.draft._items, { date, currency: M.isTRY(from) ? 'TRY' : 'IDR', store: desc, link: txId });
      if (nn) extra = ` · ${nn} harga barang dilacak`;
    }
    toast('Tersimpan ✓ ' + (income ? '▲ ' : '▼ ') + fmtMoney(amt, M.isTRY(from) ? 'TRY' : 'IDR') + extra);
  }
  st.draft = { from, date, category: cat, sign: st.draft.sign, to: $('fTo')?.value };
  render(el, S);
}

// ------------------------------------------------------------------ shared with the Transaksi page
export function txRow(t) {
  const tl = M.isTRY(t.account);
  // A linked tx WITH a category comes from a split receipt ("struk"); a linked tx with NO
  // category is a real account-to-account transfer. Badge them differently.
  const badge = t.link ? (t.category ? ' <span class="badge">struk</span>' : ' <span class="badge">transfer</span>') : '';
  return row(esc(t.desc) + badge,
    `${esc(t.date)}${t.category ? ' · ' + esc(t.category) : ''}${t.to ? ' · → ' + esc(t.to) : ''}${t.note ? ' · ' + esc(t.note) : ''}`,
    `<span class="${t.amount > 0 ? 'pos' : ''}">${fmtMoney(t.amount, tl ? 'TRY' : 'IDR')}</span>`,
    (tl ? '≈ ' + fmtIDR(M.txIDR(t)) + ' · ' : '') + esc(t.account), ` data-tx="${esc(t.id)}" role="button" tabindex="0"`);
}
export function editTx(id) {
  const t = db.get('transactions', id);
  if (!t) return;
  openModal({ title: 'Ubah: ' + t.desc, sub: 'Siklus ' + cycleLabel(t.cycle, true) + ' · jumlah bertanda (negatif = keluar)',
    fields: [
      { k: 'date', label: 'Tanggal', type: 'date', value: t.date },
      { k: 'desc', label: 'Keterangan', type: 'text', value: t.desc },
      { k: 'amount', label: 'Jumlah (mata uang akun)', type: 'number', value: t.amount },
      { k: 'category', label: 'Kategori', type: 'select', options: M.categoryNames(), value: t.category, allowEmpty: true },
      { k: 'account', label: 'Akun', type: 'select', options: M.accountNames(), value: t.account },
      { k: 'to', label: 'Ke akun (transfer)', type: 'select', options: M.accountNames(), value: t.to, allowEmpty: true },
      { k: 'note', label: 'Catatan', type: 'text', value: t.note },
      { k: 'idr', label: 'Nilai IDR manual (opsional — kosong = pakai kurs siklus)', type: 'number', value: t.idr ?? '' }],
    onSave: (v) => { M.saveTx({ ...t, ...v, amount: Number(v.amount) || 0, idr: v.idr === '' ? '' : Number(v.idr) }); toast('Diperbarui ✓'); },
    onDelete: () => { db.del('transactions', id); toast('Dihapus ✓'); } });
}
