// Avisos de la tienda: WhatsApp (TextMeBot), correos (Resend) y envíos masivos a suscriptores.
// Mismas variables que en Sanq & Mont: TEXTMEBOT_KEY, WHATSAPP_TIENDA, WHATSAPP_PAIS, RESEND_API_KEY, MAIL_FROM, MAIL_TIENDA, PUBLIC_URL.
const crypto = require('crypto');
const { marked } = require('marked');
const { db, settings } = require('./db');

const PROD = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT;
const log = (kind, detail) => { try { db.prepare('INSERT INTO events(kind,detail) VALUES(?,?)').run(kind, String(detail).slice(0, 300)); } catch { /* el registro nunca frena un aviso */ } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const usd = (c) => '$' + (c / 100).toFixed(2);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || ''));
const baseUrl = (fallback = '') => (process.env.PUBLIC_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : '') || fallback).replace(/\/+$/, '');

// ---------------- WhatsApp ----------------
const WA_KEY = (process.env.TEXTMEBOT_KEY || '').trim();
const WA_URL = (!PROD && process.env.TEXTMEBOT_URL) || 'https://api.textmebot.com/send.php';
const WA_COUNTRY = /^\d{1,3}$/.test(process.env.WHATSAPP_PAIS || '') ? process.env.WHATSAPP_PAIS : '58';
const WA_PAUSE = !PROD && process.env.TEXTMEBOT_PAUSA ? Number(process.env.TEXTMEBOT_PAUSA) : 8000;
// Deja el número en formato internacional: puede venir con espacios, con 0 inicial o sin prefijo.
const waNumber = (v) => {
  const t = String(v || '').trim(), d = t.replace(/\D/g, '');
  const n = t.startsWith('+') ? d : d.startsWith('00') ? d.slice(2) : d.startsWith('0') ? WA_COUNTRY + d.slice(1) : d.length <= 10 ? WA_COUNTRY + d : d;
  return n.length >= 9 && n.length <= 15 ? '+' + n : '';
};
const WA_STORE = waNumber(process.env.WHATSAPP_TIENDA);
// Los mensajes salen de uno en uno y espaciados: las ráfagas son lo que hace que WhatsApp bloquee un número.
const waQueue = []; let waBusy = false;
async function waDrain() {
  if (waBusy) return; waBusy = true;
  while (waQueue.length) {
    const m = waQueue.shift();
    try {
      const r = await fetch(`${WA_URL}?recipient=${encodeURIComponent(m.to)}&apikey=${encodeURIComponent(WA_KEY)}&text=${encodeURIComponent(m.text)}`, { signal: AbortSignal.timeout(20000) });
      const body = (await r.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().split(WA_KEY).join('***');
      if (!r.ok || /error|invalid|not\s+(connected|found|allowed)|disconnected|expired/i.test(body)) throw new Error(`respuesta ${r.status}: ${body.slice(0, 100)}`);
      log('whatsapp_enviado', m.detail);
    } catch (e) {
      const why = String(e.message || e).split(WA_KEY).join('***').slice(0, 140);
      console.error(`No se pudo enviar el WhatsApp (${m.detail}):`, why); log('whatsapp_fallido', `${m.detail} · ${why}`);
    }
    if (waQueue.length) await new Promise((ok) => setTimeout(ok, WA_PAUSE));
  }
  waBusy = false;
}
function whatsapp(number, text, detail) {
  const to = waNumber(number);
  if (!WA_KEY || !to || waQueue.length >= 200) return;
  waQueue.push({ to, text: String(text).slice(0, 1500), detail }); waDrain();
}

// ---------------- Correo ----------------
const MAIL_KEY = (process.env.RESEND_API_KEY || '').trim();
const MAIL_FROM = (process.env.MAIL_FROM || '').trim();
const MAIL_CONSOLE = !PROD && process.env.MAIL_MODE === 'consola';
const MAIL_API = (!PROD && process.env.RESEND_URL) || 'https://api.resend.com';
const mailOn = !!(MAIL_KEY && MAIL_FROM) || MAIL_CONSOLE;
const MAIL_STORE = (() => {
  const v = (process.env.MAIL_TIENDA || '').trim(); if (isEmail(v)) return v;
  const m = /<([^>]+)>/.exec(MAIL_FROM); const f = m ? m[1] : MAIL_FROM; return isEmail(f) ? f : '';
})();
const fromHeader = () => (MAIL_FROM.includes('<') ? MAIL_FROM : `${settings.get('store_name', 'Kibomart')} <${MAIL_FROM}>`);

// Plantilla con el estilo de la tienda. `html` ya viene saneado/armado por quien llama.
function template({ base, title, html, image, button, footer }) {
  const name = esc(settings.get('store_name', 'Kibomart'));
  return `<!doctype html><html lang="es"><body style="margin:0;padding:0;background:#05060f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#05060f" style="background:#05060f"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td align="center" style="padding:0 0 18px">${base ? `<a href="${esc(base)}"><img src="${esc(base)}/img/wordmark-mail.png" width="260" alt="${name}" style="display:block;border:0;max-width:70%;height:auto"></a>` : `<span style="font:bold 24px Arial,sans-serif;color:#7feff0">${name}</span>`}</td></tr>
<tr><td style="background:#101848;border:2px solid #3b6cd4;border-radius:12px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td bgcolor="#2c54be" style="background:#2c54be;padding:7px 14px;font:13px 'Courier New',monospace;color:#eaf3ff">${name.toLowerCase()}.exe</td></tr>
${image ? `<tr><td><img src="${esc(image)}" width="556" alt="" style="display:block;width:100%;height:auto;border:0"></td></tr>` : ''}
<tr><td style="padding:26px 24px 28px;font:16px/1.6 Arial,Helvetica,sans-serif;color:#e9f1ff">
${title ? `<h1 style="margin:0 0 14px;font:bold 24px/1.25 Arial,Helvetica,sans-serif;color:#7feff0">${esc(title)}</h1>` : ''}
${html}
${button && button.url ? `<p style="margin:24px 0 4px"><a href="${esc(button.url)}" style="display:inline-block;background:#7feff0;color:#0d1440;text-decoration:none;font:bold 16px Arial,sans-serif;padding:13px 26px;border-radius:10px;border:2px solid #e58ae0">${esc(button.text || 'Ver más')}</a></p>` : ''}
</td></tr></table></td></tr>
<tr><td align="center" style="padding:18px 12px 0;font:12px/1.6 Arial,Helvetica,sans-serif;color:#9fb0dc">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}
const P = (t) => `<p style="margin:0 0 12px">${t}</p>`;
const toText = (html) => html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|h\d|li|tr)>/gi, '\n').replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, '$2 ($1)').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim();

async function resend(path, payload) {
  if (MAIL_CONSOLE) { const list = Array.isArray(payload) ? payload : [payload]; list.forEach((m) => console.log(`[correo] para=${m.to} asunto="${m.subject}"\n${m.text}\n[/correo]`)); return list.map(() => ({ id: 'consola' })); }
  if (!mailOn) throw new Error('correo no configurado');
  const r = await fetch(MAIL_API + path, { method: 'POST', signal: AbortSignal.timeout(30000), headers: { Authorization: 'Bearer ' + MAIL_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Resend respondió ${r.status}: ${String(d.message || d.name || '').slice(0, 200)}`);
  return d.data || [d];
}
function mail(to, subject, parts, detail) {
  if (!mailOn || !isEmail(to)) return;
  const html = template(parts);
  resend('/emails', { from: fromHeader(), to: [to], subject, html, text: toText(html) })
    .then(() => log('correo_enviado', detail))
    .catch((e) => { console.error(`No se pudo enviar el correo (${detail}):`, e.message); log('correo_fallido', `${detail} · ${String(e.message).slice(0, 120)}`); });
}

// ---------------- Avisos de pedidos ----------------
const itemsOf = (id) => db.prepare('SELECT * FROM order_items WHERE order_id=?').all(id);
const lineOf = (i) => `${i.qty} × ${i.name}${i.variant_name ? ' (' + i.variant_name + ')' : ''} — ${usd(i.price * i.qty)}`;
const orderFooter = () => `Recibes este correo porque hiciste un pedido en ${esc(settings.get('store_name', 'Kibomart'))}.`;
const totalBs = (o) => (o.rate ? ` (${((o.total / 100) * o.rate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Bs)` : '');

function orderCreated(o, reqBase) {
  const base = baseUrl(reqBase), store = settings.get('store_name', 'Kibomart'), lines = itemsOf(o.id).map(lineOf), link = base ? `${base}/pedido/${o.token}` : '';
  const total = usd(o.total) + totalBs(o);
  whatsapp(o.phone, [`*${store}*`, `Hola, ${o.first_name}. Recibimos tu pedido *#${o.id}*.`, '', ...lines.map((l) => '• ' + l), `*Total: ${total}*`, `Forma de pago: ${o.payment_name}`, '',
    o.proof ? 'Ya tenemos tu comprobante: lo revisamos y te avisamos por aquí.' : 'Cuando pagues, envíanos el comprobante por aquí para confirmar tu pedido.', ...(link ? ['', 'Sigue tu pedido: ' + link] : [])].join('\n'), `pedido recibido #${o.id}`);
  if (WA_STORE) whatsapp(WA_STORE, [`*Nuevo pedido #${o.id}* · ${total}`, `De ${o.first_name} ${o.last_name} · ${o.phone}`, '', ...lines.map((l) => '• ' + l), '', `Pago: ${o.payment_name}${o.proof ? ' (con comprobante)' : ' (sin comprobante)'}${o.payer_name ? ' · Titular: ' + o.payer_name : ''}`,
    `Envío: ${o.ship_method}${o.agency && /env/i.test(o.ship_method) ? ' · ' + o.agency + ' · ' + o.state : ''}`, ...(base ? ['', `Panel: ${base}/admin/pedidos/${o.id}`] : [])].join('\n'), `aviso a la tienda #${o.id}`);
  mail(o.email, `Recibimos tu pedido #${o.id}`, { base, title: 'Recibimos tu pedido', footer: orderFooter(), button: link ? { text: 'Ver mi pedido', url: link } : null,
    html: P(`Hola, ${esc(o.first_name)}. Tu pedido <b>#${o.id}</b> quedó registrado.`) + P(lines.map(esc).join('<br>')) + P(`<b>Total: ${esc(total)}</b><br>Forma de pago: ${esc(o.payment_name)}`) + P(o.proof ? 'Estamos revisando tu pago y te avisamos en cuanto lo confirmemos.' : 'Cuando pagues, envíanos el comprobante por WhatsApp para confirmar tu pedido.') }, `pedido recibido #${o.id}`);
  if (MAIL_STORE) mail(MAIL_STORE, `Nuevo pedido #${o.id} · ${usd(o.total)}`, { base, title: `Nuevo pedido #${o.id}`, footer: 'Aviso automático de la tienda.', button: base ? { text: 'Abrir en el panel', url: `${base}/admin/pedidos/${o.id}` } : null,
    html: P(`De <b>${esc(o.first_name)} ${esc(o.last_name)}</b> · ${esc(o.phone)} · ${esc(o.email)}`) + P(lines.map(esc).join('<br>')) + P(`<b>Total: ${esc(total)}</b><br>Pago: ${esc(o.payment_name)}${o.proof ? ' (con comprobante)' : ' (sin comprobante)'}<br>Envío: ${esc(o.ship_method)}`) }, `aviso a la tienda #${o.id}`);
}

function orderStatus(o, reqBase) {
  const base = baseUrl(reqBase), store = settings.get('store_name', 'Kibomart'), link = base ? `${base}/pedido/${o.token}` : '', review = settings.get('google_write_review_url');
  const agency = o.agency && /env/i.test(o.ship_method) ? ` por ${o.agency}` : '';
  const M = {
    pagado: { subject: `Confirmamos tu pago · pedido #${o.id}`, title: 'Pago confirmado', text: `Hola, ${o.first_name}. Confirmamos el pago de tu pedido *#${o.id}*. Ya lo estamos preparando.` },
    enviado: { subject: `Tu pedido #${o.id} va en camino`, title: 'Tu pedido va en camino', text: `Hola, ${o.first_name}. Tu pedido *#${o.id}* ya fue despachado${agency}. Te avisamos cualquier novedad.` },
    entregado: { subject: `¡Gracias por tu compra en ${store}!`, title: '¡Gracias por tu compra!', text: `¡Gracias por tu compra, ${o.first_name}! Tu pedido *#${o.id}* fue entregado. Esperamos que lo disfrutes muchísimo.` },
    cancelado: { subject: `Tu pedido #${o.id} fue cancelado`, title: 'Pedido cancelado', text: `Hola, ${o.first_name}. Tu pedido *#${o.id}* fue cancelado. Si tienes dudas o fue un error, escríbenos por aquí.` },
  }[o.status];
  if (!M) return;
  const askReview = o.status === 'entregado' && review;
  whatsapp(o.phone, [`*${store}*`, M.text, ...(askReview ? ['', '¿Nos regalas un minuto para calificarnos en Google? Tu reseña nos ayuda un montón:', review] : link && o.status !== 'cancelado' ? ['', 'Sigue tu pedido: ' + link] : [])].join('\n'), `${o.status} #${o.id}`);
  mail(o.email, M.subject, { base, title: M.title, footer: orderFooter(),
    button: askReview ? { text: 'Calificar en Google', url: review } : link ? { text: 'Ver mi pedido', url: link } : null,
    html: P(esc(M.text).replace(/\*(.+?)\*/g, '<b>$1</b>')) + (askReview ? P('¿Nos regalas un minuto para calificarnos en Google? Tu reseña nos ayuda un montón.') : '') }, `${o.status} #${o.id}`);
}

// ---------------- Suscriptores y envíos masivos ----------------
function subscribe(email, name = '', source = 'web') {
  email = String(email || '').trim().toLowerCase();
  if (!isEmail(email) || email.length > 120) return false;
  const old = db.prepare('SELECT * FROM subscribers WHERE email=?').get(email);
  if (old) { if (!old.active && source !== 'manual') db.prepare('UPDATE subscribers SET active=1 WHERE id=?').run(old.id); return true; } // quien se dio de baja no vuelve por una carga manual
  db.prepare('INSERT INTO subscribers(email,name,source,token) VALUES(?,?,?,?)').run(email, String(name).trim().slice(0, 80), source, crypto.randomBytes(18).toString('base64url'));
  return true;
}
function campaignHtml(c, base, token) {
  const unsub = base && token ? `${base}/baja/${token}` : '#';
  const store = esc(settings.get('store_name', 'Kibomart')), city = esc(settings.get('city', ''));
  const body = marked.parse(c.body || '').replace(/<p>/g, '<p style="margin:0 0 12px">').replace(/<a /g, '<a style="color:#7feff0" ').replace(/<h2/g, '<h2 style="margin:18px 0 8px;font:bold 19px Arial,sans-serif;color:#e58ae0"').replace(/<img /g, '<img style="max-width:100%;height:auto;border-radius:8px" ');
  return template({ base, title: c.title, html: body, image: c.image && base ? `${base}/media/${c.image}` : '', button: c.cta_url ? { text: c.cta_text, url: /^https?:/.test(c.cta_url) ? c.cta_url : base + c.cta_url } : null,
    footer: `${store}${city ? ' · ' + city : ''}<br>Recibes este correo porque te suscribiste a las novedades de ${store}.<br><a href="${esc(unsub)}" style="color:#9fb0dc">Darme de baja</a>` });
}
const campaignMail = (c, base, s) => {
  const html = campaignHtml(c, base, s.token);
  return { from: fromHeader(), to: [s.email], subject: c.subject, html, text: toText(html),
    headers: { 'List-Unsubscribe': `<${base}/baja/${s.token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } };
};
const sendTest = (c, base, to) => resend('/emails', campaignMail(c, base, { email: to, token: 'prueba' }));

const running = new Set();
async function runCampaign(id) {
  if (running.has(id)) return; running.add(id);
  try {
    const pending = () => db.prepare(`SELECT s.* FROM subscribers s WHERE s.active=1 AND NOT EXISTS
      (SELECT 1 FROM campaign_sends x WHERE x.campaign_id=? AND x.subscriber_id=s.id) ORDER BY s.id LIMIT 50`).all(id);
    const mark = db.prepare('INSERT OR IGNORE INTO campaign_sends(campaign_id,subscriber_id,ok) VALUES(?,?,?)');
    for (;;) {
      const c = db.prepare('SELECT * FROM campaigns WHERE id=?').get(id);
      if (!c || c.status !== 'enviando') break;
      const batch = pending();
      if (!batch.length) { db.prepare("UPDATE campaigns SET status='enviada', sent_at=datetime('now') WHERE id=?").run(id); log('campaña_enviada', `«${c.subject}» · ${c.sent} enviados, ${c.failed} fallidos`); break; }
      let ok = 1;
      try { await resend('/emails/batch', batch.map((s) => campaignMail(c, c.base, s))); }
      catch (e) { ok = 0; console.error('Campaña', id, e.message); log('correo_fallido', `campaña «${c.subject}» · ${String(e.message).slice(0, 120)}`); }
      db.transaction(() => { batch.forEach((s) => mark.run(id, s.id, ok)); db.prepare(`UPDATE campaigns SET ${ok ? 'sent' : 'failed'} = ${ok ? 'sent' : 'failed'} + ? WHERE id=?`).run(batch.length, id); })();
      // Si Resend rechaza un lote (límite del plan, dominio sin verificar), se detiene en vez de quemar toda la lista.
      if (!ok) { db.prepare("UPDATE campaigns SET status='pausada' WHERE id=?").run(id); break; }
      await new Promise((r) => setTimeout(r, 1200));
    }
  } finally { running.delete(id); }
}
function startCampaign(id, reqBase) {
  const total = db.prepare('SELECT COUNT(*) n FROM subscribers WHERE active=1').get().n;
  db.prepare("UPDATE campaigns SET status='enviando', base=?, total=? WHERE id=? AND status IN ('borrador','pausada')").run(baseUrl(reqBase), total, id);
  runCampaign(id);
}
// Si el servidor se reinició a mitad de un envío, continúa donde quedó (sin repetir destinatarios).
setTimeout(() => db.prepare("SELECT id FROM campaigns WHERE status='enviando'").all().forEach((c) => runCampaign(c.id)), 5000).unref();

const status = () => ({ whatsapp: !!WA_KEY, whatsappStore: !!WA_STORE, mail: mailOn, mailStore: MAIL_STORE, from: MAIL_FROM });
module.exports = { orderCreated, orderStatus, subscribe, campaignHtml, sendTest, startCampaign, status, isEmail, baseUrl, log };
