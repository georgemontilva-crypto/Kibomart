// Base de datos SQLite + datos iniciales.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOADS = path.join(DATA_DIR, 'uploads');
const PROOFS = path.join(DATA_DIR, 'comprobantes');
for (const d of [DATA_DIR, UPLOADS, PROOFS]) fs.mkdirSync(d, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'kibomart.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, position INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  description TEXT DEFAULT '', option_label TEXT DEFAULT 'Opción', option_hint TEXT DEFAULT '',
  visible INTEGER DEFAULT 1, featured INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS product_images (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  file TEXT NOT NULL, position INTEGER DEFAULT 0);
-- stock NULL = sin conteo (se marca agotado a mano con sold_out). Con número, se descuenta solo.
CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT DEFAULT '', price INTEGER NOT NULL, stock INTEGER, sold_out INTEGER DEFAULT 0,
  position INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS banners (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, subtitle TEXT DEFAULT '', image TEXT DEFAULT '',
  link TEXT DEFAULT '', cta TEXT DEFAULT '', theme TEXT DEFAULT 'cyan',
  active INTEGER DEFAULT 1, position INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, kind TEXT DEFAULT 'evento',
  excerpt TEXT DEFAULT '', cover TEXT DEFAULT '', body TEXT DEFAULT '', gallery TEXT DEFAULT '[]',
  published INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY, author TEXT NOT NULL, rating INTEGER DEFAULT 5, body TEXT DEFAULT '',
  date_label TEXT DEFAULT '', visible INTEGER DEFAULT 1, position INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS coupons (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, kind TEXT DEFAULT 'pct', amount INTEGER NOT NULL,
  active INTEGER DEFAULT 1, max_uses INTEGER, uses INTEGER DEFAULT 0, expires TEXT);
CREATE TABLE IF NOT EXISTS payment_methods (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT DEFAULT '', instructions TEXT DEFAULT '',
  discount_pct REAL DEFAULT 0, in_bs INTEGER DEFAULT 0, active INTEGER DEFAULT 1, position INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY, token TEXT UNIQUE NOT NULL, status TEXT DEFAULT 'pendiente',
  first_name TEXT, last_name TEXT, email TEXT, phone TEXT, cedula TEXT,
  ship_first TEXT, ship_last TEXT, state TEXT, ship_method TEXT, agency TEXT, agency_address TEXT, notes TEXT,
  payment_name TEXT, payment_ref TEXT, proof TEXT,
  subtotal INTEGER, coupon_code TEXT, coupon_discount INTEGER DEFAULT 0, payment_discount INTEGER DEFAULT 0,
  total INTEGER, rate REAL, restocked INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER, variant_id INTEGER, name TEXT, variant_name TEXT, price INTEGER, qty INTEGER);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, detail TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, name TEXT DEFAULT '', source TEXT DEFAULT 'web',
  active INTEGER DEFAULT 1, token TEXT UNIQUE NOT NULL, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY, subject TEXT NOT NULL, title TEXT DEFAULT '', body TEXT DEFAULT '', image TEXT DEFAULT '',
  cta_text TEXT DEFAULT '', cta_url TEXT DEFAULT '', status TEXT DEFAULT 'borrador', base TEXT DEFAULT '',
  total INTEGER DEFAULT 0, sent INTEGER DEFAULT 0, failed INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')), sent_at TEXT);
CREATE TABLE IF NOT EXISTS campaign_sends (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE, subscriber_id INTEGER NOT NULL,
  ok INTEGER DEFAULT 1, PRIMARY KEY (campaign_id, subscriber_id));
CREATE INDEX IF NOT EXISTS idx_variants_product ON variants(product_id);
CREATE INDEX IF NOT EXISTS idx_images_product ON product_images(product_id);
`);

// Columnas agregadas después del primer arranque
const addColumn = (table, col, def) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };
addColumn('payment_methods', 'fee_pct', 'REAL DEFAULT 0');       // recargo (comisión) que se suma al total
addColumn('payment_methods', 'min_total', 'INTEGER DEFAULT 0');  // monto mínimo del pedido, en centavos
addColumn('payment_methods', 'ask_holder', 'INTEGER DEFAULT 0'); // pedir el titular de la cuenta que paga
addColumn('orders', 'payment_fee', 'INTEGER DEFAULT 0');
addColumn('orders', 'payer_name', "TEXT DEFAULT ''");

const getS = db.prepare('SELECT value FROM settings WHERE key=?');
const setS = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
const settings = {
  get(k, def = '') { const r = getS.get(k); return r ? r.value : def; },
  set(k, v) { setS.run(k, String(v ?? '')); },
  all() { return Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value])); },
};

function slugify(s) {
  return String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}
function uniqueSlug(table, base, ignoreId) {
  let slug = slugify(base), n = 1;
  const q = db.prepare(`SELECT id FROM ${table} WHERE slug=?`);
  for (;;) {
    const r = q.get(slug);
    if (!r || r.id === ignoreId) return slug;
    slug = `${slugify(base)}-${++n}`;
  }
}

function seed() {
  if (settings.get('seeded')) return;
  const defaults = {
    store_name: 'Kibomart',
    tagline: 'Merch, peluches, figuras y snacks de tus fandoms favoritos',
    whatsapp: '584120674475', instagram: '', tiktok: '', email: '',
    city: 'Maracaibo, Zulia',
    rate: '0', rate_auto: '1', rate_updated: '',
    low_stock: '1',
    announcement: 'Envíos a toda Venezuela por MRW y Zoom ✦ Entregas personales en Maracaibo',
    agencies: 'Zoom\nMRW',
    ship_methods: 'Envío nacional (cobro a destino)\nEntrega personal en Maracaibo',
    google_place_id: '', google_api_key: '', google_reviews_url: '', google_cache: '',
    session_secret: crypto.randomBytes(32).toString('hex'),
  };
  for (const [k, v] of Object.entries(defaults)) if (getS.get(k) === undefined) settings.set(k, v);

  const file = path.join(ROOT, 'seed', 'products.json');
  if (fs.existsSync(file)) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const insCat = db.prepare('INSERT INTO categories(name,slug,position) VALUES(?,?,?)');
    const insP = db.prepare('INSERT INTO products(name,slug,category_id,description,option_hint,created_at) VALUES(?,?,?,?,?,?)');
    const insI = db.prepare('INSERT INTO product_images(product_id,file,position) VALUES(?,?,?)');
    const insV = db.prepare('INSERT INTO variants(product_id,name,price,stock,sold_out,position) VALUES(?,?,?,NULL,?,?)');
    db.transaction(() => {
      const catId = {};
      data.categories.forEach((c, i) => { catId[c.name] = insCat.run(c.name, c.slug, i).lastInsertRowid; });
      for (const p of data.products) {
        const id = insP.run(p.name, uniqueSlug('products', p.slug), catId[p.category], p.description, p.option_hint, p.created).lastInsertRowid;
        p.images.forEach((f, i) => {
          const src = path.join(ROOT, 'seed', 'images', f);
          if (fs.existsSync(src)) { fs.copyFileSync(src, path.join(UPLOADS, f)); insI.run(id, f, i); }
        });
        p.variants.forEach((v, i) => insV.run(id, p.variants.length > 1 ? v.name : '', v.price, v.sold_out, i));
      }
    })();
  }

  const insPay = db.prepare('INSERT INTO payment_methods(name,note,instructions,discount_pct,in_bs,position) VALUES(?,?,?,?,?,?)');
  insPay.run('Pago Móvil', 'A tasa BCV', '', 0, 1, 0);
  insPay.run('Zinli', '', '', 10, 0, 1);
  insPay.run('Binance (USDT)', '', '', 10, 0, 2);
  insPay.run('PayPal', 'Paga sin comisión', '', 0, 0, 3);

  const insB = db.prepare('INSERT INTO banners(title,subtitle,link,cta,theme,position) VALUES(?,?,?,?,?,?)');
  insB.run('Recién llegados', 'Lo último que aterrizó en la tienda: peluches, figuras, llaveros y más.', '/catalogo?orden=nuevo', 'Ver novedades', 'cyan', 0);
  insB.run('Cajas misteriosas y blind boxes', '¿Cuál te va a tocar? Ábrela y descúbrelo.', '/catalogo?cat=cajas-misteriosas-y-sobres', 'Ver cajas', 'pink', 1);
  insB.run('¿Primera vez comprando?', 'Te contamos paso a paso cómo hacer tu pedido, pagar y recibirlo.', '/blog/como-comprar-en-kibomart', 'Leer la guía', 'blue', 2);

  db.prepare('INSERT INTO posts(slug,title,kind,excerpt,body,published) VALUES(?,?,?,?,?,1)').run(
    'como-comprar-en-kibomart', 'Cómo comprar en Kibomart', 'guia',
    'Elige tus productos, paga con el método que prefieras y recibe tu pedido por MRW, Zoom o en persona.',
    `## 1. Arma tu carrito\n\nEntra al [catálogo](/catalogo), elige lo que te gusta y, si el producto tiene varias opciones (modelo, personaje, talla), selecciona la tuya antes de agregarlo.\n\n## 2. Completa tus datos\n\nEn el checkout nos dices a quién va el pedido y cómo lo quieres recibir: envío nacional por agencia o entrega personal.\n\n## 3. Paga y sube tu comprobante\n\nLos precios están en dólares y también los ves en bolívares a la tasa del día. Elige tu método de pago, realiza el pago y adjunta el comprobante en el mismo pedido.\n\n## 4. Recibe tu pedido\n\nCuando verifiquemos tu pago te avisamos por WhatsApp y despachamos tu compra.`
  );
  settings.set('seeded', '1');
}
seed();

// Ajustes que se agregaron después del primer arranque: se crean si faltan, sin pisar lo que ya esté guardado.
for (const [k, v] of Object.entries({
  google_write_review_url: 'https://g.page/r/CVqtYj4-oHYbEBM/review',
  google_reviews_url: 'https://g.page/r/CVqtYj4-oHYbEBM',
})) if (!settings.get(k)) settings.set(k, v);
// Zelle: solo para pedidos desde $10 y pidiendo el titular de quien transfiere. Los datos de la cuenta se cargan en el panel.
if (!settings.get('zelle_added')) {
  if (!db.prepare("SELECT 1 FROM payment_methods WHERE name LIKE 'Zelle%'").get()) {
    db.prepare("INSERT INTO payment_methods(name,note,min_total,ask_holder,position) VALUES('Zelle','Solo pagos desde $10',1000,1,(SELECT COALESCE(MAX(position),0)+1 FROM payment_methods))").run();
  }
  db.prepare("UPDATE payment_methods SET note='Se suma la comisión' WHERE name='PayPal' AND note='Paga sin comisión'").run();
  settings.set('zelle_added', '1');
}
// Comisión de PayPal: 5,4 % sobre el total (solo se aplica una vez; después manda lo que se ponga en el panel).
if (!settings.get('paypal_fee_set')) {
  db.prepare("UPDATE payment_methods SET fee_pct=5.4, note='Se suma 5,4 % de comisión' WHERE name='PayPal' AND fee_pct=0").run();
  settings.set('paypal_fee_set', '1');
}

module.exports = { db, settings, slugify, uniqueSlug, DATA_DIR, UPLOADS, PROOFS, ROOT };
