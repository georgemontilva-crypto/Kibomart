const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const compression = require('compression');
const multer = require('multer');
const { marked } = require('marked');
const { db, settings, UPLOADS, PROOFS, DATA_DIR } = require('./src/db');
const store = require('./src/store');
const notify = require('./src/notify');

const app = express();
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.disable('x-powered-by');
app.use(compression());
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN' });
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '7d' }));
app.use('/media', express.static(UPLOADS, { maxAge: '30d', immutable: true }));

// Miniaturas livianas (se generan una vez y quedan guardadas en disco)
const sharp = require('sharp');
const THUMBS = path.join(DATA_DIR, 'thumbs');
fs.mkdirSync(THUMBS, { recursive: true });
app.get('/thumb/:size/:file', async (req, res, next) => {
  const size = Number(req.params.size), file = req.params.file;
  if (![160, 480].includes(size) || !/^[\w.-]+\.(webp|png|jpe?g)$/i.test(file)) return next();
  const out = path.join(THUMBS, `${size}-${file}.webp`);
  try {
    if (!fs.existsSync(out)) {
      const src = path.join(UPLOADS, file);
      if (!fs.existsSync(src)) return next();
      await sharp(src).resize(size, size, { fit: 'cover' }).webp({ quality: 74 }).toFile(out + '.tmp');
      fs.renameSync(out + '.tmp', out);
    }
    res.set('Cache-Control', 'public, max-age=2592000, immutable').type('image/webp').sendFile(out);
  } catch (e) { next(); }
});
app.use(express.urlencoded({ extended: true, limit: '2mb', parameterLimit: 20000 }));
app.use(express.json({ limit: '200kb' }));

const ESTADOS = ['Amazonas', 'Anzoátegui', 'Apure', 'Aragua', 'Barinas', 'Bolívar', 'Carabobo', 'Cojedes', 'Delta Amacuro',
  'Distrito Capital', 'Falcón', 'Guárico', 'La Guaira', 'Lara', 'Mérida', 'Miranda', 'Monagas', 'Nueva Esparta', 'Portuguesa',
  'Sucre', 'Táchira', 'Trujillo', 'Yaracuy', 'Zulia'];
const STATUS = {
  pendiente: 'Pago por verificar', pagado: 'Pago confirmado', enviado: 'Enviado', entregado: 'Entregado', cancelado: 'Cancelado',
};

const fmt = {
  usd: (c) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  bs: (c, r) => ((c / 100) * (r ?? store.rate())).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Bs',
  img: (f) => (f ? '/media/' + f : '/img/sin-foto.svg'),
  thumb: (f, size = 480) => (f ? `/thumb/${size}/${f}` : '/img/sin-foto.svg'),
  date: (s) => new Date(String(s).replace(' ', 'T') + (String(s).includes('Z') ? '' : 'Z'))
    .toLocaleDateString('es-VE', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Caracas' }),
  lines: (s) => String(s || '').split('\n').map(x => x.trim()).filter(Boolean),
};

app.use((req, res, next) => {
  res.locals.S = settings.all();
  res.locals.rate = store.rate();
  res.locals.fmt = fmt;
  res.locals.path = req.path;
  res.locals.STATUS = STATUS;
  res.locals.title = '';
  res.locals.desc = '';
  res.locals.ogImage = '/img/og.jpg';
  next();
});

// ---------------- Tienda ----------------
app.get('/', async (req, res, next) => {
  try {
    const all = store.listProducts({ onlyAvailable: true, order: 'nuevo' });
    res.render('shop/home', {
      banners: db.prepare('SELECT * FROM banners WHERE active=1 ORDER BY position, id').all(),
      cats: store.categoriesWithCounts().filter(c => c.n).sort((a, b) => b.n - a.n).map(c => ({
        ...c, preview: store.listProducts({ cat: c.slug }).filter(p => p.image).slice(0, 4).map(p => p.image),
      })),
      nuevos: all.slice(0, 10),
      ultimas: all.filter(p => p.last_units).slice(0, 8),
      destacados: store.listProducts({ onlyAvailable: true }).filter(p => p.featured).slice(0, 8),
      posts: db.prepare('SELECT * FROM posts WHERE published=1 ORDER BY created_at DESC, id DESC LIMIT 3').all(),
      rev: await store.reviewsForHome(),
    });
  } catch (e) { next(e); }
});

app.get('/catalogo', (req, res) => {
  const { cat = '', q = '', orden = '', disp = '' } = req.query;
  const cats = store.categoriesWithCounts().filter(c => c.n);
  res.render('shop/catalog', {
    title: (cats.find(c => c.slug === cat)?.name || 'Catálogo'),
    products: store.listProducts({ cat: String(cat), q: String(q).slice(0, 60), order: String(orden), onlyAvailable: disp === '1' }),
    cats, cat, q, orden, disp,
  });
});

app.get('/producto/:slug', (req, res, next) => {
  const p = store.getProduct('p.slug = ? AND p.visible = 1', req.params.slug);
  if (!p) return next();
  const related = store.listProducts({ cat: p.cat_slug, onlyAvailable: true }).filter(x => x.id !== p.id).slice(0, 4);
  res.render('shop/product', {
    p, related, title: p.name, desc: p.description.slice(0, 150),
    ogImage: p.images[0] ? '/media/' + p.images[0].file : '/img/og.jpg',
  });
});

app.get('/carrito', (req, res) => res.render('shop/cart', { title: 'Tu carrito' }));
app.get('/checkout', (req, res) => res.render('shop/checkout', {
  title: 'Finalizar pedido', ESTADOS,
  methods: db.prepare('SELECT * FROM payment_methods WHERE active=1 ORDER BY position, id').all(),
}));

app.post('/api/carrito', (req, res) => {
  const lines = store.cartLines(req.body.items);
  const coupon = store.findCoupon(req.body.coupon);
  const method = req.body.payment_id ? db.prepare('SELECT * FROM payment_methods WHERE id=? AND active=1').get(req.body.payment_id) : null;
  res.json({
    lines, rate: store.rate(), ...store.totals(lines, coupon, method),
    coupon: coupon ? { code: coupon.code } : null, couponInvalid: !!req.body.coupon && !coupon,
  });
});

const PROOF_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'application/pdf': '.pdf' };
const proofUpload = multer({
  storage: multer.diskStorage({
    destination: PROOFS,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + PROOF_TYPES[file.mimetype]),
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, !!PROOF_TYPES[file.mimetype]),
}).single('proof');

const reqBase = (req) => `${req.protocol}://${req.get('host')}`;
const hits = new Map();
function limited(ip, max, windowMs) {
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < windowMs);
  arr.push(now); hits.set(ip, arr);
  return arr.length > max;
}

app.post('/api/pedido', (req, res) => {
  if (limited('o:' + req.ip, 12, 3600e3)) return res.status(429).json({ error: 'Demasiados pedidos seguidos. Intenta de nuevo en un rato o escríbenos por WhatsApp.' });
  proofUpload(req, res, (err) => {
    const drop = () => req.file && fs.unlink(req.file.path, () => {});
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'El comprobante pesa más de 8 MB. Sube una imagen más liviana.' : 'No pudimos leer el comprobante. Sube una imagen o un PDF.' });
    const b = req.body, clean = (k, n = 120) => String(b[k] || '').trim().slice(0, n);
    const data = {
      first_name: clean('first_name'), last_name: clean('last_name'), email: clean('email'), phone: clean('phone', 30),
      cedula: clean('cedula', 20), ship_first: clean('ship_first') || clean('first_name'), ship_last: clean('ship_last') || clean('last_name'),
      state: clean('state', 40), ship_method: clean('ship_method'), agency: clean('agency', 40), agency_address: clean('agency_address', 300),
      notes: clean('notes', 500), payment_ref: clean('payment_ref', 80), payer_name: clean('payer_name', 80), payment_id: parseInt(b.payment_id, 10) || 0, coupon: clean('coupon', 40),
    };
    const missing = [['first_name', 'tu nombre'], ['last_name', 'tu apellido'], ['email', 'tu email'], ['phone', 'tu teléfono'],
      ['ship_method', 'el método de envío']].find(([k]) => !data[k]);
    if (missing) { drop(); return res.status(400).json({ error: `Falta ${missing[1]}.` }); }
    if (!/^\S+@\S+\.\S+$/.test(data.email)) { drop(); return res.status(400).json({ error: 'Revisa tu email: no parece válido.' }); }
    const national = /env[ií]o/i.test(data.ship_method);
    if (national && (!data.cedula || !data.state || !data.agency || !data.agency_address)) {
      drop(); return res.status(400).json({ error: 'Para el envío necesitamos tu cédula, estado, agencia y la dirección de la agencia.' });
    }
    let items = [];
    try { items = JSON.parse(b.items || '[]'); } catch { /* carrito inválido */ }
    try {
      const o = store.createOrder(data, items, req.file ? req.file.filename : '');
      res.json({ ok: true, url: '/pedido/' + o.token });
      // Avisos después de responder: si WhatsApp o el correo fallan, el pedido ya quedó registrado.
      try {
        if (b.newsletter) notify.subscribe(data.email, data.first_name, 'checkout');
        notify.orderCreated(db.prepare('SELECT * FROM orders WHERE id=?').get(o.id), reqBase(req));
      } catch (e2) { console.error('Avisos del pedido:', e2); }
    } catch (e) {
      drop();
      if (e instanceof store.OrderError) return res.status(409).json({ error: e.message });
      console.error(e);
      res.status(500).json({ error: 'No pudimos registrar tu pedido. Intenta de nuevo o escríbenos por WhatsApp.' });
    }
  });
});

app.get('/pedido/:token', (req, res, next) => {
  const o = db.prepare('SELECT * FROM orders WHERE token=?').get(req.params.token);
  if (!o) return next();
  res.set('X-Robots-Tag', 'noindex');
  res.render('shop/order', {
    o, items: db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id), title: 'Pedido #' + o.id,
    method: db.prepare('SELECT * FROM payment_methods WHERE name=?').get(o.payment_name),
  });
});

app.get('/blog', (req, res) => {
  const kind = ['evento', 'guia', 'novedad'].includes(req.query.tipo) ? req.query.tipo : '';
  res.render('shop/blog', {
    title: 'Blog', kind,
    posts: db.prepare(`SELECT * FROM posts WHERE published=1 ${kind ? 'AND kind=?' : ''} ORDER BY created_at DESC, id DESC`).all(...(kind ? [kind] : [])),
  });
});
app.get('/blog/:slug', (req, res, next) => {
  const post = db.prepare('SELECT * FROM posts WHERE slug=? AND published=1').get(req.params.slug);
  if (!post) return next();
  let gallery = [];
  try { gallery = JSON.parse(post.gallery || '[]'); } catch { /* sin galería */ }
  res.render('shop/post', {
    post, gallery, html: marked.parse(post.body || ''), title: post.title, desc: post.excerpt,
    ogImage: post.cover ? '/media/' + post.cover : '/img/og.jpg',
  });
});

// Suscripción a novedades y baja
app.post('/api/suscribir', (req, res) => {
  if (limited('s:' + req.ip, 6, 3600e3)) return res.status(429).json({ error: 'Demasiados intentos. Prueba de nuevo más tarde.' });
  if (!notify.subscribe(req.body.email, '', 'web')) return res.status(400).json({ error: 'Revisa tu email: no parece válido.' });
  res.json({ ok: true });
});
app.get('/baja/:token', (req, res) => {
  const sub = db.prepare('SELECT * FROM subscribers WHERE token=?').get(req.params.token);
  res.set('X-Robots-Tag', 'noindex');
  res.render('shop/unsub', { title: 'Darme de baja', sub, done: false });
});
app.post('/baja/:token', (req, res) => { // también atiende la baja de un clic de Gmail y Outlook
  const sub = db.prepare('SELECT * FROM subscribers WHERE token=?').get(req.params.token);
  if (sub) db.prepare('UPDATE subscribers SET active=0 WHERE id=?').run(sub.id);
  res.set('X-Robots-Tag', 'noindex');
  res.render('shop/unsub', { title: 'Darme de baja', sub, done: true });
});

app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nDisallow: /admin\nDisallow: /pedido/\nDisallow: /checkout\nDisallow: /baja/\n'));

// ---------------- Admin ----------------
app.use('/admin', require('./src/admin')({ fmt, STATUS, notify, reqBase }));

app.use((req, res) => res.status(404).render('shop/404', { title: 'Página no encontrada' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).render('shop/404', { title: 'Algo falló', error: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Kibomart en http://localhost:${PORT}`);
  store.refreshRate();
  setInterval(store.refreshRate, 4 * 3600e3).unref();
});
