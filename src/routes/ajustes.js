const router = require('express').Router();
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');

const leer = async () => {
  const { rows } = await pool.query("SELECT valor FROM ajustes WHERE clave = 'objetivo_alumnos'");
  return { objetivo_alumnos: parseInt(rows[0]?.valor) || null };
};

// GET /api/ajustes
router.get('/', auth, allow('admin','instructor'), async (req, res) => {
  try {
    res.json(await leer());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener ajustes' });
  }
});

// PUT /api/ajustes/objetivo — cuántos alumnos quiere tener la escuela; null lo quita
router.put('/objetivo', auth, allow('admin'), async (req, res) => {
  const { objetivo } = req.body;
  if (objetivo !== null && (!Number.isInteger(objetivo) || objetivo < 1 || objetivo > 9999))
    return res.status(400).json({ error: 'El objetivo debe ser un número entre 1 y 9999' });
  try {
    if (objetivo === null) await pool.query("DELETE FROM ajustes WHERE clave = 'objetivo_alumnos'");
    else await pool.query(
      `INSERT INTO ajustes (clave, valor) VALUES ('objetivo_alumnos', $1)
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_en = now()`, [String(objetivo)]
    );
    res.json(await leer());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al guardar el objetivo' });
  }
});

module.exports = router;
