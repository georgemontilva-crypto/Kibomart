// Consultas y lógica de la tienda: catálogo, disponibilidad, tasa, pedidos y reseñas.
const crypto = require('crypto');
const { db, settings } = require('./db');

const AVAIL = `(CASE WHEN v.stock IS NULL THEN 1 - v.sold_out ELSE v.stock > 0 END)`;
const LIST_SQL = `
SELECT p.id, p.name, p.slug, p.featured, p.visible, p.created_at, c.name AS cat_name, c.slug AS cat_slug,
  (SELECT file FROM product_images i WHERE i.product_id = p.id ORDER BY position, id LIMIT 1) AS image,
  (SELECT file FROM product_images i WHERE i.product_id = p.id ORDER BY position, id LIMIT 1 OFFSET 1) AS image2,
  MIN(v.price) AS price_min, MAX(v.price) AS price_max, COUNT(v.id) AS n_variants,
  COALESCE(SUM(${AVAIL}), 0) AS n_avail,
  COALESCE(SUM(CASE WHEN v.stock IS NOT NULL THEN v.stock ELSE 0 END), 0) AS units,
  COALESCE(SUM(CASE WHEN v.stock IS NULL AND v.sold_out = 0 THEN 1 ELSE 0 END), 0) AS untracked
FROM products p
LEFT JOIN categories c ON c.id = p.category_id
LEFT JOIN variants v ON v.product_id = p.id`;

function decorate(p) {
  const low = Number(settings.get('low_stock', '1')) || 1;
  p.available = p.n_avail > 0;
  p.last_units = p.available && !p.untracked && p.units <= low ? p.units : 0;
  return p;
}

function listProducts({ cat, q, order, onlyAvailable, limit, admin } = {}) {
  const where = [], args = [];
  if (!admin) where.push('p.visible = 1');
  if (cat) { where.push('c.slug = ?'); args.push(cat); }
  if (q) { where.push('(p.name LIKE ? OR p.description LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const orders = {
    nuevo: 'p.created_at DESC, p.id DESC', barato: 'price_min ASC', caro: 'price_min DESC', nombre: 'p.name COLLATE NOCASE',
  };
  let sql = LIST_SQL + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' GROUP BY p.id';
  if (onlyAvailable) sql += ' HAVING n_avail > 0';
  // Por defecto: disponibles primero, y dentro de eso lo más nuevo.
  sql += ' ORDER BY ' + (orders[order] ? orders[order] : '(n_avail > 0) DESC, p.created_at DESC, p.id DESC');
  if (limit) sql += ' LIMIT ' + Number(limit);
  return db.prepare(sql).all(...args).map(decorate);
}

function variantView(v) {
  const low = Number(settings.get('low_stock', '1')) || 1;
  v.available = v.stock === null ? !v.sold_out : v.stock > 0;
  v.last = v.stock !== null && v.stock > 0 && v.stock <= low;
  return v;
}

function getProduct(where, arg) {
  const p = db.prepare(`SELECT p.*, c.name AS cat_name, c.slug AS cat_slug FROM products p
    LEFT JOIN categories c ON c.id = p.category_id WHERE ${where}`).get(arg);
  if (!p) return null;
  p.images = db.prepare('SELECT * FROM product_images WHERE product_id=? ORDER BY position, id').all(p.id);
  p.variants = db.prepare('SELECT * FROM variants WHERE product_id=? ORDER BY position, id').all(p.id).map(variantView);
  p.available = p.variants.some(v => v.available);
  return p;
}

function categoriesWithCounts() {
  return db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.visible = 1) AS n
    FROM categories c ORDER BY c.position, c.name`).all();
}

// ---------- Tasa del dólar ----------
function rate() { return Number(settings.get('rate', '0')) || 0; }
async function refreshRate() {
  if (settings.get('rate_auto') !== '1') return;
  try {
    const r = await fetch('https://ve.dolarapi.com/v1/dolares/oficial', { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    const val = Number(j.promedio || j.venta);
    if (val > 0) { settings.set('rate', val.toFixed(2)); settings.set('rate_updated', new Date().toISOString()); }
  } catch (e) { console.warn('[tasa] no se pudo actualizar:', e.message); }
}

// ---------- Carrito / pedidos ----------
function cartLines(items) {
  // items: [{id: variantId, qty}] -> líneas con datos actuales de la base
  const q = db.prepare(`SELECT v.*, p.name AS product_name, p.slug, p.visible,
    (SELECT file FROM product_images i WHERE i.product_id = p.id ORDER BY position, id LIMIT 1) AS image
    FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`);
  const merged = new Map();
  for (const it of Array.isArray(items) ? items.slice(0, 100) : []) {
    const id = parseInt(it.id, 10), qty = Math.max(1, Math.min(99, parseInt(it.qty, 10) || 1));
    if (id > 0) merged.set(id, Math.min(99, (merged.get(id) || 0) + qty));
  }
  const lines = [];
  for (const [id, qty] of merged) {
    const v = q.get(id);
    if (!v || !v.visible) continue;
    variantView(v);
    const max = v.stock === null ? 99 : v.stock;
    lines.push({
      id: v.id, product_id: v.product_id, name: v.product_name, variant: v.name, slug: v.slug, image: v.image,
      price: v.price, qty: v.available ? Math.min(qty, max) : 0, wanted: qty, max, available: v.available, last: v.last, tracked: v.stock !== null,
    });
  }
  return lines;
}

function findCoupon(code) {
  if (!code) return null;
  const c = db.prepare('SELECT * FROM coupons WHERE code = ? COLLATE NOCASE AND active = 1').get(String(code).trim());
  if (!c) return null;
  if (c.expires && c.expires < new Date().toISOString().slice(0, 10)) return null;
  if (c.max_uses !== null && c.uses >= c.max_uses) return null;
  return c;
}

function totals(lines, coupon, method) {
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  let couponDiscount = 0;
  if (coupon) couponDiscount = coupon.kind === 'pct' ? Math.round(subtotal * coupon.amount / 100) : Math.min(subtotal, coupon.amount);
  const base = subtotal - couponDiscount;
  const paymentDiscount = method && method.discount_pct > 0 ? Math.round(base * method.discount_pct / 100) : 0;
  const paymentFee = method && method.fee_pct > 0 ? Math.round((base - paymentDiscount) * method.fee_pct / 100) : 0;
  return { subtotal, couponDiscount, paymentDiscount, paymentFee, base, total: base - paymentDiscount + paymentFee };
}

class OrderError extends Error {}

// Crea el pedido y descuenta el inventario en una sola transacción.
const createOrder = db.transaction((data, items, proofFile) => {
  const lines = cartLines(items);
  if (!lines.length) throw new OrderError('Tu carrito está vacío.');
  for (const l of lines) {
    if (!l.available) throw new OrderError(`"${l.name}${l.variant ? ' – ' + l.variant : ''}" se acaba de agotar. Quítalo del carrito para continuar.`);
    if (l.wanted > l.max) throw new OrderError(`Solo quedan ${l.max} de "${l.name}${l.variant ? ' – ' + l.variant : ''}". Ajusta la cantidad en tu carrito.`);
  }
  const method = db.prepare('SELECT * FROM payment_methods WHERE id=? AND active=1').get(data.payment_id);
  if (!method) throw new OrderError('Elige un método de pago.');
  const coupon = findCoupon(data.coupon);
  const t = totals(lines, coupon, method);
  if (method.min_total && t.base < method.min_total) throw new OrderError(`${method.name} solo está disponible para pedidos desde $${(method.min_total / 100).toFixed(2)}. Elige otro método de pago.`);
  if (method.ask_holder && !data.payer_name) throw new OrderError(`Indica el nombre del titular de la cuenta desde la que pagas por ${method.name}.`);
  const token = crypto.randomBytes(9).toString('base64url');
  const id = db.prepare(`INSERT INTO orders(token,first_name,last_name,email,phone,cedula,ship_first,ship_last,state,ship_method,
      agency,agency_address,notes,payment_name,payment_ref,proof,subtotal,coupon_code,coupon_discount,payment_discount,total,rate,payment_fee,payer_name)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    token, data.first_name, data.last_name, data.email, data.phone, data.cedula, data.ship_first, data.ship_last, data.state,
    data.ship_method, data.agency, data.agency_address, data.notes, method.name, data.payment_ref, proofFile || '',
    t.subtotal, coupon ? coupon.code : '', t.couponDiscount, t.paymentDiscount, t.total, rate(), t.paymentFee, data.payer_name || '').lastInsertRowid;
  const insItem = db.prepare('INSERT INTO order_items(order_id,product_id,variant_id,name,variant_name,price,qty) VALUES(?,?,?,?,?,?,?)');
  const dec = db.prepare('UPDATE variants SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL AND stock >= ?');
  for (const l of lines) {
    insItem.run(id, l.product_id, l.id, l.name, l.variant, l.price, l.qty);
    if (l.tracked) {
      const r = dec.run(l.qty, l.id, l.qty);
      if (!r.changes) throw new OrderError(`"${l.name}" se acaba de agotar.`);
    }
  }
  if (coupon) db.prepare('UPDATE coupons SET uses = uses + 1 WHERE id=?').run(coupon.id);
  return { id, token };
});

// Devuelve al inventario las unidades de un pedido cancelado (una sola vez).
const restock = db.transaction((orderId) => {
  const o = db.prepare('SELECT restocked FROM orders WHERE id=?').get(orderId);
  if (!o || o.restocked) return;
  const inc = db.prepare('UPDATE variants SET stock = stock + ? WHERE id = ? AND stock IS NOT NULL');
  for (const it of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(orderId)) inc.run(it.qty, it.variant_id);
  db.prepare('UPDATE orders SET restocked = 1 WHERE id=?').run(orderId);
});
// Si un pedido cancelado se reactiva, vuelve a descontar.
const unrestock = db.transaction((orderId) => {
  const o = db.prepare('SELECT restocked FROM orders WHERE id=?').get(orderId);
  if (!o || !o.restocked) return;
  const dec = db.prepare('UPDATE variants SET stock = MAX(0, stock - ?) WHERE id = ? AND stock IS NOT NULL');
  for (const it of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(orderId)) dec.run(it.qty, it.variant_id);
  db.prepare('UPDATE orders SET restocked = 0 WHERE id=?').run(orderId);
});

// ---------- Reseñas de Google ----------
// El enlace corto de Google (g.page/r/XXXX) lleva dentro el identificador (CID) de la ficha.
function cidFromLink(url) {
  const m = /\/r\/([\w-]+)/.exec(String(url || ''));
  if (!m) return '';
  try { const b = Buffer.from(m[1], 'base64url'); return b.length >= 9 && b[0] === 0x09 ? b.readBigUInt64LE(1).toString() : ''; } catch { return ''; }
}
async function googleReviews() {
  const key = process.env.GOOGLE_PLACES_API_KEY || settings.get('google_api_key');
  const placeId = settings.get('google_place_id'), cid = cidFromLink(settings.get('google_write_review_url') || settings.get('google_reviews_url'));
  const ref = placeId || (cid ? 'cid:' + cid : '');
  let cache = null;
  try { cache = JSON.parse(settings.get('google_cache') || 'null'); } catch { /* cache vacío */ }
  if (!key || !ref) return null;
  if (cache && cache.ref === ref && Date.now() - cache.at < 12 * 3600e3) return cache;
  try {
    let fresh;
    if (placeId) {
      const r = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=es`, {
        headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'rating,userRatingCount,googleMapsUri,reviews' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      fresh = { rating: j.rating, count: j.userRatingCount, url: j.googleMapsUri, reviews: (j.reviews || []).map(x => ({
        author: x.authorAttribution?.displayName || 'Cliente', rating: x.rating, body: x.text?.text || x.originalText?.text || '', date_label: x.relativePublishTimeDescription || '' })) };
    } else {
      const r = await fetch(`https://maps.googleapis.com/maps/api/place/details/json?cid=${cid}&language=es&fields=rating,user_ratings_total,url,reviews&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (j.status !== 'OK') throw new Error(j.status + ' ' + (j.error_message || ''));
      fresh = { rating: j.result.rating, count: j.result.user_ratings_total, url: j.result.url, reviews: (j.result.reviews || []).map(x => ({
        author: x.author_name || 'Cliente', rating: x.rating, body: x.text || '', date_label: x.relative_time_description || '' })) };
    }
    cache = { at: Date.now(), ref, ...fresh, reviews: fresh.reviews.filter(x => x.body && x.rating >= 4) };
    settings.set('google_cache', JSON.stringify(cache));
  } catch (e) { console.warn('[reseñas] Google no respondió:', e.message); settings.set('google_error', String(e.message).slice(0, 160)); }
  return cache;
}

async function reviewsForHome() {
  const manual = db.prepare('SELECT * FROM reviews WHERE visible=1 ORDER BY position, id DESC').all();
  const g = await googleReviews();
  return {
    reviews: [...manual, ...(g ? g.reviews : [])],
    rating: g?.rating || null, count: g?.count || null,
    url: settings.get('google_reviews_url') || g?.url || '',
    writeUrl: settings.get('google_write_review_url'),
  };
}

module.exports = {
  listProducts, getProduct, categoriesWithCounts, rate, refreshRate, cartLines, findCoupon, totals,
  createOrder, restock, unrestock, OrderError, reviewsForHome, variantView,
};
