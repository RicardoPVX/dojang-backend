const router = require('express').Router();
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');
const { HOY } = require('../pagos/mensualidad');
const push = require('../push');

// Lo que la escuela les dice a todas las familias: «mañana no hay clase», «traigan uniforme»…

const COLUMNAS = `id_aviso, texto, creado_en, to_char(sin_clase_desde,'YYYY-MM-DD') AS sin_clase_desde,
                  to_char(sin_clase_hasta,'YYYY-MM-DD') AS sin_clase_hasta, to_char(vence,'YYYY-MM-DD') AS vence`;

// GET /api/tablon — los que siguen vigentes
router.get('/', auth, async (req, res) => {
  try {
    const { rows } = await pool.query(`SELECT ${COLUMNAS} FROM avisos_escuela WHERE vence >= ${HOY} ORDER BY creado_en DESC`);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener los avisos de la escuela' });
  }
});

const esFecha = (f) => typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f) && !isNaN(Date.parse(f)) && new Date(f).toISOString().startsWith(f);

// POST /api/tablon — Body: { texto, sin_clase_desde, sin_clase_hasta, vence }
// Un aviso de días sin clase se quita solo al terminar el último
router.post('/', auth, allow('admin'), async (req, res) => {
  const texto = String(req.body.texto ?? '').trim();
  const desde = req.body.sin_clase_desde || null, hasta = req.body.sin_clase_hasta || desde, vence = desde ? hasta : req.body.vence;
  if (!texto) return res.status(400).json({ error: 'Escribe el aviso' });
  if (texto.length > 300) return res.status(400).json({ error: 'El aviso es muy largo: máximo 300 letras' });
  if (!esFecha(vence) || (desde && !esFecha(desde))) return res.status(400).json({ error: 'Revisa la fecha' });
  if (desde && hasta < desde) return res.status(400).json({ error: 'El último día no puede ser antes del primero' });
  try {
    const { rows } = await pool.query(
      `INSERT INTO avisos_escuela (texto, sin_clase_desde, sin_clase_hasta, vence)
       SELECT $1, $2::date, $3::date, $4::date WHERE $4::date BETWEEN ${HOY} AND ${HOY} + 366 RETURNING ${COLUMNAS}`,
      [texto, desde, desde ? hasta : null, vence]
    );
    if (!rows.length) return res.status(400).json({ error: 'Esa fecha ya pasó o está muy lejos' });
    res.status(201).json(rows[0]);
    push.luego("SELECT 1 FROM avisos_escuela WHERE id_aviso = $1", [rows[0].id_aviso],
      () => push.aFamilias({ titulo: desde ? 'No hay clase' : 'Aviso del dojang', texto, etiqueta: 'tablon' }));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al publicar el aviso' });
  }
});

// DELETE /api/tablon/:id
router.delete('/:id(\\d+)', auth, allow('admin'), async (req, res) => {
  try {
    const { rowCount } = await pool.query('DELETE FROM avisos_escuela WHERE id_aviso = $1', [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Ese aviso ya no existe' });
    res.json({ mensaje: 'Aviso quitado' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al quitar el aviso' });
  }
});

module.exports = router;
