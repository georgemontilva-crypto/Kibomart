(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const usd = (c) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const bs = (c, rate = window.KB.rate) => ((c / 100) * rate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Bs';
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
    return el;
  };

  // ---------- Carrito (se guarda en este navegador) ----------
  const cart = {
    get() { try { return JSON.parse(localStorage.getItem('kb_cart') || '[]'); } catch { return []; } },
    set(items) { try { localStorage.setItem('kb_cart', JSON.stringify(items)); } catch { /* sin almacenamiento */ } badge(); },
    add(id, qty) { const items = cart.get(), it = items.find(i => i.id === id); if (it) it.qty += qty; else items.push({ id, qty }); cart.set(items); },
    count() { return cart.get().reduce((s, i) => s + i.qty, 0); },
  };
  function badge() {
    const n = cart.count();
    $$('[data-cart-count]').forEach(el => { el.textContent = n; el.hidden = !n; });
  }
  badge();

  let toastTimer;
  function toast(msg, link) {
    const t = $('[data-toast]');
    t.replaceChildren(msg, ...(link ? [' ', h('a', { href: link.href }, link.text)] : []));
    t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
  }

  // ---------- Animación del logo en la primera carga de la visita ----------
  const intro = $('[data-intro]');
  if (intro && document.documentElement.classList.contains('kb-intro')) {
    try { sessionStorage.setItem('kb_intro', '1'); } catch { /* sin almacenamiento */ }
    const done = () => { document.documentElement.classList.remove('kb-intro'); intro.remove(); };
    intro.addEventListener('animationend', e => { if (e.animationName === 'intro-out') done(); });
    intro.addEventListener('click', done);
    // La secuencia arranca cuando el logo ya cargó, para que no se corte a la mitad.
    const logo = $('[data-intro-logo]');
    const go = () => { if (intro.classList.contains('is-go')) return; intro.classList.add('is-go'); setTimeout(done, 4200); };
    if (logo.complete) go(); else { logo.addEventListener('load', go); logo.addEventListener('error', done); setTimeout(go, 1500); }
  }
  if (!('CSSViewTransitionRule' in window)) document.documentElement.classList.add('no-vt');

  // ---------- Carrusel de destacados ----------
  const slider = $('[data-slider]');
  if (slider) {
    const slides = $$('[data-slide]', slider), dots = $$('[data-dot]', slider);
    let i = 0, timer;
    const go = (n) => {
      i = (n + slides.length) % slides.length;
      slides.forEach((s, k) => { s.classList.toggle('is-on', k === i); s.inert = k !== i; });
      dots.forEach((d, k) => (k === i ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
    };
    const play = () => { stop(); if (slides.length > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) timer = setInterval(() => go(i + 1), 6000); };
    const stop = () => clearInterval(timer);
    $('[data-prev]', slider)?.addEventListener('click', () => { go(i - 1); play(); });
    $('[data-next]', slider)?.addEventListener('click', () => { go(i + 1); play(); });
    dots.forEach((d, k) => d.addEventListener('click', () => { go(k); play(); }));
    slider.addEventListener('mouseenter', stop); slider.addEventListener('mouseleave', play);
    slider.addEventListener('focusin', stop); slider.addEventListener('focusout', play);
    let x0 = null;
    slider.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
    slider.addEventListener('touchend', e => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) > 40) { go(i + (dx < 0 ? 1 : -1)); play(); }
    });
    go(0); play();
  }

  // ---------- Página de producto ----------
  const pdp = $('[data-product]');
  if (pdp) {
    const data = JSON.parse($('[data-product-json]').textContent);
    const single = data.variants.length === 1;
    let current = single ? data.variants[0] : null;
    const qtyInput = $('[data-qty-input]'), addBtn = $('[data-add]'), stock = $('[data-stock]');
    const prices = data.variants.map(v => v.price), min = Math.min(...prices), max = Math.max(...prices);
    const render = () => {
      const price = current ? current.price : min;
      $('[data-price]').textContent = (!current && min !== max ? 'Desde ' : '') + usd(price);
      const pb = $('[data-price-bs]'); if (pb) pb.textContent = bs(price);
      const anyAvail = data.variants.some(v => v.available);
      stock.className = 'pdp__stock';
      if (!anyAvail) { stock.textContent = 'Agotado por ahora.'; stock.classList.add('is-out'); }
      else if (!current) stock.textContent = '';
      else if (!current.available) { stock.textContent = 'Esta opción está agotada.'; stock.classList.add('is-out'); }
      else if (current.stock === 1) { stock.textContent = '¡Última unidad disponible!'; stock.classList.add('is-last'); }
      else if (current.last) { stock.textContent = `¡Solo quedan ${current.stock}!`; stock.classList.add('is-last'); }
      else stock.textContent = current.stock !== null ? `${current.stock} disponibles` : 'Disponible';
      const cap = current && current.stock !== null ? current.stock : 99;
      qtyInput.max = cap; if (+qtyInput.value > cap) qtyInput.value = Math.max(1, cap);
      addBtn.disabled = !anyAvail || (current && !current.available);
      addBtn.textContent = !anyAvail ? 'Agotado' : (!current ? 'Elige una opción' : 'Agregar al carrito');
    };
    $$('input[name=variant]', pdp).forEach(r => r.addEventListener('change', () => { current = data.variants.find(v => v.id === +r.value); render(); }));
    $$('[data-qty]', pdp).forEach(b => b.addEventListener('click', () => {
      qtyInput.value = Math.min(+qtyInput.max || 99, Math.max(1, (+qtyInput.value || 1) + +b.dataset.qty));
    }));
    addBtn.addEventListener('click', () => {
      if (!current) { $('.opts', pdp)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); $('.opts', pdp)?.classList.add('shake'); setTimeout(() => $('.opts', pdp)?.classList.remove('shake'), 500); return; }
      const cap = current.stock !== null ? current.stock : 99;
      const inCart = cart.get().find(i => i.id === current.id)?.qty || 0;
      const qty = Math.min(Math.max(1, +qtyInput.value || 1), cap - inCart);
      if (qty <= 0) return toast('Ya tienes en el carrito todas las unidades disponibles.', { href: '/carrito', text: 'Ver carrito' });
      cart.add(current.id, qty);
      document.dispatchEvent(new Event('kb:added'));
    });
    $$('[data-thumb]', pdp).forEach(t => t.addEventListener('click', () => {
      $('[data-main]', pdp).src = t.dataset.thumb;
      $$('[data-thumb]', pdp).forEach(x => x.removeAttribute('aria-current')); t.setAttribute('aria-current', 'true');
    }));
    render();
  }

  const api = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());

  // ---------- Carrito: mismo contenido en el panel lateral y en /carrito ----------
  const winBar = (title) => h('div', { class: 'win__bar' }, h('span', { class: 'win__title' }, title), h('span', { class: 'win__btns', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')));
  async function renderCart(target, inDrawer) {
    const empty = (notes = []) => target.replaceChildren(...notes.map(n => h('p', { class: 'notice' }, n)),
      h('div', { class: 'cartempty' }, h('p', {}, 'Tu carrito está vacío.'), h('a', { class: 'btn', href: '/catalogo' }, 'Ver el catálogo')));
    const items = cart.get();
    if (!items.length) return empty();
    let d;
    try { d = await api('/api/carrito', { items }); }
    catch { return target.replaceChildren(h('p', { class: 'notice' }, 'No pudimos cargar tu carrito. Revisa tu conexión e intenta de nuevo.')); }
    // Si algo cambió en el inventario, ajusta el carrito guardado.
    const notes = [];
    d.lines.forEach(l => {
      if (!l.available) notes.push(`"${l.name}${l.variant ? ' – ' + l.variant : ''}" se agotó y lo quitamos de tu carrito.`);
      else if (l.wanted > l.qty) notes.push(`Solo quedan ${l.qty} de "${l.name}". Ajustamos la cantidad.`);
    });
    const lines = d.lines.filter(l => l.available);
    cart.set(lines.map(l => ({ id: l.id, qty: l.qty })));
    if (!lines.length) return empty(notes);
    const setQty = (l, q) => { cart.set(cart.get().map(i => (i.id === l.id ? { ...i, qty: q } : i)).filter(i => i.qty > 0)); renderCart(target, inDrawer); };
    const list = h('ul', { class: 'cartlist' }, lines.map(l => h('li', {},
      h('img', { src: l.image ? '/thumb/160/' + l.image : '/img/sin-foto.svg', alt: '' }),
      h('div', { class: 'cartlist__info' },
        h('a', { href: '/producto/' + l.slug }, l.name),
        l.variant && h('small', {}, l.variant),
        l.last && h('small', { class: 'hot' }, l.max === 1 ? '¡Última unidad!' : `Quedan ${l.max}`)),
      h('div', { class: 'qty qty--sm' },
        h('button', { type: 'button', 'aria-label': 'Quitar uno', onclick: () => setQty(l, l.qty - 1) }, '−'),
        h('span', {}, String(l.qty)),
        h('button', { type: 'button', 'aria-label': 'Agregar uno', disabled: l.qty >= l.max, onclick: () => setQty(l, l.qty + 1) }, '+')),
      h('div', { class: 'cartlist__price' }, h('b', {}, usd(l.price * l.qty)), d.rate ? h('small', {}, bs(l.price * l.qty, d.rate)) : null),
      h('button', { type: 'button', class: 'x', 'aria-label': 'Quitar ' + l.name, onclick: () => setQty(l, 0) }, '×'))));
    const total = h('div', { class: 'carttotal' },
      h('p', {}, 'Subtotal ', h('b', {}, usd(d.subtotal)), d.rate ? h('small', {}, ' ' + bs(d.subtotal, d.rate)) : null),
      h('a', { class: 'btn btn--big', href: '/checkout' }, 'Finalizar pedido'));
    target.replaceChildren(...notes.map(n => h('p', { class: 'notice' }, n)),
      inDrawer ? list : h('div', { class: 'win' }, winBar('carrito'), list), total);
  }
  const cartPage = $('[data-cart-page]');
  if (cartPage) renderCart(cartPage, false);

  // ---------- Carrito flotante: botón fijo + panel que entra desde la derecha ----------
  let openDrawer = () => { location.href = '/carrito'; };
  if (!cartPage && !$('[data-checkout]')) {
    const body = h('div', { class: 'drawer__body' });
    const closeBtn = h('button', { type: 'button', class: 'x', 'aria-label': 'Cerrar carrito' }, '×');
    const drawer = h('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Tu carrito', inert: true },
      h('div', { class: 'win__bar' }, h('span', { class: 'win__title' }, 'tu_carrito.exe'), closeBtn), body);
    const shade = h('div', { class: 'shade', hidden: true });
    const fab = h('button', { type: 'button', class: 'fab', 'aria-label': 'Abrir carrito' });
    fab.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M3 4h2.5l2.2 11h10.6L20.5 7H7M9.5 20a1 1 0 100-2 1 1 0 000 2zm8 0a1 1 0 100-2 1 1 0 000 2z"/></svg>';
    fab.append(h('b', { class: 'cartbtn__n', 'data-cart-count': true, hidden: true }, '0'));
    document.body.append(shade, drawer, fab);
    badge();
    let lastFocus = null;
    const close = () => {
      drawer.classList.remove('is-open'); drawer.inert = true; shade.classList.remove('is-on');
      setTimeout(() => { if (!drawer.classList.contains('is-open')) shade.hidden = true; }, 350);
      document.documentElement.classList.remove('lock'); lastFocus?.focus();
    };
    openDrawer = () => {
      lastFocus = document.activeElement;
      body.replaceChildren(h('p', { class: 'muted' }, 'Cargando tu carrito…')); renderCart(body, true);
      shade.hidden = false; drawer.inert = false;
      requestAnimationFrame(() => { drawer.classList.add('is-open'); shade.classList.add('is-on'); });
      document.documentElement.classList.add('lock'); closeBtn.focus();
    };
    fab.addEventListener('click', openDrawer); closeBtn.addEventListener('click', close); shade.addEventListener('click', close);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && drawer.classList.contains('is-open')) close(); });
    $$('.cartbtn').forEach(a => a.addEventListener('click', e => { e.preventDefault(); openDrawer(); }));
  }
  document.addEventListener('kb:added', () => openDrawer());

  // ---------- Suscripción a novedades ----------
  const news = $('[data-news]');
  if (news) news.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('[data-news-msg]', news), input = $('input', news), btn = $('button', news);
    if (!/^\S+@\S+\.\S+$/.test(input.value.trim())) { msg.textContent = 'Escribe un email válido.'; input.focus(); return; }
    btn.disabled = true;
    try { const d = await api('/api/suscribir', { email: input.value.trim() }); msg.textContent = d.ok ? '¡Listo! Te avisaremos de lo nuevo.' : (d.error || 'No pudimos suscribirte.'); if (d.ok) input.value = ''; }
    catch { msg.textContent = 'Se cayó la conexión. Intenta de nuevo.'; }
    btn.disabled = false;
  });

  // ---------- Checkout ----------
  const co = $('[data-checkout]');
  if (co) {
    const summary = $('[data-summary]'), err = $('[data-error]'), submit = $('[data-submit]');
    let coupon = '';
    const refresh = async () => {
      const items = cart.get();
      if (!items.length) { location.href = '/carrito'; return; }
      let pay = $('input[name=payment_id]:checked', co);
      let d = await api('/api/carrito', { items, coupon, payment_id: pay?.value });
      // Métodos con pedido mínimo (p. ej. Zelle desde $10): se bloquean si el pedido no llega.
      const radios = $$('input[name=payment_id]', co);
      radios.forEach(r => { r.disabled = +r.dataset.min > d.base; });
      if (pay && pay.disabled) { pay = radios.find(r => !r.disabled); if (pay) { pay.checked = true; d = await api('/api/carrito', { items, coupon, payment_id: pay.value }); } }
      $$('[data-pay-info]', co).forEach(el => { el.hidden = !pay || el.dataset.payInfo !== pay.value; });
      const holder = $('[data-holder-field]', co), needs = !!pay && pay.dataset.holder === '1';
      holder.hidden = !needs; $('input', holder).disabled = !needs; $('input', holder).required = needs;
      const lines = d.lines.filter(l => l.available);
      const msg = $('[data-coupon-msg]');
      msg.textContent = d.coupon ? `Cupón ${d.coupon.code} aplicado.` : (d.couponInvalid ? 'Ese cupón no existe o ya venció.' : '');
      const row = (a, b, cls) => h('tr', { class: cls || null }, h('td', {}, a), h('td', {}, b));
      summary.replaceChildren(h('table', { class: 'sum' },
        ...lines.map(l => row(`${l.qty} × ${l.name}${l.variant ? ' (' + l.variant + ')' : ''}`, usd(l.price * l.qty))),
        row('Subtotal', usd(d.subtotal), 'sum__line'),
        d.couponDiscount ? row('Cupón ' + d.coupon.code, '−' + usd(d.couponDiscount)) : null,
        d.paymentDiscount ? row('Descuento por método de pago', '−' + usd(d.paymentDiscount)) : null,
        d.paymentFee ? row('Comisión del método de pago', '+' + usd(d.paymentFee)) : null,
        row('Envío', $('[data-ship-method]').value),
        d.rate ? row('Tasa del dólar', bs(100, d.rate)) : null,
        row('Total', usd(d.total), 'sum__total'),
        d.rate ? row('Total (Bs)', bs(d.total, d.rate), 'sum__bs') : null));
      if (d.lines.some(l => !l.available || l.wanted > l.qty)) {
        err.hidden = false; err.replaceChildren('El inventario cambió mientras comprabas. ', h('a', { href: '/carrito' }, 'Revisa tu carrito'), ' antes de continuar.');
      }
    };
    const shipSel = $('[data-ship-method]'), national = $('[data-national]');
    const syncShip = () => { const on = /env[ií]o/i.test(shipSel.value); national.hidden = !on; $$('input,select', national).forEach(el => { el.disabled = !on; }); refresh(); };
    shipSel.addEventListener('change', syncShip);
    $$('input[name=payment_id]', co).forEach(r => r.addEventListener('change', refresh));
    $('[data-apply-coupon]').addEventListener('click', () => { coupon = $('#coupon').value.trim(); refresh(); });
    co.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      const bad = $$('[required]', co).find(el => !el.disabled && !el.value.trim());
      if (bad) { bad.focus(); err.hidden = false; err.textContent = 'Completa los campos obligatorios para continuar.'; return; }
      const fd = new FormData(co);
      fd.set('coupon', coupon); fd.set('items', JSON.stringify(cart.get()));
      submit.disabled = true; submit.textContent = 'Registrando tu pedido…';
      try {
        const r = await fetch('/api/pedido', { method: 'POST', body: fd });
        const d = await r.json();
        if (d.ok) { cart.set([]); location.href = d.url; return; }
        err.hidden = false; err.textContent = d.error || 'No pudimos registrar tu pedido.';
      } catch { err.hidden = false; err.textContent = 'Se cayó la conexión. Revisa tu internet e intenta de nuevo.'; }
      submit.disabled = false; submit.textContent = 'Realizar el pedido';
    });
    syncShip();
  }
})();
