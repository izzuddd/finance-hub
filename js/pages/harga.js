// Harga Barang — price history per item, captured from scanned receipts (price_log).
// List of products with trend; tap one to see its unit-price over time + every record.
// Records can be edited, deleted, or added manually.
import * as price from '../price.js';
import * as db from '../db.js';
import { esc, fmtMoney, uid, todayStr } from '../util.js';
import { $, card, row, lineChart, PALETTE, openModal, toast } from '../ui.js';

const st = { q: '', open: null };

function trendTag(pct) {
  if (!pct) return '<span class="badge">tetap</span>';
  const up = pct > 0;
  return `<span class="badge ${up ? 'r' : 'g'}">${up ? '▲' : '▼'} ${Math.abs(pct)}%</span>`;
}

// One block per item (baku name); under it one line per store, cheapest first. Tap a store → its history.
function listHTML() {
  let its = price.items();
  const q = st.q.trim().toLowerCase();
  if (q) its = its.filter((it) => it.name.toLowerCase().includes(q) || it.norm.includes(q) || it.stores.some((s) => String(s.store).toLowerCase().includes(q)));
  if (!its.length) return `<div class="note" style="padding:8px">${price.groups().length ? 'Tak ada yang cocok.' : 'Belum ada data harga. Scan struk di menu Catat (item otomatis terlacak), atau tambah manual lewat tombol di bawah.'}</div>`;
  return its.map((it) => `<div class="pitem"><div class="nm">${esc(it.name)} <span class="m">· ${it.stores.length} toko</span></div>` + it.stores.map((g) => {
    const warn = g.warn, best = it.best === g;
    return row(
      `${best ? '✅ ' : ''}${esc(g.store || '(tanpa toko)')}`,
      `${g.count}× · terakhir ${esc(g.last.date)}${warn ? ` · <span class="badge w">⚠ ${esc(warn)}</span>` : ''}`,
      `${fmtMoney(g.lastPrice, g.currency)}<span class="m">/${g.last.unit || 'unit'}</span>`,
      trendTag(g.trendPct),
      ` data-item="${encodeURIComponent(g.key)}" role="button" tabindex="0"`,
    );
  }).join('') + '</div>').join('');
}

function detailHTML(key) {
  const recs = price.history(key);
  if (!recs.length) { st.open = null; return ''; }
  const last0 = recs[recs.length - 1], name = last0.canon || last0.name, cur = last0.currency, store = last0.store || '';
  const labels = recs.map((r) => String(r.date).slice(2));
  const chart = recs.length > 1
    ? lineChart(labels, [{ name: 'Harga/unit', color: PALETTE[0], values: recs.map((r) => Number(r.unitPrice) || 0), area: true }], { zero: true })
    : '<div class="note">Baru 1 catatan — tren muncul setelah ada ≥2.</div>';
  const first = recs[0], last = recs[recs.length - 1];
  const fu = Number(first.unitPrice) || 0, lu = Number(last.unitPrice) || 0;
  const pct = fu > 0 ? Math.round(((lu - fu) / fu) * 100) : 0;
  const summary = `<div class="note">Dari <b>${fmtMoney(fu, cur)}</b> (${esc(first.date)}) → <b>${fmtMoney(lu, cur)}</b> (${esc(last.date)}) · ${trendTag(pct)} · <span class="m">ketuk baris untuk ubah</span></div>`;
  const all = db.all('price_log');
  const rows = recs.slice().reverse().map((r) => { const w = price.suspect(r, all); return row(
    esc(r.name),
    `${esc(r.date)} · ${r.qty}${r.unit ? ' ' + esc(r.unit) : ''} · ${fmtMoney(Number(r.price) || 0, r.currency)}${w ? ` · <span class="badge w">⚠ ${esc(w)}</span>` : ''}`,
    `${fmtMoney(Number(r.unitPrice) || 0, r.currency)}<span class="m">/${r.unit || 'unit'}</span>`,
    `<button class="edit-ico" data-del="${esc(r.id)}">🗑</button>`,
    ` data-edit="${esc(r.id)}" role="button" tabindex="0"`,
  ); }).join('');
  return card(`<button class="refresh" id="pBack">‹ kembali</button> ${esc(name)}${store ? ' · ' + esc(store) : ''} <button class="refresh" id="pAdd">+ harga</button>`, chart + summary + rows);
}

// Edit/add a single price record.
function recordModal(el, S, rec, nameHint, curHint, storeHint) {
  const r = rec || {};
  openModal({ title: rec ? 'Ubah harga' : 'Tambah harga manual', sub: rec ? esc(r.name) : 'Catat harga sebuah barang',
    fields: [
      { k: 'date', label: 'Tanggal', type: 'date', value: r.date || todayStr() },
      { k: 'name', label: 'Nama di struk', type: 'text', value: r.name || nameHint || '', placeholder: 'mis. M ELMA LEYDI KG' },
      { k: 'canon', label: 'Nama grup/baku (opsional)', type: 'text', value: r.canon || '', placeholder: 'mis. Apel — untuk gabung lintas toko' },
      { k: 'qty', label: 'Qty / berat', type: 'number', value: r.qty ?? 1 },
      { k: 'unit', label: 'Satuan (kg, adet, lt…)', type: 'text', value: r.unit || '' },
      { k: 'price', label: 'Harga total baris', type: 'number', value: r.price ?? '' },
      { k: 'store', label: 'Toko (grup per toko)', type: 'text', value: r.store || storeHint || '', placeholder: 'mis. Onur Market, Carrefour' },
      { k: 'currency', label: 'Mata uang', type: 'select', options: ['TRY', 'IDR'], value: r.currency || curHint || 'TRY' }],
    onSave: (v) => {
      const { qty, unit } = price.normUnit(Math.abs(Number(v.qty) || 0) || 1, v.unit), p = Math.abs(Number(v.price) || 0);
      if (!String(v.name).trim() || !p) throw new Error('Isi nama & harga');
      const canon = String(v.canon || '').trim();
      const norm = price.normName(canon || v.name);
      const saved = {
        id: r.id || uid('pr-'), date: v.date || todayStr(), name: String(v.name).trim(), canon, norm,
        qty, unit, price: p, unitPrice: Math.round((p / qty) * 100) / 100,
        currency: v.currency || 'TRY', store: String(v.store || '').trim(), link: r.link || '',
      };
      db.put('price_log', saved);
      toast(rec ? 'Harga diperbarui ✓' : 'Harga ditambah ✓');
      st.open = price.keyOf(saved); // follow the item×store (name/store change may move it)
      render(el, S);
    },
    onDelete: rec ? () => { price.removeRow(r.id); toast('Dihapus ✓'); if (!price.history(st.open).length) st.open = null; render(el, S); } : null,
  });
}

export function render(el, S) {
  if (st.open) {
    el.innerHTML = detailHTML(st.open);
    const recs = price.history(st.open), lastR = recs[recs.length - 1] || {}, nm = lastR.canon || lastR.name || '', cur = lastR.currency || 'TRY', store = lastR.store || '';
    const back = $('pBack'); if (back) back.onclick = () => { st.open = null; render(el, S); };
    const add = $('pAdd'); if (add) add.onclick = () => recordModal(el, S, null, nm, cur, store);
    el.querySelectorAll('[data-del]').forEach((n) => n.addEventListener('click', (e) => { e.stopPropagation(); price.removeRow(n.dataset.del); if (!price.history(st.open).length) st.open = null; render(el, S); }));
    el.querySelectorAll('[data-edit]').forEach((n) => n.addEventListener('click', () => recordModal(el, S, db.get('price_log', n.dataset.edit))));
    return;
  }
  el.innerHTML = card('Harga Barang — dari struk yang discan',
    `<input id="pSearch" placeholder="Cari barang… mis. Havuç" value="${esc(st.q)}" autocomplete="off">
     <div class="note">Tiap barang dikelompokkan per nama baku, lalu per toko (✅ = termurah di satuan yang sama). ⚠ = data perlu dicek. Ketuk toko untuk lihat tren & ubah harganya.</div>
     <div id="priceList">${listHTML()}</div>
     <button class="btn small ghost fab-add" id="pAddNew">+ Tambah harga manual</button>`);
  const search = $('pSearch');
  if (search) search.addEventListener('input', () => { st.q = search.value; const lst = $('priceList'); if (lst) { lst.innerHTML = listHTML(); bindRows(el, S); } });
  const addNew = $('pAddNew'); if (addNew) addNew.onclick = () => recordModal(el, S, null, st.q, 'TRY');
  bindRows(el, S);
}

function bindRows(el, S) {
  el.querySelectorAll('[data-item]').forEach((n) => n.addEventListener('click', () => { st.open = decodeURIComponent(n.dataset.item); render(el, S); }));
}
