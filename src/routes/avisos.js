const router = require('express').Router();
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');

// Un padre avisa que ya pagó una mensualidad vencida que sigue sin registrarse.
// El aviso no mueve dinero: deja de mostrarse solo, cuando el maestro registra el cobro.

// GET /api/avisos-pago — la escuela ve los que faltan por revisar; un padre, los de sus hijos
router.get('/', auth, allow('admin','responsable'), async (req, res) => {
  try {
    const esResponsable = req.user.rol === 'responsable';
    const { rows } = await pool.query(
      `SELECT v.* FROM avisos_pago v JOIN alumnos a ON a.num_control = v.num_control_alumno
       WHERE ${esResponsable ? 'a.num_control_responsable = $1' : 'v.descartado_en IS NULL'}
       ORDER BY v.creado_en`,
      esResponsable ? [req.user.id_responsable] : []
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener los avisos' });
  }
});

// POST /api/avisos-pago — «ya pagué»: solo de un hijo suyo, de un mes vencido y sin cobro registrado
router.post('/', auth, allow('responsable'), async (req, res) => {
  const { num_control_alumno, mes, anio } = req.body;
  if (typeof num_control_alumno !== 'string' || !Number.isInteger(mes) || mes < 1 || mes > 12 ||
      !Number.isInteger(anio) || anio < 2026 || anio > 2100)
    return res.status(400).json({ error: 'Falta indicar la mensualidad' });
  try {
    const { rows } = await pool.query(
      `SELECT make_date($3::int, $2::int, CASE WHEN a.dia_pago = 15 THEN 15 ELSE 1 END)
                < (now() AT TIME ZONE 'America/Mexico_City')::date AS vencida,
              EXISTS (SELECT 1 FROM pagos p JOIN mensualidades m ON m.id_pago = p.id_pago
                      WHERE m.mes_correspondiente = ($2::int)::text AND m.anio = $3::int
                        AND (p.num_control_alumno = a.num_control
                             OR (p.num_control_alumno IS NULL AND p.num_control_responsable = a.num_control_responsable))) AS pagada
       FROM alumnos a WHERE a.num_control = $1 AND a.num_control_responsable = $4`,
      [num_control_alumno, mes, anio, req.user.id_responsable]
    );
    if (!rows.length) return res.status(404).json({ error: 'Alumno no encontrado' });
    if (rows[0].pagada) return res.status(409).json({ error: 'La escuela ya registró ese pago' });
    if (!rows[0].vencida) return res.status(400).json({ error: 'Esa mensualidad todavía no vence' });

    // Tocar dos veces no duplica; si el maestro lo había descartado, vuelve a aparecerle
    const { rows: [aviso] } = await pool.query(
      `INSERT INTO avisos_pago AS v (num_control_alumno, mes, anio) VALUES ($1,$2,$3)
       ON CONFLICT (num_control_alumno, anio, mes) DO UPDATE
         SET creado_en = CASE WHEN v.descartado_en IS NULL THEN v.creado_en ELSE now() END, descartado_en = NULL
       RETURNING *`,
      [num_control_alumno, mes, anio]
    );
    res.status(201).json(aviso);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al enviar el aviso' });
  }
});

// PUT /api/avisos-pago/:id/descartar — el maestro no encontró el pago ({ descartado: false } lo deshace)
router.put('/:id(\\d+)/descartar', auth, allow('admin'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE avisos_pago SET descartado_en = CASE WHEN $1::boolean THEN now() END WHERE id_aviso = $2 RETURNING *`,
      [req.body?.descartado !== false, req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Ese aviso ya no existe' });
    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al actualizar el aviso' });
  }
});

// DELETE /api/avisos-pago/:id — el padre retira su aviso mientras la escuela no lo haya descartado
router.delete('/:id(\\d+)', auth, allow('responsable'), async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      `DELETE FROM avisos_pago v USING alumnos a
       WHERE v.id_aviso = $1 AND a.num_control = v.num_control_alumno
         AND a.num_control_responsable = $2 AND v.descartado_en IS NULL`,
      [req.params.id, req.user.id_responsable]
    );
    if (!rowCount) return res.status(404).json({ error: 'Ese aviso ya no se puede retirar' });
    res.json({ mensaje: 'Aviso retirado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al retirar el aviso' });
  }
});

module.exports = router;
