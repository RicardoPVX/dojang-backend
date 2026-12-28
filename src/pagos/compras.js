const pool = require('../db/pool');
const mp   = require('./mercadopago');
const { nombreMes, cobrarEnLinea } = require('./mensualidad');
const push = require('../push');

// Qué pasa con una compra cuando Mercado Pago dice algo de ella. La misma noticia puede llegar varias veces,
// en desorden o por dos caminos a la vez (su aviso y nuestra consulta), y el resultado siempre es el mismo.

const EN_CAMINO = new Set(['pending', 'in_process', 'authorized', 'in_mediation']);
const pesos = (n) => '$' + Number(n).toLocaleString('es-MX');

function estadoDe(pago) {
  if (pago.status === 'approved') return 'pagado';
  if (EN_CAMINO.has(pago.status)) return 'pendiente';
  if (pago.status === 'refunded' || pago.status === 'charged_back') return 'devuelto';
  return pago.status_detail === 'expired' ? 'vencido' : 'rechazado';
}

// Decide el cambio sin tocar la base: null cuando no hay nada nuevo
function decidir(compra, pago) {
  const id = String(pago.id), mismo = compra.id_pago_mp === id, nuevo = estadoDe(pago);
  const avisa = (texto, extra) => compra.revisar === texto ? null : { revisar: texto, ...extra };

  if (compra.estado === 'pagado' || compra.estado === 'devuelto') {
    if (!mismo) return nuevo === 'pagado' ? avisa(`Pagaron dos veces la misma compra. Devuelve el cobro ${id} desde Mercado Pago.`) : null;
    if (nuevo === 'devuelto' && compra.estado !== 'devuelto')
      return avisa(`Mercado Pago regresó el dinero del cobro ${id}. Si no fuiste tú, revísalo ahí. El pago sigue registrado.`, { estado: 'devuelto' });
    if (pago.status === 'in_mediation') return avisa(`Hay una aclaración abierta por el cobro ${id}. Contéstala en Mercado Pago.`);
    return null;
  }

  const datos = { id_pago_mp: id, forma: String(pago.payment_type_id || '').slice(0, 40) || null };
  if (nuevo === 'pagado') {
    const completo = pago.currency_id === 'MXN' && Number(pago.transaction_amount) + 0.005 >= Number(compra.monto);
    return completo ? { estado: 'pagado', registrar: true, ...datos }
      : { estado: 'pagado', ...datos, revisar: `Llegaron ${pesos(pago.transaction_amount)} ${pago.currency_id} y eran ${pesos(compra.monto)}. No se registró: revisa el cobro ${id} en Mercado Pago.` };
  }
  // Una tarjeta rechazada no borra la ficha que ya se había generado para pagar en tienda
  if (nuevo !== 'pendiente' && compra.estado === 'pendiente' && !mismo) return null;
  if (compra.estado === nuevo && mismo) return null;
  if (nuevo !== 'pendiente') return { estado: nuevo, ...datos };
  const ficha = pago.transaction_details?.external_resource_url;
  return { estado: 'pendiente', ...datos, ficha_url: /^https:\/\//.test(ficha || '') ? ficha : null, ficha_vence: pago.date_of_expiration || null };
}

async function aplicar(id_cobro, pago) {
  // Un pago hecho con tarjetas de prueba nunca cuenta como dinero
  if (pago.live_mode === false && !process.env.MP_PRUEBAS) return false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [compra] } = await client.query('SELECT * FROM cobros_en_linea WHERE id_cobro = $1 FOR UPDATE', [id_cobro]);
    const cambio = compra && decidir(compra, pago);
    if (!cambio) { await client.query('ROLLBACK'); return false; }

    if (cambio.registrar) {
      // Siempre en el mismo orden, para que dos compras cruzadas no se esperen entre sí
      const { rows: meses } = await client.query(
        `SELECT m.*, a.nombre FROM cobros_en_linea_meses m JOIN alumnos a ON a.num_control = m.num_control_alumno
         WHERE m.id_cobro = $1 ORDER BY m.num_control_alumno, m.anio, m.mes`, [id_cobro]
      );
      const { rows: [{ total }] } = await client.query('SELECT count(*)::int AS total FROM cobros_en_linea_meses WHERE id_cobro = $1', [id_cobro]);
      const dobles = [];
      for (const m of meses) {
        const id_pago = await cobrarEnLinea(client, {
          ...m, monto: Number(compra.monto) / total, cuando: pago.date_approved || new Date().toISOString(), nota: `Mercado Pago ${pago.id}`
        });
        if (id_pago) await client.query(
          'UPDATE cobros_en_linea_meses SET id_pago = $1 WHERE id_cobro = $2 AND num_control_alumno = $3 AND anio = $4 AND mes = $5',
          [id_pago, id_cobro, m.num_control_alumno, m.anio, m.mes]
        );
        else dobles.push(`${nombreMes(m.mes, m.anio)} de ${m.nombre.split(' ')[0]}`);
      }
      if (dobles.length) cambio.revisar = `Ya estaba cobrado ${dobles.join(' y ')}. Devuelve lo que sobra del cobro ${pago.id} desde Mercado Pago.`.slice(0, 300);
    }

    await client.query(
      `UPDATE cobros_en_linea
       SET estado      = COALESCE($2, estado),
           id_pago_mp  = COALESCE($3, id_pago_mp),
           forma       = COALESCE($4, forma),
           ficha_url   = CASE WHEN $2 = 'pendiente' THEN $5 WHEN $2 IS NULL THEN ficha_url END,
           ficha_vence = CASE WHEN $2 = 'pendiente' THEN $6::timestamptz WHEN $2 IS NULL THEN ficha_vence END,
           pagado_en   = CASE WHEN $2 = 'pagado' THEN COALESCE($7::timestamptz, now()) ELSE pagado_en END,
           revisar     = COALESCE($8, revisar),
           visto_en    = CASE WHEN $8::text IS NULL THEN visto_en END
       WHERE id_cobro = $1`,
      [id_cobro, cambio.estado ?? null, cambio.id_pago_mp ?? null, cambio.forma ?? null, cambio.ficha_url ?? null,
       cambio.ficha_vence ?? null, pago.date_approved ?? null, cambio.revisar ?? null]
    );
    await client.query('COMMIT');
    if (cambio.revisar) push.aMaestros({ titulo: 'Revisa un pago en línea', texto: cambio.revisar, etiqueta: `cobro-${id_cobro}` });
    else if (cambio.estado === 'pagado') {
      push.aMaestros({ titulo: `Pago en línea: ${pesos(compra.monto)}`, texto: 'Ya quedó registrado. No tienes que hacer nada.', etiqueta: `cobro-${id_cobro}` });
      push.aFamilia(compra.num_control_responsable, { titulo: 'Recibimos tu pago', texto: `${pesos(compra.monto)}. Ya puedes ver el recibo en el portal.`, etiqueta: 'pago' });
    }
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Le pregunta a Mercado Pago por las compras sin terminar. Los avisos que él manda se pueden perder
// (el servidor gratuito se duerme), así que esto corre cada vez que alguien abre el portal o el panel.
async function ponerAlDia({ id_responsable = null, referencia = null, id_pago = null }) {
  if (!mp.encendido()) return 0;
  // Apartarlas evita que dos pestañas pregunten lo mismo a la vez
  const { rows: compras } = await pool.query(
    `UPDATE cobros_en_linea SET consultado_en = now()
     WHERE id_cobro IN (
       SELECT id_cobro FROM cobros_en_linea
       WHERE ($1::varchar IS NULL OR num_control_responsable = $1)
         AND ($2::varchar IS NULL OR referencia = $2)
         AND (estado IN ('iniciado','pendiente') AND creado_en > now() - interval '15 days'
              OR estado = 'rechazado' AND creado_en > now() - interval '26 hours')
         AND (consultado_en IS NULL OR consultado_en < now() - CASE WHEN $2::varchar IS NULL THEN interval '20 seconds' ELSE interval '1 second' END)
       ORDER BY consultado_en NULLS FIRST, creado_en DESC LIMIT 8 FOR UPDATE SKIP LOCKED)
     RETURNING *, creado_en < now() - interval '25 hours' AS enlace_vencido`,
    [id_responsable, referencia]
  );
  const cambios = await Promise.all(compras.map(async (c) => {
    try {
      const directo = referencia && id_pago ? await mp.leerPago(id_pago).catch(() => null) : null;
      const pagos = directo && directo.external_reference === c.referencia ? [directo] : await mp.pagosDe(c.referencia);
      let cambio = false;
      for (const p of pagos) cambio = await aplicar(c.id_cobro, p) || cambio;
      if (!pagos.length && c.estado === 'iniciado' && c.enlace_vencido)
        await pool.query("UPDATE cobros_en_linea SET estado = 'vencido' WHERE id_cobro = $1 AND estado = 'iniciado'", [c.id_cobro]);
      return cambio;
    } catch (err) {
      console.error('No se pudo revisar la compra', c.id_cobro, err.message);
      return false;
    }
  }));
  return cambios.filter(Boolean).length;
}

module.exports = { aplicar, decidir, ponerAlDia };
