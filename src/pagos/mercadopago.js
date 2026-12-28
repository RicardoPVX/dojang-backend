const crypto = require('crypto');

// Mercado Pago (Checkout Pro) por su API. La tarjeta se escribe en su página: aquí nunca se ve.
// Se enciende al poner MP_ACCESS_TOKEN en el servidor; sin él, el portal no ofrece pagar en línea.
const API = process.env.MP_API_URL || 'https://api.mercadopago.com';   // solo se cambia en pruebas locales
const token = () => (process.env.MP_ACCESS_TOKEN || '').trim();
// Con la llave de prueba nadie paga de verdad: a los padres no se les ofrece
const encendido = () => token() !== '' && (!token().startsWith('TEST-') || !!process.env.MP_PRUEBAS);

async function pedir(ruta, op = {}) {
  const res = await fetch(API + ruta, {
    method: op.method || 'GET',
    headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json', ...op.headers },
    body: op.body ? JSON.stringify(op.body) : undefined,
    signal: AbortSignal.timeout(op.espera || 12000)
  });
  const datos = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(`Mercado Pago respondió ${res.status}: ${datos.message || 'sin detalle'}`);
    e.status = res.status;
    throw e;
  }
  return datos;
}

const HORA = 3600 * 1000;
const fecha = (ms) => new Date(ms).toISOString().replace('Z', '+00:00');

// Abre la compra y regresa la página de Mercado Pago a donde se manda al padre
async function crearCompra({ referencia, conceptos, sitio, avisarA }) {
  const vuelta = `${sitio}/?cobro=${referencia}`;
  const r = await pedir('/checkout/preferences', { method: 'POST', body: {
    items: conceptos.map((c, i) => ({ id: 'mensualidad-' + (i + 1), title: c.titulo, quantity: c.cantidad, unit_price: c.precio, currency_id: 'MXN' })),
    external_reference: referencia,
    back_urls: { success: vuelta, pending: vuelta, failure: vuelta },
    auto_return: 'approved',
    ...(avisarA ? { notification_url: avisarA } : {}),
    statement_descriptor: 'MMW MDK',
    payment_methods: { installments: 1 },
    // El enlace sirve un día; la ficha para pagar en tienda, cuatro
    expires: true,
    expiration_date_from: fecha(Date.now() - HORA),
    expiration_date_to: fecha(Date.now() + 24 * HORA),
    date_of_expiration: fecha(Date.now() + 96 * HORA)
  } });
  if (!/^https?:\/\//.test(r.init_point || '')) throw new Error('Mercado Pago no regresó la página de pago');
  return { url: r.init_point };
}

const leerPago = (id) => pedir('/v1/payments/' + encodeURIComponent(id));

// Todos los intentos de una compra, del más viejo al más nuevo
async function pagosDe(referencia) {
  const q = new URLSearchParams({ external_reference: referencia, sort: 'date_created', criteria: 'asc', range: 'date_created', begin_date: 'NOW-60DAYS', end_date: 'NOW' });
  const r = await pedir('/v1/payments/search?' + q, { espera: 8000 });
  const cuerpo = Array.isArray(r) ? r[0] : r;
  return (cuerpo && cuerpo.results || []).filter(p => p.external_reference === referencia);
}

// x-signature: "ts=…,v1=…" → HMAC-SHA256 de "id:…;request-id:…;ts:…;" con la clave secreta del webhook
function firmaValida({ firma, idSolicitud, idDato }) {
  const secreto = (process.env.MP_WEBHOOK_SECRET || '').trim();
  if (!secreto) return true;   // sin clave el aviso solo es una pista: el pago siempre se consulta en Mercado Pago
  const partes = Object.fromEntries(String(firma || '').split(',').map(p => {
    const i = p.indexOf('=');
    return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).trim()];
  }));
  if (!/^\d+$/.test(partes.ts || '') || !/^[0-9a-f]{64}$/i.test(partes.v1 || '')) return false;
  const texto = [idDato && `id:${idDato}`, idSolicitud && `request-id:${idSolicitud}`, `ts:${partes.ts}`].filter(Boolean).join(';') + ';';
  const buena = crypto.createHmac('sha256', secreto).update(texto).digest();
  return crypto.timingSafeEqual(buena, Buffer.from(partes.v1, 'hex'));
}

module.exports = { encendido, crearCompra, leerPago, pagosDe, firmaValida };
