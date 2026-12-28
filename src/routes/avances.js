const router = require('express').Router();
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');
const { HOY } = require('../pagos/mensualidad');
const push = require('../push');

// GET /api/avances?alumno=NUM_CONTROL
router.get('/', auth, async (req, res) => {
  try {
    let query, params = [];

    if (req.query.alumno && req.user.rol === 'responsable') {
      // Un responsable solo puede filtrar entre sus propios alumnos
      query = `
        SELECT av.*, i.nombre AS instructor_nombre, a.nombre AS alumno_nombre
        FROM avances av
        JOIN instructores i ON i.id_instructor = av.id_instructor
        JOIN alumnos a ON a.num_control = av.num_control_alumno
        WHERE av.num_control_alumno = $1 AND a.num_control_responsable = $2
        ORDER BY av.fecha DESC, av.id_avance DESC`;
      params = [req.query.alumno, req.user.id_responsable];
    } else if (req.query.alumno) {
      // Filtrar por alumno específico
      query = `
        SELECT av.*, i.nombre AS instructor_nombre, a.nombre AS alumno_nombre
        FROM avances av
        JOIN instructores i ON i.id_instructor = av.id_instructor
        JOIN alumnos a ON a.num_control = av.num_control_alumno
        WHERE av.num_control_alumno = $1
        ORDER BY av.fecha DESC, av.id_avance DESC`;
      params = [req.query.alumno];
    } else if (req.user.rol === 'responsable') {
      query = `
        SELECT av.*, i.nombre AS instructor_nombre, a.nombre AS alumno_nombre
        FROM avances av
        JOIN instructores i ON i.id_instructor = av.id_instructor
        JOIN alumnos a ON a.num_control = av.num_control_alumno
        WHERE a.num_control_responsable = $1
        ORDER BY av.fecha DESC, av.id_avance DESC`;
      params = [req.user.id_responsable];
    } else {
      query = `
        SELECT av.*, i.nombre AS instructor_nombre, a.nombre AS alumno_nombre
        FROM avances av
        JOIN instructores i ON i.id_instructor = av.id_instructor
        JOIN alumnos a ON a.num_control = av.num_control_alumno
        ORDER BY av.fecha DESC, av.id_avance DESC`;
    }

    const { rows } = await pool.query(query, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Error al obtener avances' });
  }
});

// POST /api/avances  — solo instructor o admin
// Lo firma quien inició sesión, si no se indica otro instructor
router.post('/', auth, allow('admin','instructor'), async (req, res) => {
  const { fecha, num_control_alumno, id_instructor } = req.body;
  const observacion = String(req.body.observacion ?? '').trim();
  if (!observacion || !num_control_alumno)
    return res.status(400).json({ error: 'Faltan campos obligatorios' });
  if (observacion.length > 300) return res.status(400).json({ error: 'El recado es muy largo: máximo 300 letras' });

  try {
    const { rows } = await pool.query(
      `INSERT INTO avances (fecha, observacion, num_control_alumno, id_instructor)
       VALUES (COALESCE($1::date, ${HOY}), $2, $3, COALESCE($4::int, (SELECT min(id_instructor) FROM instructores))) RETURNING *`,
      [fecha || null, observacion, num_control_alumno, id_instructor || req.user.id_instructor || null]
    );
    res.status(201).json(rows[0]);
    push.luego(
      `SELECT v.observacion, a.num_control_responsable, split_part(a.nombre,' ',1) AS nombre
       FROM avances v JOIN alumnos a ON a.num_control = v.num_control_alumno WHERE v.id_avance = $1`, [rows[0].id_avance],
      (x) => push.aFamilia(x.num_control_responsable, { titulo: `Recado sobre ${x.nombre}`, texto: x.observacion, etiqueta: `recado-${rows[0].id_avance}` })
    );
  } catch (err) {
    if (err.code === '23503') return res.status(404).json({ error: 'Alumno no encontrado' });
    console.error(err);
    res.status(500).json({ error: 'Error al registrar avance' });
  }
});

// DELETE /api/avances/:id — retirar un recado
router.delete('/:id(\\d+)', auth, allow('admin','instructor'), async (req, res) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM avances WHERE id_avance = $1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Ese recado ya no existe' });
    res.json({ mensaje: 'Recado retirado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al retirar el recado' });
  }
});

module.exports = router;
