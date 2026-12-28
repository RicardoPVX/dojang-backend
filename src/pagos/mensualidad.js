// Reglas de una mensualidad que comparten «ya pagué» y los pagos en línea

const HOY = "(now() AT TIME ZONE 'America/Mexico_City')::date";
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
const nombreMes = (mes, anio) => `${MESES[mes - 1]} ${anio}`;

const esMensualidad = (x) => !!x && typeof x.num_control_alumno === 'string' &&
  Number.isInteger(x.mes) && x.mes >= 1 && x.mes <= 12 && Number.isInteger(x.anio) && x.anio >= 2026 && x.anio <= 2100;

// De un hijo de ese padre: si ya venció, si ya se puede pagar (hasta la del mes que sigue) y si está cobrada
async function situacion(db, { num_control_alumno, mes, anio }, id_responsable) {
  const { rows } = await db.query(
    `SELECT a.nombre,
            make_date($3::int, $2::int, CASE WHEN a.dia_pago = 15 THEN 15 ELSE 1 END) < ${HOY} AS vencida,
            make_date($3::int, $2::int, 1) <= date_trunc('month', ${HOY}) + interval '1 month' AS se_puede,
            EXISTS (SELECT 1 FROM pagos p JOIN mensualidades m ON m.id_pago = p.id_pago
                    WHERE m.mes_correspondiente = ($2::int)::text AND m.anio = $3::int
                      AND (p.num_control_alumno = a.num_control
                           OR (p.num_control_alumno IS NULL AND p.num_control_responsable = a.num_control_responsable))) AS pagada
     FROM alumnos a WHERE a.num_control = $1 AND a.num_control_responsable = $4`,
    [num_control_alumno, mes, anio, id_responsable]
  );
  return rows[0];
}

// Registra una mensualidad que llegó pagada en línea. Usa el mismo candado que el panel del maestro,
// así que se cobra una sola vez aunque él la esté registrando en ese momento. Regresa null si ya estaba cobrada.
async function cobrarEnLinea(client, { num_control_alumno, mes, anio, monto, cuando, nota }) {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${num_control_alumno}:${mes}:${anio}`]);
  const { rows: ya } = await client.query(
    `SELECT 1 FROM pagos p JOIN mensualidades m ON m.id_pago = p.id_pago
     WHERE p.num_control_alumno = $1 AND m.mes_correspondiente = $2 AND m.anio = $3 LIMIT 1`,
    [num_control_alumno, String(mes), anio]
  );
  if (ya.length) return null;
  const { rows: [pago] } = await client.query(
    `INSERT INTO pagos (monto_total, monto_abonado, fecha_pago, metodo_pago, tipo_pago, estado_pago,
                        num_control_responsable, num_cuotas, cuotas_pagadas, notas, num_control_alumno)
     SELECT $2, $2, ($3::timestamptz AT TIME ZONE 'America/Mexico_City')::date, 'En línea', 'Mensualidad', 'Liquidado',
            a.num_control_responsable, 1, 1, $4, a.num_control
     FROM alumnos a WHERE a.num_control = $1 RETURNING id_pago`,
    [num_control_alumno, monto, cuando, nota]
  );
  await client.query('INSERT INTO mensualidades (id_pago, mes_correspondiente, anio) VALUES ($1,$2,$3)', [pago.id_pago, String(mes), anio]);
  await client.query(
    `INSERT INTO movimientos_pago (id_pago, num_control_alumno, tipo, monto, concepto, usuario)
     VALUES ($1,$2,'cobro',$3,$4,'Mercado Pago')`,
    [pago.id_pago, num_control_alumno, monto, `Mensualidad ${mes}/${anio}`]
  );
  return pago.id_pago;
}

module.exports = { HOY, nombreMes, esMensualidad, situacion, cobrarEnLinea };
