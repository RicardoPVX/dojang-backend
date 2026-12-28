const router = require('express').Router();
const crypto = require('crypto');
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const { telefono10 } = require('../middleware/cuentas');
const mp = require('../pagos/mercadopago');
const { aplicar, ponerAlDia } = require('../pagos/compras');
const { nombreMes, esMensualidad, situacion } = require('../pagos/mensualidad');

const SITIO = (process.env.FRONTEND_URL || 'https://dojang-tm69.vercel.app').replace(/\/+$/, '');
const MENSUALIDAD = 500;   // mientras el maestro no indique otra en su panel

// ── Cómo se puede pagar ───────────────────────────────────────

const CLAVES = ['mensualidad', 'transf_banco', 'transf_titular', 'transf_clabe', 'transf_celular', 'escuela_whatsapp'];

async function opciones() {
  const { rows } = await pool.query('SELECT clave, valor FROM ajustes WHERE clave = ANY($1)', [CLAVES]);
  const a = Object.fromEntries(rows.map(r => [r.clave, r.valor]));
  return {
    mensualidad: parseInt(a.mensualidad) || MENSUALIDAD,
    transferencia: a.transf_clabe || a.transf_celular
      ? { banco: a.transf_banco || null, titular: a.transf_titular || null, clabe: a.transf_clabe || null, celular: a.transf_celular || null }
      : null,
    whatsapp: a.escuela_whatsapp || null,
    en_linea: mp.encendido()
  };
}

// Los 18 dígitos traen uno de control: detecta casi cualquier error de dedo antes de que alguien mande dinero
function clabeValida(c) {
  if (!/^\d{18}$/.test(c)) return false;
  const suma = [...c.slice(0, 17)].reduce((t, d, i) => t + (d * [3, 7, 1][i % 3]) % 10, 0);
  return (10 - suma % 10) % 10 === +c[17];
}

// GET /api/cobros/opciones
router.get('/opciones', auth, async (req, res) => {
  try {
    res.json(await opciones());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener las formas de pago' });
  }
});

// PUT /api/cobros/opciones — el maestro escribe a dónde le transfieren
// Body: { mensualidad, banco, titular, clabe, celular, whatsapp }
router.put('/opciones', auth, allow('admin'), async (req, res) => {
  const texto = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const b = req.body, mensualidad = Number(b.mensualidad);
  const v = {
    mensualidad: String(mensualidad), transf_banco: texto(b.banco), transf_titular: texto(b.titular),
    transf_clabe: String(b.clabe ?? '').replace(/\D/g, ''), transf_celular: telefono10(b.celular), escuela_whatsapp: telefono10(b.whatsapp)
  };
  const mal = (campo, error) => res.status(400).json({ codigo: campo, error });
  if (!Number.isInteger(mensualidad) || mensualidad < 1 || mensualidad > 99999) return mal('mensualidad', 'Escribe la mensualidad en pesos, sin centavos.');
  if (texto(b.clabe) && !clabeValida(v.transf_clabe)) return mal('clabe', 'Revisa la CLABE: son 18 números y alguno no coincide.');
  if (texto(b.celular) && !v.transf_celular) return mal('celular', 'El celular debe tener 10 números.');
  if (texto(b.whatsapp) && !v.escuela_whatsapp) return mal('whatsapp', 'El WhatsApp debe tener 10 números.');
  if ((v.transf_clabe || v.transf_celular) && !v.transf_titular) return mal('titular', 'Escribe a nombre de quién está la cuenta: así los papás saben que van bien.');
  if (v.transf_banco.length > 60 || v.transf_titular.length > 100) return mal('titular', 'Ese texto es muy largo.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [clave, valor] of Object.entries(v)) {
      if (!valor) await client.query('DELETE FROM ajustes WHERE clave = $1', [clave]);
      else await client.query(
        `INSERT INTO ajustes (clave, valor) VALUES ($1,$2)
         ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = now()`, [clave, valor]
      );
    }
    await client.query('COMMIT');
    res.json(await opciones());
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ error: 'Error al guardar las formas de pago' });
  } finally {
    client.release();
  }
});

// ── Compras ───────────────────────────────────────────────────

// El padre ve las suyas; el maestro, las que ya se pagaron, las que van en camino y las que debe revisar
async function lista(user) {
  const esResponsable = user.rol === 'responsable';
  const { rows } = await pool.query(
    `SELECT c.id_cobro, c.referencia, c.monto, c.estado, c.forma, c.ficha_url, c.ficha_vence, c.creado_en, c.pagado_en,
            ${esResponsable ? '' : `c.num_control_responsable, r.nombre AS responsable_nombre, c.id_pago_mp,
            CASE WHEN c.visto_en IS NULL THEN c.revisar END AS revisar,`}
            COALESCE((SELECT json_agg(json_build_object('num_control_alumno', m.num_control_alumno, 'mes', m.mes, 'anio', m.anio, 'id_pago', m.id_pago)
                                      ORDER BY m.anio, m.mes, m.num_control_alumno)
                      FROM cobros_en_linea_meses m WHERE m.id_cobro = c.id_cobro), '[]') AS meses
     FROM cobros_en_linea c JOIN responsables r ON r.num_control = c.num_control_responsable
     WHERE c.creado_en > now() - interval '60 days'
       AND ${esResponsable ? 'c.num_control_responsable = $1' : "(c.estado IN ('pagado','pendiente') OR (c.revisar IS NOT NULL AND c.visto_en IS NULL))"}
     ORDER BY c.creado_en DESC LIMIT 100`,
    esResponsable ? [user.id_responsable] : []
  );
  return rows;
}

// GET /api/cobros
router.get('/', auth, allow('admin','responsable'), async (req, res) => {
  try {
    res.json(await lista(req.user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener los pagos en línea' });
  }
});

// POST /api/cobros — el padre elige qué mensualidades pagar y se le manda a la página de Mercado Pago
// Body: { meses: [{ num_control_alumno, mes, anio }] }. El monto lo pone el servidor
router.post('/', auth, allow('responsable'), async (req, res) => {
  if (!mp.encendido()) return res.status(503).json({ error: 'Por ahora no se puede pagar en línea' });
  const meses = req.body.meses;
  const clave = (m) => `${m.num_control_alumno}:${m.mes}:${m.anio}`;
  if (!Array.isArray(meses) || !meses.length || meses.length > 12 || !meses.every(esMensualidad) || new Set(meses.map(clave)).size !== meses.length)
    return res.status(400).json({ error: 'Elige qué mensualidades vas a pagar' });

  let id_cobro;
  try {
    for (const m of meses) {
      const s = await situacion(pool, m, req.user.id_responsable);
      if (!s) return res.status(404).json({ error: 'Alumno no encontrado' });
      if (s.pagada) return res.status(409).json({ codigo: 'pagada', error: `${nombreMes(m.mes, m.anio)} ya está pagado` });
      if (!s.se_puede) return res.status(400).json({ error: `Todavía no se puede pagar ${nombreMes(m.mes, m.anio)}` });
    }
    const { rows: [{ n }] } = await pool.query(
      "SELECT count(*)::int AS n FROM cobros_en_linea WHERE num_control_responsable = $1 AND creado_en > now() - interval '1 hour'", [req.user.id_responsable]
    );
    if (n >= 15) return res.status(429).json({ error: 'Abriste el pago muchas veces. Espera un rato e intenta de nuevo.' });

    const { mensualidad } = await opciones();
    const referencia = 'mens-' + crypto.randomBytes(18).toString('hex');
    const { rows } = await pool.query(
      `WITH c AS (INSERT INTO cobros_en_linea (referencia, num_control_responsable, monto) VALUES ($1,$2,$3) RETURNING id_cobro)
       INSERT INTO cobros_en_linea_meses (id_cobro, num_control_alumno, mes, anio)
       SELECT c.id_cobro, x.num_control_alumno, x.mes, x.anio
       FROM c, json_to_recordset($4::json) AS x(num_control_alumno varchar, mes int, anio int) RETURNING id_cobro`,
      [referencia, req.user.id_responsable, mensualidad * meses.length, JSON.stringify(meses)]
    );
    id_cobro = rows[0].id_cobro;

    // A Mercado Pago solo se le dice qué mes es: el nombre del niño no hace falta
    const porMes = new Map();
    meses.forEach(m => { const t = 'Mensualidad ' + nombreMes(m.mes, m.anio); porMes.set(t, (porMes.get(t) || 0) + 1); });
    const { url } = await mp.crearCompra({
      referencia, sitio: SITIO,
      conceptos: [...porMes].map(([titulo, cantidad]) => ({ titulo, cantidad, precio: mensualidad })),
      avisarA: process.env.RENDER_EXTERNAL_URL && process.env.RENDER_EXTERNAL_URL + '/api/cobros/aviso'
    });
    res.status(201).json({ url, referencia });
  } catch (err) {
    console.error(err.message);
    if (id_cobro) await pool.query("UPDATE cobros_en_linea SET estado = 'vencido' WHERE id_cobro = $1 AND estado = 'iniciado'", [id_cobro]).catch(() => {});
    res.status(502).json({ error: 'No se pudo abrir el pago. Intenta de nuevo en un momento.' });
  }
});

// POST /api/cobros/revisar — pregunta cómo van las compras sin terminar
// Body opcional al volver de Mercado Pago: { referencia, id_pago }
router.post('/revisar', auth, allow('admin','responsable'), async (req, res) => {
  const { referencia, id_pago } = req.body;
  try {
    const cambios = await ponerAlDia({
      id_responsable: req.user.rol === 'responsable' ? req.user.id_responsable : null,
      referencia: typeof referencia === 'string' ? referencia : null,
      id_pago: /^\d{1,20}$/.test(id_pago || '') ? id_pago : null
    });
    res.json({ cambios, cobros: await lista(req.user) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al revisar los pagos en línea' });
  }
});

// PUT /api/cobros/:id/visto — el maestro ya atendió lo que había que revisar ({ visto: false } lo deshace)
router.put('/:id(\\d+)/visto', auth, allow('admin'), async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      'UPDATE cobros_en_linea SET visto_en = CASE WHEN $1::boolean THEN now() END WHERE id_cobro = $2 AND revisar IS NOT NULL',
      [req.body?.visto !== false, req.params.id]
    );
    if (!rowCount) return res.status(404).json({ error: 'No encontrado' });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al actualizar' });
  }
});

// ── El aviso de Mercado Pago ──────────────────────────────────

const avisoLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: 'Demasiados avisos' });

// POST /api/cobros/aviso — sin sesión: solo dice «cambió el pago tal». Nunca se le cree al aviso:
// el pago se consulta en Mercado Pago con la llave de la escuela
router.post('/aviso', avisoLimiter, async (req, res) => {
  res.locals.cuentaIntento = true;
  const id = String(req.query['data.id'] ?? req.body?.data?.id ?? req.query.id ?? '');
  const tipo = req.query.type ?? req.body?.type ?? req.query.topic;
  if (!mp.encendido() || tipo !== 'payment' || !/^\d{1,20}$/.test(id)) return res.sendStatus(200);
  if (!mp.firmaValida({ firma: req.headers['x-signature'], idSolicitud: req.headers['x-request-id'], idDato: id }))
    return res.status(401).json({ error: 'Firma inválida' });
  try {
    const pago = await mp.leerPago(id);
    const { rows } = await pool.query('SELECT id_cobro FROM cobros_en_linea WHERE referencia = $1', [String(pago.external_reference || '')]);
    if (rows.length) await aplicar(rows[0].id_cobro, pago);
    res.sendStatus(200);
  } catch (err) {
    if (err.status === 404) return res.sendStatus(200);   // el botón «probar» de su panel manda un pago que no existe
    console.error('Aviso de Mercado Pago sin procesar:', err.message);
    res.sendStatus(500);   // lo vuelve a mandar más tarde
  }
});

module.exports = router;
