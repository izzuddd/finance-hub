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

// items: [{ name, canonical, qty, unit, price }]. meta: { date, currency, store, link }
// Returns the number of rows written. Grouping key `norm` is built from the canonical (baku) name
// when present, so the same product groups across stores even if the receipt label differs.
export function logItems(items, meta) {
  let n = 0;
  (items || []).forEach((it) => {
    const name = String(it.name || '').trim();
    const canon = String(it.canonical || '').trim();
    const price = Math.abs(Number(it.price) || 0);
    if (!name || !price) return;
    const norm = normName(canon || name);
    if (!norm) return;
    const qty = Math.abs(Number(it.qty) || 0) || 1;
    db.put('price_log', {
      id: uid('pr-'), date: meta.date, name, canon, norm, qty, unit: it.unit || '',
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

// All records for one product×store (by composite key), oldest → newest.
export function history(key) {
  return db.all('price_log').filter((r) => keyOf(r) === key)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

export const removeRow = (id) => db.del('price_log', id);
