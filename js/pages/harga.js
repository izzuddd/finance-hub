// Harga Barang — price history per item, captured from scanned receipts (price_log).
// List of products with trend; tap one to see its unit-price over time + every record.
import * as price from '../price.js';
import { esc, fmtMoney } from '../util.js';
import { $, card, row, lineChart, PALETTE } from '../ui.js';

const st = { q: '', open: null };

function trendTag(pct) {
  if (!pct) return '<span class="badge">tetap</span>';
  const up = pct > 0;
  return `<span class="badge ${up ? 'r' : 'g'}">${up ? '▲' : '▼'} ${Math.abs(pct)}%</span>`;
}

function listHTML() {
  let groups = price.groups();
  const q = st.q.trim().toLowerCase();
  if (q) groups = groups.filter((g) => g.name.toLowerCase().includes(q) || g.norm.includes(q));
  if (!groups.length) return `<div class="note" style="padding:8px">${price.groups().length ? 'Tak ada yang cocok.' : 'Belum ada data harga. Scan struk di menu Catat — tiap item otomatis terlacak di sini.'}</div>`;
  return groups.map((g) => row(
    esc(g.name),
    `${g.count}× tercatat · terakhir ${esc(g.last.date)}${g.last.store ? ' · ' + esc(g.last.store) : ''}`,
    `${fmtMoney(g.lastPrice, g.currency)}<span class="m">/${g.last.unit || 'unit'}</span>`,
    trendTag(g.trendPct),
    ` data-item="${esc(g.norm)}" role="button" tabindex="0"`,
  )).join('');
}

function detailHTML(norm) {
  const recs = price.history(norm);
  if (!recs.length) { st.open = null; return ''; }
  const name = recs[recs.length - 1].name, cur = recs[recs.length - 1].currency;
  const labels = recs.map((r) => String(r.date).slice(2)); // yy-mm-dd
  const chart = recs.length > 1
    ? lineChart(labels, [{ name: 'Harga/unit', color: PALETTE[0], values: recs.map((r) => Number(r.unitPrice) || 0), area: true }], { zero: true })
    : '<div class="note">Baru 1 catatan — tren muncul setelah ada ≥2.</div>';
  const first = recs[0], last = recs[recs.length - 1];
  const fu = Number(first.unitPrice) || 0, lu = Number(last.unitPrice) || 0;
  const pct = fu > 0 ? Math.round(((lu - fu) / fu) * 100) : 0;
  const summary = `<div class="note">Dari <b>${fmtMoney(fu, cur)}</b> (${esc(first.date)}) → <b>${fmtMoney(lu, cur)}</b> (${esc(last.date)}) · ${trendTag(pct)}</div>`;
  const rows = recs.slice().reverse().map((r) => row(
    `${esc(r.date)}${r.store ? ' · ' + esc(r.store) : ''}`,
    `${r.qty}${r.unit ? ' ' + esc(r.unit) : ''} · total ${fmtMoney(Number(r.price) || 0, r.currency)}`,
    `${fmtMoney(Number(r.unitPrice) || 0, r.currency)}<span class="m">/${r.unit || 'unit'}</span>`,
    `<button class="edit-ico" data-del="${esc(r.id)}">🗑</button>`,
  )).join('');
  return card(`<button class="refresh" id="pBack">‹ kembali</button> ${esc(name)}`, chart + summary + rows);
}

export function render(el, S) {
  if (st.open) {
    el.innerHTML = detailHTML(st.open);
    const back = $('pBack'); if (back) back.onclick = () => { st.open = null; render(el, S); };
    el.querySelectorAll('[data-del]').forEach((n) => n.addEventListener('click', (e) => {
      e.stopPropagation(); price.removeRow(n.dataset.del);
      if (!price.history(st.open).length) st.open = null;
      render(el, S);
    }));
    return;
  }
  el.innerHTML = card('Harga Barang — dari struk yang discan',
    `<input id="pSearch" placeholder="Cari barang… mis. Havuç" value="${esc(st.q)}" autocomplete="off">
     <div class="note">Tiap item di struk yang kamu scan tersimpan di sini. Ketuk barang untuk lihat tren harganya dari waktu ke waktu.</div>
     <div id="priceList">${listHTML()}</div>`);
  const search = $('pSearch');
  if (search) search.addEventListener('input', () => { st.q = search.value; const lst = $('priceList'); if (lst) { lst.innerHTML = listHTML(); bindRows(el, S); } });
  bindRows(el, S);
}

function bindRows(el, S) {
  el.querySelectorAll('[data-item]').forEach((n) => n.addEventListener('click', () => { st.open = n.dataset.item; render(el, S); }));
}
