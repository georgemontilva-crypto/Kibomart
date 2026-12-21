(() => {
  // Confirmaciones antes de eliminar
  document.querySelectorAll('form[data-confirm]').forEach(f => f.addEventListener('submit', e => { if (!confirm(f.dataset.confirm)) e.preventDefault(); }));
  document.querySelectorAll('[data-confirm-btn]').forEach(b => b.addEventListener('click', e => { if (!confirm(b.dataset.confirmBtn)) e.preventDefault(); }));
  // Los botones "Eliminar" no deben exigir los campos obligatorios del formulario
  document.querySelectorAll('button[name=delete]').forEach(b => { b.formNoValidate = true; });
  // Filas de opciones del producto
  const table = document.querySelector('[data-variants]');
  if (table) {
    const body = table.tBodies[0];
    document.querySelector('[data-add-row]').addEventListener('click', () => {
      const row = body.rows[body.rows.length - 1].cloneNode(true);
      row.querySelectorAll('input').forEach(i => { if (i.name !== 'v_price') i.value = ''; });
      row.querySelector('[name=v_stock]').value = '1';
      row.querySelector('select').value = '0';
      body.append(row); row.querySelector('[name=v_name]').focus();
    });
    body.addEventListener('click', e => {
      if (!e.target.matches('[data-del-row]')) return;
      if (body.rows.length === 1) return alert('El producto necesita al menos una opción.');
      e.target.closest('tr').remove();
    });
  }
})();
