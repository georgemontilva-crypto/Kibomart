# Kibomart

Tienda online de Kibomart: catálogo con varias fotos y opciones por producto, inventario que se descuenta solo, precios en dólares y bolívares, banner deslizante, reseñas de Google, blog y panel de administración.

## Correr en local

```bash
npm install
ADMIN_PASSWORD=tu-clave npm start   # http://localhost:3000  ·  panel en /admin
```

La primera vez se cargan los 194 productos de `seed/products.json` con sus fotos.

## Railway

1. Crear el servicio desde este repositorio (comando de inicio: `npm start`).
2. Agregar un **volumen** montado en `/data`. Ahí viven la base de datos, las fotos y los comprobantes.
3. Variables:

| Variable | Para qué |
| --- | --- |
| `DATA_DIR` | `/data` (la ruta del volumen) |
| `ADMIN_PASSWORD` | Contraseña del panel `/admin`. Sin ella se genera una temporal que sale en los logs |
| `SESSION_SECRET` | Opcional. Texto largo al azar para firmar la sesión del panel |
| `GOOGLE_PLACES_API_KEY` | Opcional. Clave de Places API para traer las reseñas de Google (también se puede poner en Ajustes) |

## Cómo funciona el inventario

- Cada opción de un producto (modelo, personaje, talla) tiene sus **unidades**. Al registrarse un pedido se descuentan; en 0 pasa a «Agotado» sola.
- Cuando quedan pocas (por defecto 1) la tienda muestra «¡Última unidad!» y el panel lo avisa en Inicio.
- Cancelar un pedido devuelve sus unidades al inventario.
- Unidades vacías = sin conteo: el estado disponible/agotado se marca a mano. Así vienen los productos importados hasta que se carguen las cantidades en **Inventario**.

## Estructura

- `server.js` — rutas de la tienda y API del carrito/pedidos
- `src/db.js` — esquema SQLite y datos iniciales
- `src/store.js` — catálogo, stock, tasa, cupones, reseñas
- `src/admin.js` — panel de administración
- `views/`, `public/` — plantillas EJS, estilos y scripts
