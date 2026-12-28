const router = require('express').Router();
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');
const { nombreMes, esMensualidad, situacion } = require('../pagos/mensualidad');
const push = require('../push');

// Un padre avisa que ya pagó una mensualidad vencida que sigue sin registrarse, o que la acaba de transferir.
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

// POST /api/avisos-pago — «ya pagué»: solo de un hijo suyo, de un mes vencido y sin cobro registrado.
// Con { forma: 'transferencia' } también se puede antes de que venza, hasta la del mes que sigue
router.post('/', auth, allow('responsable'), async (req, res) => {
  const { num_control_alumno, mes, anio } = req.body;
  const forma = req.body.forma === 'transferencia' ? 'transferencia' : null;
  if (!esMensualidad(req.body)) return res.status(400).json({ error: 'Falta indicar la mensualidad' });
  try {
    const s = await situacion(pool, req.body, req.user.id_responsable);
    if (!s) return res.status(404).json({ error: 'Alumno no encontrado' });
    if (s.pagada) return res.status(409).json({ error: 'La escuela ya registró ese pago' });
    if (!s.vencida && !(forma && s.se_puede)) return res.status(400).json({ error: 'Esa mensualidad todavía no vence' });

    // Tocar dos veces no duplica; si el maestro lo había descartado, vuelve a aparecerle
    const { rows: [aviso] } = await pool.query(
      `INSERT INTO avisos_pago AS v (num_control_alumno, mes, anio, forma) VALUES ($1,$2,$3,$4)
       ON CONFLICT (num_control_alumno, anio, mes) DO UPDATE
         SET creado_en = CASE WHEN v.descartado_en IS NULL THEN v.creado_en ELSE now() END, descartado_en = NULL,
             forma = COALESCE(EXCLUDED.forma, v.forma)
       RETURNING *`,
      [num_control_alumno, mes, anio, forma]
    );
    res.status(201).json(aviso);
    push.luego('SELECT 1 FROM avisos_pago WHERE id_aviso = $1 AND descartado_en IS NULL', [aviso.id_aviso], () => push.aMaestros({
      titulo: `${s.nombre.split(' ')[0]}: ${forma ? 'ya transfirieron' : 'ya pagaron'} ${nombreMes(mes, anio)}`,
      texto: 'Lo avisó su familia. Revísalo y registra el cobro.', etiqueta: `aviso-${aviso.id_aviso}`
    }));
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
    if (rows[0].descartado_en) push.luego(
      `SELECT a.num_control_responsable, split_part(a.nombre,' ',1) AS nombre, v.mes, v.anio
       FROM avisos_pago v JOIN alumnos a ON a.num_control = v.num_control_alumno WHERE v.id_aviso = $1 AND v.descartado_en IS NOT NULL`,
      [req.params.id],
      (x) => push.aFamilia(x.num_control_responsable, { titulo: `No encontramos el pago de ${nombreMes(x.mes, x.anio)}`, texto: `Es la mensualidad de ${x.nombre}. Si ya la pagaste, avísanos otra vez o escríbenos.`, etiqueta: `aviso-${req.params.id}` })
    );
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
