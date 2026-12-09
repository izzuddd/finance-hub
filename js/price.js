// Per-item price history. Each scanned receipt line becomes a price_log row so a product's
// price can be revisited over time (e.g. "Havuç" last year vs a few months later).
import * as db from './db.js';
import { uid } from './util.js';

// Normalise an item name into a grouping key: lowercase, strip diacritics (ç→c, ş→s, ğ→g),
// Turkish dotless ı→i, drop weights/units/numbers, collapse spaces.
export function normName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b\d+([.,]\d+)?\s*(kg|gr|g|lt|l|ml|cl|adet|pcs|pc|x|li|lu|gram)\b/g, ' ')
    .replace(/\b\d+([.,]\d+)?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Unit → base unit so prices compare across stores: gram→kg, ml/cl→lt, pcs/tane→adet.
const UNITS = { g: ['kg', 1e-3], gr: ['kg', 1e-3], gram: ['kg', 1e-3], kg: ['kg', 1], ml: ['lt', 1e-3], cl: ['lt', 1e-2],
  l: ['lt', 1], lt: ['lt', 1], liter: ['lt', 1], adet: ['adet', 1], pcs: ['adet', 1], pc: ['adet', 1], tane: ['adet', 1], buah: ['adet', 1] };
export function normUnit(qty, unit) {
  const u = String(unit || '').trim().toLowerCase().replace(/\.$/, ''), m = UNITS[u];
  return m ? { qty: Math.round(qty * m[1] * 1000) / 1000, unit: m[0] } : { qty, unit: u };
}

// Why a record looks wrong ('' = fine): weighed item without weight, or unit price far from the
// median of the same item in the same unit (other records). Used in the scan review & Harga Barang.
export function suspect(r, rows = db.all('price_log')) {
  if (!r.unit && /\bKG\b/i.test(r.name || '')) return 'barang timbang tanpa berat';
  const up = Number(r.unitPrice) || 0;
  const peers = rows.filter((x) => x.id !== r.id && x.norm === r.norm && (x.unit || '') === (r.unit || '') && Number(x.unitPrice) > 0)
    .map((x) => Number(x.unitPrice)).sort((a, b) => a - b);
  if (!peers.length || !up) return '';
  const med = peers[Math.floor(peers.length / 2)];
  return up > med * 2.5 || up < med * 0.4 ? `jauh dari biasanya (±${med}/${r.unit || 'unit'})` : '';
}

// items: [{ name, canonical, qty, unit, price }]. meta: { date, currency, store, link }
// Returns the number of rows written. Grouping key `norm` is built from the canonical (baku) name
// when present, so the same product groups across stores even if the receipt label differs.
export function logItems(items, meta) {
  let n = 0;
  // re-saving the same receipt replaces its rows instead of duplicating them
  if (meta.link) db.all('price_log').filter((r) => r.link === meta.link).forEach((r) => db.del('price_log', r.id));
  (items || []).forEach((it) => {
    const name = String(it.name || '').trim();
    const canon = String(it.canonical || '').trim();
    const price = Math.abs(Number(it.price) || 0);
    if (!name || !price) return;
    const norm = normName(canon || name);
    if (!norm) return;
    const { qty, unit } = normUnit(Math.abs(Number(it.qty) || 0) || 1, it.unit);
    db.put('price_log', {
      id: uid('pr-'), date: meta.date, name, canon, norm, qty, unit,
      price, unitPrice: Math.round((price / qty) * 100) / 100,
      currency: meta.currency || 'TRY', store: meta.store || '', link: meta.link || '',
    });
    n++;
  });
  return n;
}

// Grouping key = baku name × store, so the same product is tracked PER STORE
// (e.g. "Apel · Onur Market" vs "Apel · Carrefour" are separate, comparable entries).
export const keyOf = (r) => (r.norm || '') + '\u0000' + String(r.store || '').trim().toLowerCase();

// Distinct product×store, newest activity first.
export function groups() {
  const rows = db.all('price_log');
  const by = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    const g = by.get(k) || { key: k, norm: r.norm, rows: [] };
    g.rows.push(r);
    by.set(k, g);
  }
  const out = [];
  for (const g of by.values()) {
    g.rows.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const first = g.rows[0], last = g.rows[g.rows.length - 1];
    const fu = Number(first.unitPrice) || 0, lu = Number(last.unitPrice) || 0;
    out.push({ key: g.key, norm: g.norm, name: last.canon || last.name, store: last.store || '',
      currency: last.currency, count: g.rows.length, first, last, firstPrice: fu, lastPrice: lu,
      trendPct: fu > 0 ? Math.round(((lu - fu) / fu) * 100) : 0 });
  }
  out.sort((a, b) => String(b.last.date).localeCompare(String(a.last.date)));
  return out;
}

// One entry per item (baku name) with its stores, cheapest first among stores using the item's main unit.
export function items() {
  const by = new Map();
  for (const g of groups()) {
    const it = by.get(g.norm) || { norm: g.norm, name: g.name, stores: [], lastDate: '' };
    it.stores.push(g);
    if (String(g.last.date) > it.lastDate) it.lastDate = String(g.last.date);
    by.set(g.norm, it);
  }
  return [...by.values()].map((it) => {
    const cnt = {}; it.stores.forEach((s) => { const u = s.last.unit || ''; cnt[u] = (cnt[u] || 0) + 1; });
    it.unit = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
    const rows = db.all('price_log');
    it.stores.forEach((s) => { s.warn = suspect(s.last, rows); });
    const ok = (s) => (s.last.unit || '') === it.unit && !s.warn; // comparable & not flagged
    it.stores.sort((a, b) => (ok(b) - ok(a)) || (a.lastPrice - b.lastPrice));
    it.best = it.stores.filter(ok).length > 1 ? it.stores[0] : null; // only when ≥2 stores are comparable
    return it;
  }).sort((a, b) => b.lastDate.localeCompare(a.lastDate));
}

// All records for one product×store (by composite key), oldest → newest.
export function history(key) {
  return db.all('price_log').filter((r) => keyOf(r) === key)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

export const removeRow = (id) => db.del('price_log', id);
