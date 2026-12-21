// Panel de administración de Kibomart.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const sharp = require('sharp');
const { db, settings, uniqueSlug, UPLOADS, PROOFS } = require('./db');
const store = require('./store');

module.exports = ({ fmt, STATUS, notify, reqBase }) => {
  const r = express.Router();

  // ---------- Acceso ----------
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = settings.get('admin_password_temp') || crypto.randomBytes(9).toString('base64url');
    settings.set('admin_password_temp', password);
    console.log(`\n[admin] No hay ADMIN_PASSWORD configurada. Contraseña temporal: ${password}\n`);
  }
  const secret = process.env.SESSION_SECRET || settings.get('session_secret');
  const sign = (v) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
  const cookieOf = (req, name) => (req.headers.cookie || '').split(/;\s*/).map(c => c.split('=')).find(c => c[0] === name)?.[1];
  const isAuthed = (req) => {
    const [exp, sig] = String(cookieOf(req, 'kb_admin') || '').split('.');
    if (!exp || !sig || Number(exp) < Date.now()) return false;
    const good = sign(exp);
    return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
  };
  const attempts = new Map();

  r.use((req, res, next) => {
    res.set('X-Robots-Tag', 'noindex');
    res.set('Cache-Control', 'no-store');
    res.locals.fmt = fmt; res.locals.STATUS = STATUS; res.locals.section = req.path.split('/')[1] || 'inicio';
    res.locals.ok = req.query.ok; res.locals.err = req.query.err;
    if (req.method === 'POST') { // protección CSRF: el formulario debe venir del mismo sitio
      const origin = req.headers.origin || req.headers.referer || '';
      try { if (!origin || new URL(origin).host !== req.headers.host) return res.status(403).send('Origen no permitido'); }
      catch { return res.status(403).send('Origen no permitido'); }
    }
    next();
  });

  r.get('/entrar', (req, res) => res.render('admin/login', { error: null }));
  r.post('/entrar', (req, res) => {
    const now = Date.now(), list = (attempts.get(req.ip) || []).filter(t => now - t < 15 * 60e3);
    if (list.length >= 8) return res.status(429).render('admin/login', { error: 'Demasiados intentos. Espera 15 minutos.' });
    const given = crypto.createHash('sha256').update(String(req.body.password || '')).digest();
    const real = crypto.createHash('sha256').update(password).digest();
    if (!crypto.timingSafeEqual(given, real)) {
      list.push(now); attempts.set(req.ip, list);
      return res.status(401).render('admin/login', { error: 'Contraseña incorrecta.' });
    }
    const exp = String(Date.now() + 14 * 86400e3);
    res.setHeader('Set-Cookie', `kb_admin=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${14 * 86400}${req.secure ? '; Secure' : ''}`);
    res.redirect('/admin');
  });
  r.post('/salir', (req, res) => { res.setHeader('Set-Cookie', 'kb_admin=; Path=/; Max-Age=0'); res.redirect('/admin/entrar'); });
  r.use((req, res, next) => (isAuthed(req) ? next() : res.redirect('/admin/entrar')));
  r.use((req, res, next) => {
    res.locals.pendingOrders = db.prepare("SELECT COUNT(*) n FROM orders WHERE status='pendiente'").get().n;
    next();
  });

  // ---------- Subida de imágenes ----------
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 20 } });
  async function saveImage(file, width = 1400) {
    const name = crypto.randomBytes(10).toString('hex') + '.webp';
    await sharp(file.buffer, { limitInputPixels: 60e6 }).rotate().resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 }).toFile(path.join(UPLOADS, name));
    return name;
  }
  const removeFile = (f) => { if (f && !/[\\/]/.test(f)) fs.unlink(path.join(UPLOADS, f), () => {}); };
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
  const cents = (v) => Math.max(0, Math.round(parseFloat(String(v).replace(',', '.')) * 100) || 0);
  const stockOf = (v) => (String(v ?? '').trim() === '' ? null : Math.max(0, parseInt(v, 10) || 0));

  // ---------- Inicio ----------
  r.get('/', (req, res) => {
    const low = Number(settings.get('low_stock', '1')) || 1;
    res.render('admin/dashboard', {
      lowStock: db.prepare(`SELECT v.*, p.name AS product_name FROM variants v JOIN products p ON p.id=v.product_id
        WHERE v.stock IS NOT NULL AND v.stock > 0 AND v.stock <= ? ORDER BY v.stock, p.name`).all(low),
      soldOut: db.prepare(`SELECT v.*, p.name AS product_name FROM variants v JOIN products p ON p.id=v.product_id
        WHERE v.stock = 0 ORDER BY p.name LIMIT 30`).all(),
      orders: db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 8').all(),
      N: notify.status(),
      failed: db.prepare("SELECT * FROM events WHERE kind LIKE '%fallido' AND created_at > datetime('now','-2 day') ORDER BY id DESC LIMIT 6").all(),
      stats: {
        products: db.prepare('SELECT COUNT(*) n FROM products').get().n,
        tracked: db.prepare('SELECT COUNT(*) n FROM variants WHERE stock IS NOT NULL').get().n,
        variants: db.prepare('SELECT COUNT(*) n FROM variants').get().n,
        month: db.prepare("SELECT COALESCE(SUM(total),0) t, COUNT(*) n FROM orders WHERE status!='cancelado' AND created_at >= date('now','start of month')").get(),
      },
    });
  });

  // ---------- Productos ----------
  r.get('/productos', (req, res) => {
    const { q = '', cat = '' } = req.query;
    res.render('admin/products', { products: store.listProducts({ admin: true, q, cat, order: 'nombre' }), cats: store.categoriesWithCounts(), q, cat });
  });
  r.get('/productos/:id', (req, res, next) => {
    const cats = store.categoriesWithCounts();
    if (req.params.id === 'nuevo') {
      return res.render('admin/product_form', { p: { id: 'nuevo', name: '', description: '', option_label: 'Opción', option_hint: '', visible: 1, featured: 0, images: [], variants: [{ id: '', name: '', price: 0, stock: 1, sold_out: 0 }] }, cats });
    }
    const p = store.getProduct('p.id = ?', req.params.id);
    if (!p) return next();
    res.render('admin/product_form', { p, cats });
  });
  r.post('/productos/:id', upload.array('photos', 20), wrap(async (req, res) => {
    const b = req.body, isNew = req.params.id === 'nuevo';
    const name = String(b.name || '').trim();
    if (!name) return res.redirect(`/admin/productos/${req.params.id}?err=` + encodeURIComponent('El producto necesita un nombre.'));
    const files = [];
    for (const f of req.files || []) if (/^image\//.test(f.mimetype)) files.push(await saveImage(f));
    let id = Number(req.params.id);
    const removed = [];
    db.transaction(() => {
      const fields = [name, b.category_id || null, String(b.description || '').trim(), String(b.option_label || 'Opción').trim() || 'Opción',
        String(b.option_hint || '').trim(), b.visible ? 1 : 0, b.featured ? 1 : 0];
      if (isNew) {
        id = db.prepare('INSERT INTO products(name,category_id,description,option_label,option_hint,visible,featured,slug) VALUES(?,?,?,?,?,?,?,?)')
          .run(...fields, uniqueSlug('products', name)).lastInsertRowid;
      } else {
        db.prepare('UPDATE products SET name=?,category_id=?,description=?,option_label=?,option_hint=?,visible=?,featured=? WHERE id=?').run(...fields, id);
      }
      // Fotos: quitar las marcadas, agregar las nuevas y fijar la principal.
      for (const imgId of arr(b.remove_image)) {
        const im = db.prepare('SELECT * FROM product_images WHERE id=? AND product_id=?').get(imgId, id);
        if (im) { db.prepare('DELETE FROM product_images WHERE id=?').run(im.id); removed.push(im.file); }
      }
      let pos = db.prepare('SELECT COALESCE(MAX(position),0) m FROM product_images WHERE product_id=?').get(id).m;
      for (const f of files) db.prepare('INSERT INTO product_images(product_id,file,position) VALUES(?,?,?)').run(id, f, ++pos);
      if (b.main_image) db.prepare('UPDATE product_images SET position = CASE WHEN id=? THEN -1 ELSE MAX(position,0) END WHERE product_id=?').run(b.main_image, id);
      // Opciones (variantes)
      const ids = arr(b.v_id), names = arr(b.v_name), prices = arr(b.v_price), stocks = arr(b.v_stock), solds = arr(b.v_sold);
      const keep = [];
      ids.forEach((vid, i) => {
        const vals = [String(names[i] || '').trim(), cents(prices[i]), stockOf(stocks[i]), solds[i] === '1' ? 1 : 0, i];
        if (vid) { db.prepare('UPDATE variants SET name=?,price=?,stock=?,sold_out=?,position=? WHERE id=? AND product_id=?').run(...vals, vid, id); keep.push(Number(vid)); }
        else keep.push(Number(db.prepare('INSERT INTO variants(name,price,stock,sold_out,position,product_id) VALUES(?,?,?,?,?,?)').run(...vals, id).lastInsertRowid));
      });
      if (!keep.length) keep.push(Number(db.prepare('INSERT INTO variants(name,price,stock,product_id) VALUES(?,?,?,?)').run('', 0, 0, id).lastInsertRowid));
      db.prepare(`DELETE FROM variants WHERE product_id=? AND id NOT IN (${keep.map(() => '?').join(',')})`).run(id, ...keep);
    })();
    removed.forEach(removeFile);
    res.redirect(`/admin/productos/${id}?ok=` + encodeURIComponent('Producto guardado.'));
  }));
  r.post('/productos/:id/eliminar', (req, res) => {
    const imgs = db.prepare('SELECT file FROM product_images WHERE product_id=?').all(req.params.id);
    db.prepare('DELETE FROM products WHERE id=?').run(req.params.id);
    imgs.forEach(i => removeFile(i.file));
    res.redirect('/admin/productos?ok=' + encodeURIComponent('Producto eliminado.'));
  });

  // ---------- Inventario rápido ----------
  r.get('/inventario', (req, res) => {
    const { q = '', ver = '' } = req.query;
    let rows = db.prepare(`SELECT v.*, p.name AS product_name, p.id AS pid, c.name AS cat_name,
        (SELECT file FROM product_images i WHERE i.product_id=p.id ORDER BY position,id LIMIT 1) AS image
      FROM variants v JOIN products p ON p.id=v.product_id LEFT JOIN categories c ON c.id=p.category_id
      WHERE p.name LIKE ? ORDER BY p.name COLLATE NOCASE, v.position, v.id`).all(`%${q}%`).map(store.variantView);
    if (ver === 'agotados') rows = rows.filter(v => !v.available);
    if (ver === 'pocos') rows = rows.filter(v => v.last);
    if (ver === 'sinconteo') rows = rows.filter(v => v.stock === null);
    res.render('admin/inventory', { rows, q, ver });
  });
  r.post('/inventario', (req, res) => {
    const stock = req.body.stock || {}, sold = req.body.sold || {};
    const up = db.prepare('UPDATE variants SET stock=?, sold_out=? WHERE id=?');
    db.transaction(() => { for (const k of Object.keys(stock)) up.run(stockOf(stock[k]), sold[k] === '1' ? 1 : 0, k.slice(1)); })();
    res.redirect('/admin/inventario?ok=' + encodeURIComponent('Inventario actualizado.') + (req.body.q ? '&q=' + encodeURIComponent(req.body.q) : '') + (req.body.ver ? '&ver=' + req.body.ver : ''));
  });

  // ---------- Categorías ----------
  r.get('/categorias', (req, res) => res.render('admin/categories', { cats: store.categoriesWithCounts() }));
  r.post('/categorias', (req, res) => {
    const name = String(req.body.name || '').trim();
    if (name) db.prepare('INSERT INTO categories(name,slug,position) VALUES(?,?,(SELECT COALESCE(MAX(position),0)+1 FROM categories))').run(name, uniqueSlug('categories', name));
    res.redirect('/admin/categorias');
  });
  r.post('/categorias/:id', (req, res) => {
    if (req.body.delete) db.prepare('DELETE FROM categories WHERE id=?').run(req.params.id);
    else db.prepare('UPDATE categories SET name=?, position=? WHERE id=?').run(String(req.body.name || '').trim() || 'Sin nombre', parseInt(req.body.position, 10) || 0, req.params.id);
    res.redirect('/admin/categorias');
  });

  // ---------- Pedidos ----------
  r.get('/pedidos', (req, res) => {
    const estado = STATUS[req.query.estado] ? req.query.estado : '';
    res.render('admin/orders', { estado, orders: db.prepare(`SELECT * FROM orders ${estado ? 'WHERE status=?' : ''} ORDER BY id DESC LIMIT 300`).all(...(estado ? [estado] : [])) });
  });
  r.get('/pedidos/:id', (req, res, next) => {
    const o = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
    if (!o) return next();
    res.render('admin/order', { o, items: db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id), N: notify.status() });
  });
  r.post('/pedidos/:id/estado', (req, res) => {
    const st = req.body.status;
    const before = db.prepare('SELECT status FROM orders WHERE id=?').get(req.params.id);
    if (STATUS[st] && before && before.status !== st) {
      db.prepare('UPDATE orders SET status=? WHERE id=?').run(st, req.params.id);
      if (st === 'cancelado') store.restock(req.params.id); else store.unrestock(req.params.id);
      // Aviso al cliente por WhatsApp y correo; al entregar, da las gracias y pide la reseña en Google.
      if (!req.body.silent) { try { notify.orderStatus(db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id), reqBase(req)); } catch (e) { console.error('Aviso de estado:', e); } }
    }
    res.redirect(`/admin/pedidos/${req.params.id}?ok=` + encodeURIComponent('Estado actualizado.'));
  });
  r.get('/pedidos/:id/comprobante', (req, res, next) => {
    const o = db.prepare('SELECT proof FROM orders WHERE id=?').get(req.params.id);
    if (!o || !o.proof || /[\\/]/.test(o.proof)) return next();
    res.sendFile(path.join(PROOFS, o.proof));
  });

  // ---------- Banners ----------
  r.get('/banners', (req, res) => res.render('admin/banners', { banners: db.prepare('SELECT * FROM banners ORDER BY position, id').all() }));
  r.post('/banners/:id', upload.single('image'), wrap(async (req, res) => {
    const b = req.body, id = req.params.id;
    const old = id === 'nuevo' ? null : db.prepare('SELECT * FROM banners WHERE id=?').get(id);
    if (b.delete && old) { db.prepare('DELETE FROM banners WHERE id=?').run(id); removeFile(old.image); return res.redirect('/admin/banners'); }
    let image = old ? old.image : '';
    if (req.file && /^image\//.test(req.file.mimetype)) { removeFile(image); image = await saveImage(req.file, 1800); }
    if (b.remove_image) { removeFile(image); image = ''; }
    const vals = [String(b.title || '').trim() || 'Sin título', String(b.subtitle || '').trim(), image, String(b.link || '').trim(),
      String(b.cta || '').trim(), ['cyan', 'pink', 'blue'].includes(b.theme) ? b.theme : 'cyan', b.active ? 1 : 0, parseInt(b.position, 10) || 0];
    if (old) db.prepare('UPDATE banners SET title=?,subtitle=?,image=?,link=?,cta=?,theme=?,active=?,position=? WHERE id=?').run(...vals, id);
    else db.prepare('INSERT INTO banners(title,subtitle,image,link,cta,theme,active,position) VALUES(?,?,?,?,?,?,?,?)').run(...vals);
    res.redirect('/admin/banners?ok=' + encodeURIComponent('Banner guardado.'));
  }));

  // ---------- Blog ----------
  r.get('/blog', (req, res) => res.render('admin/posts', { posts: db.prepare('SELECT * FROM posts ORDER BY created_at DESC, id DESC').all() }));
  r.get('/blog/:id', (req, res, next) => {
    const post = req.params.id === 'nuevo' ? { id: 'nuevo', title: '', kind: 'evento', excerpt: '', body: '', cover: '', gallery: '[]', published: 1 }
      : db.prepare('SELECT * FROM posts WHERE id=?').get(req.params.id);
    if (!post) return next();
    res.render('admin/post_form', { post, gallery: JSON.parse(post.gallery || '[]') });
  });
  r.post('/blog/:id', upload.fields([{ name: 'cover', maxCount: 1 }, { name: 'photos', maxCount: 20 }]), wrap(async (req, res) => {
    const b = req.body, id = req.params.id;
    const old = id === 'nuevo' ? null : db.prepare('SELECT * FROM posts WHERE id=?').get(id);
    if (b.delete && old) {
      db.prepare('DELETE FROM posts WHERE id=?').run(id);
      removeFile(old.cover); JSON.parse(old.gallery || '[]').forEach(removeFile);
      return res.redirect('/admin/blog');
    }
    const title = String(b.title || '').trim() || 'Sin título';
    let cover = old ? old.cover : '';
    if (req.files?.cover?.[0]) { removeFile(cover); cover = await saveImage(req.files.cover[0], 1800); }
    let gallery = old ? JSON.parse(old.gallery || '[]') : [];
    const rm = arr(b.remove_photo);
    gallery = gallery.filter(f => { if (rm.includes(f)) { removeFile(f); return false; } return true; });
    for (const f of req.files?.photos || []) if (/^image\//.test(f.mimetype)) gallery.push(await saveImage(f, 1600));
    const vals = [title, ['evento', 'guia', 'novedad'].includes(b.kind) ? b.kind : 'evento', String(b.excerpt || '').trim(), cover,
      String(b.body || ''), JSON.stringify(gallery), b.published ? 1 : 0];
    let newId = id;
    if (old) db.prepare('UPDATE posts SET title=?,kind=?,excerpt=?,cover=?,body=?,gallery=?,published=? WHERE id=?').run(...vals, id);
    else newId = db.prepare('INSERT INTO posts(title,kind,excerpt,cover,body,gallery,published,slug) VALUES(?,?,?,?,?,?,?,?)').run(...vals, uniqueSlug('posts', title)).lastInsertRowid;
    res.redirect(`/admin/blog/${newId}?ok=` + encodeURIComponent('Entrada guardada.'));
  }));

  // ---------- Reseñas ----------
  r.get('/resenas', wrap(async (req, res) => res.render('admin/reviews', {
    reviews: db.prepare('SELECT * FROM reviews ORDER BY position, id DESC').all(), google: await store.reviewsForHome(),
  })));
  r.post('/resenas', (req, res) => {
    const b = req.body;
    if (b.delete) db.prepare('DELETE FROM reviews WHERE id=?').run(b.delete);
    else if (String(b.author || '').trim()) {
      db.prepare('INSERT INTO reviews(author,rating,body,date_label) VALUES(?,?,?,?)')
        .run(String(b.author).trim(), Math.min(5, Math.max(1, parseInt(b.rating, 10) || 5)), String(b.body || '').trim(), String(b.date_label || '').trim());
    }
    res.redirect('/admin/resenas');
  });

  // ---------- Cupones ----------
  r.get('/cupones', (req, res) => res.render('admin/coupons', { coupons: db.prepare('SELECT * FROM coupons ORDER BY id DESC').all() }));
  r.post('/cupones', (req, res) => {
    const b = req.body;
    if (b.delete) db.prepare('DELETE FROM coupons WHERE id=?').run(b.delete);
    else if (b.toggle) db.prepare('UPDATE coupons SET active = 1 - active WHERE id=?').run(b.toggle);
    else {
      const code = String(b.code || '').trim().toUpperCase().replace(/\s+/g, '');
      const amount = b.kind === 'fijo' ? cents(b.amount) : Math.min(100, Math.max(1, parseInt(b.amount, 10) || 0));
      if (code && amount) {
        try { db.prepare('INSERT INTO coupons(code,kind,amount,max_uses,expires) VALUES(?,?,?,?,?)').run(code, b.kind === 'fijo' ? 'fijo' : 'pct', amount, stockOf(b.max_uses), b.expires || null); }
        catch { return res.redirect('/admin/cupones?err=' + encodeURIComponent('Ya existe un cupón con ese código.')); }
      }
    }
    res.redirect('/admin/cupones');
  });

  // ---------- Métodos de pago ----------
  r.get('/pagos', (req, res) => res.render('admin/payments', { methods: db.prepare('SELECT * FROM payment_methods ORDER BY position, id').all() }));
  r.post('/pagos/:id', (req, res) => {
    const b = req.body, id = req.params.id;
    if (b.delete) { db.prepare('DELETE FROM payment_methods WHERE id=?').run(id); return res.redirect('/admin/pagos'); }
    const vals = [String(b.name || '').trim() || 'Método de pago', String(b.note || '').trim(), String(b.instructions || '').trim(),
      Math.min(100, Math.max(0, parseFloat(b.discount_pct) || 0)), b.in_bs ? 1 : 0, b.active ? 1 : 0, parseInt(b.position, 10) || 0,
      Math.min(100, Math.max(0, parseFloat(String(b.fee_pct || '').replace(',', '.')) || 0)), cents(b.min_total || 0), b.ask_holder ? 1 : 0];
    if (id === 'nuevo') db.prepare('INSERT INTO payment_methods(name,note,instructions,discount_pct,in_bs,active,position,fee_pct,min_total,ask_holder) VALUES(?,?,?,?,?,?,?,?,?,?)').run(...vals);
    else db.prepare('UPDATE payment_methods SET name=?,note=?,instructions=?,discount_pct=?,in_bs=?,active=?,position=?,fee_pct=?,min_total=?,ask_holder=? WHERE id=?').run(...vals, id);
    res.redirect('/admin/pagos?ok=' + encodeURIComponent('Método de pago guardado.'));
  });

  // ---------- Correos masivos ----------
  r.get('/correos', (req, res) => res.render('admin/mailing', {
    N: notify.status(), campaigns: db.prepare('SELECT * FROM campaigns ORDER BY id DESC').all(),
    subs: db.prepare('SELECT * FROM subscribers ORDER BY id DESC LIMIT 500').all(),
    counts: db.prepare('SELECT COALESCE(SUM(active),0) active, COUNT(*) total FROM subscribers').get(),
  }));
  r.post('/correos/suscriptores', (req, res) => {
    const b = req.body;
    if (b.delete) { db.prepare('DELETE FROM subscribers WHERE id=?').run(b.delete); return res.redirect('/admin/correos#lista'); }
    const found = String(b.emails || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
    let ok = 0; for (const e of found.slice(0, 5000)) if (notify.subscribe(e, '', 'manual')) ok++;
    res.redirect('/admin/correos?ok=' + encodeURIComponent(`${ok} correo${ok === 1 ? '' : 's'} en la lista${found.length > ok ? ` (${found.length - ok} se descartaron por no ser válidos)` : ''}.`) + '#lista');
  });
  r.get('/correos/exportar.csv', (req, res) => {
    const rows = db.prepare('SELECT email,name,source,active,created_at FROM subscribers ORDER BY id').all();
    res.type('text/csv').attachment('suscriptores-kibomart.csv').send('email,nombre,origen,activo,fecha\n' + rows.map(x => [x.email, x.name, x.source, x.active, x.created_at].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
  });
  const blank = { id: 'nuevo', subject: '', title: '', body: '', image: '', cta_text: 'Ver en la tienda', cta_url: '/catalogo', status: 'borrador' };
  r.get('/correos/:id', (req, res, next) => {
    const c = req.params.id === 'nuevo' ? blank : db.prepare('SELECT * FROM campaigns WHERE id=?').get(req.params.id);
    if (!c) return next();
    res.render('admin/campaign_form', { c, N: notify.status(), active: db.prepare('SELECT COUNT(*) n FROM subscribers WHERE active=1').get().n });
  });
  r.get('/correos/:id/vista', (req, res, next) => {
    const c = db.prepare('SELECT * FROM campaigns WHERE id=?').get(req.params.id);
    if (!c) return next();
    res.set('Content-Security-Policy', "default-src 'none'; img-src * data:; style-src 'unsafe-inline'").send(notify.campaignHtml(c, notify.baseUrl(reqBase(req)), ''));
  });
  r.post('/correos/:id', upload.single('image'), wrap(async (req, res) => {
    const b = req.body; let id = req.params.id;
    const old = id === 'nuevo' ? null : db.prepare('SELECT * FROM campaigns WHERE id=?').get(id);
    const go = (msg, err) => res.redirect(`/admin/correos/${id}?${err ? 'err' : 'ok'}=` + encodeURIComponent(msg));
    if (b.delete && old) { if (old.status === 'enviando') return go('No se puede eliminar mientras se envía.', true); db.prepare('DELETE FROM campaigns WHERE id=?').run(id); removeFile(old.image); return res.redirect('/admin/correos'); }
    if (old && !['borrador', 'pausada'].includes(old.status)) return go('Este envío ya salió; para mandar otro, crea un correo nuevo.', true);
    let image = old ? old.image : '';
    if (req.file && /^image\//.test(req.file.mimetype)) { removeFile(image); image = await saveImage(req.file, 1200); }
    if (b.remove_image) { removeFile(image); image = ''; }
    const vals = [String(b.subject || '').trim().slice(0, 150) || 'Novedades de Kibomart', String(b.title || '').trim().slice(0, 150), String(b.body || ''), image, String(b.cta_text || '').trim().slice(0, 60), String(b.cta_url || '').trim().slice(0, 300)];
    if (old) db.prepare('UPDATE campaigns SET subject=?,title=?,body=?,image=?,cta_text=?,cta_url=? WHERE id=?').run(...vals, id);
    else id = db.prepare('INSERT INTO campaigns(subject,title,body,image,cta_text,cta_url) VALUES(?,?,?,?,?,?)').run(...vals).lastInsertRowid;
    const c = db.prepare('SELECT * FROM campaigns WHERE id=?').get(id);
    if (b.action === 'test') {
      const to = String(b.test_to || '').trim();
      if (!notify.isEmail(to)) return go('Escribe un correo válido para la prueba.', true);
      try { await notify.sendTest(c, notify.baseUrl(reqBase(req)), to); return go(`Prueba enviada a ${to}.`); }
      catch (e) { return go('No se pudo enviar la prueba: ' + e.message, true); }
    }
    if (b.action === 'send') {
      if (!notify.status().mail) return go('Falta configurar el correo (RESEND_API_KEY y MAIL_FROM en Railway).', true);
      if (!db.prepare('SELECT COUNT(*) n FROM subscribers WHERE active=1').get().n) return go('Todavía no hay suscriptores activos.', true);
      notify.startCampaign(id, reqBase(req)); return go('El envío empezó. Puedes salir de esta página: sigue solo.');
    }
    go('Borrador guardado.');
  }));

  // ---------- Ajustes ----------
  const KEYS = ['google_write_review_url', 'store_name', 'tagline', 'announcement', 'whatsapp', 'instagram', 'tiktok', 'email', 'city', 'low_stock',
    'agencies', 'ship_methods', 'google_place_id', 'google_api_key', 'google_reviews_url'];
  r.get('/ajustes', (req, res) => res.render('admin/settings', { S: settings.all(), envKey: !!process.env.GOOGLE_PLACES_API_KEY, tempPass: !process.env.ADMIN_PASSWORD }));
  r.post('/ajustes', wrap(async (req, res) => {
    const b = req.body;
    for (const k of KEYS) if (b[k] !== undefined) settings.set(k, String(b[k]).trim());
    settings.set('whatsapp', String(b.whatsapp || '').replace(/\D/g, ''));
    settings.set('rate_auto', b.rate_auto ? '1' : '0');
    settings.set('google_cache', '');
    const manual = parseFloat(String(b.rate || '').replace(',', '.'));
    if (b.rate_auto) await store.refreshRate();
    else if (manual > 0) { settings.set('rate', manual.toFixed(2)); settings.set('rate_updated', new Date().toISOString()); }
    res.redirect('/admin/ajustes?ok=' + encodeURIComponent('Ajustes guardados.'));
  }));

  r.use((req, res) => res.status(404).render('admin/login', { error: 'Esa página del panel no existe.' }));
  return r;
};
