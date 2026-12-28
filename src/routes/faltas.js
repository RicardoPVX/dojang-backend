const router = require('express').Router();
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');
const { puedeTocarAlumno } = require('../middleware/propiedad');
const { HOY } = require('../pagos/mensualidad');
const push = require('../push');

// «Hoy no va a ir»: el padre avisa con un toque y el maestro lo ve antes de la clase.
// No se pregunta el motivo: casi siempre es de salud, y ese dato no hace falta guardarlo.

const COLUMNAS = "f.num_control_alumno, to_char(f.fecha,'YYYY-MM-DD') AS fecha, f.avisado_en";

// GET /api/faltas — de hace un mes en adelante; un padre solo ve las de sus hijos
router.get('/', auth, async (req, res) => {
  try {
    const esResponsable = req.user.rol === 'responsable';
    const { rows } = await pool.query(
      `SELECT ${COLUMNAS} FROM faltas f JOIN alumnos a ON a.num_control = f.num_control_alumno
       WHERE f.fecha >= ${HOY} - 31 ${esResponsable ? 'AND a.num_control_responsable = $1' : ''} ORDER BY f.fecha`,
      esResponsable ? [req.user.id_responsable] : []
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener las faltas' });
  }
});

const fechaValida = (f) => typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f) && !isNaN(Date.parse(f)) && new Date(f).toISOString().startsWith(f);

// POST /api/faltas — Body: { num_control_alumno, fecha }, de hoy a un mes
router.post('/', auth, allow('responsable'), async (req, res) => {
  const { num_control_alumno, fecha } = req.body;
  if (typeof num_control_alumno !== 'string' || !fechaValida(fecha)) return res.status(400).json({ error: 'Falta indicar el día' });
  try {
    if (!(await puedeTocarAlumno(req.user, num_control_alumno))) return res.status(404).json({ error: 'Alumno no encontrado' });
    const { rows } = await pool.query(
      `INSERT INTO faltas AS f (num_control_alumno, fecha)
       SELECT $1, $2::date WHERE $2::date BETWEEN ${HOY} AND ${HOY} + 31
       ON CONFLICT (num_control_alumno, fecha) DO UPDATE SET fecha = EXCLUDED.fecha
       RETURNING ${COLUMNAS}`, [num_control_alumno, fecha]
    );
    if (!rows.length) return res.status(400).json({ error: 'Solo se puede avisar de hoy a un mes' });
    res.status(201).json(rows[0]);
    push.luego(
      `SELECT split_part(a.nombre,' ',1) AS nombre, f.fecha = ${HOY} AS hoy, f.fecha = ${HOY} + 1 AS manana, to_char(f.fecha,'DD/MM') AS dia
       FROM faltas f JOIN alumnos a ON a.num_control = f.num_control_alumno WHERE f.num_control_alumno = $1 AND f.fecha = $2`,
      [num_control_alumno, fecha],
      (x) => push.aMaestros({ titulo: `${x.nombre} no va a ir ${x.hoy ? 'hoy' : x.manana ? 'mañana' : 'el ' + x.dia}`, texto: 'Lo avisó su familia desde el portal.', etiqueta: `falta-${num_control_alumno}` })
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al enviar el aviso' });
  }
});

// DELETE /api/faltas/:alumno/:fecha — siempre sí va a ir
router.delete('/:alumno/:fecha', auth, allow('responsable'), async (req, res) => {
  if (!fechaValida(req.params.fecha)) return res.status(400).json({ error: 'Falta indicar el día' });
  try {
    if (!(await puedeTocarAlumno(req.user, req.params.alumno))) return res.status(404).json({ error: 'Alumno no encontrado' });
    await pool.query('DELETE FROM faltas WHERE num_control_alumno = $1 AND fecha = $2', [req.params.alumno, req.params.fecha]);
    res.json({ mensaje: 'Aviso retirado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al retirar el aviso' });
  }
});

module.exports = router;
