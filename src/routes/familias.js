const router = require('express').Router();
const pool   = require('../db/pool');
const { auth, allow } = require('../middleware/auth');
const { telefono10, huella, nuevoToken } = require('../middleware/cuentas');

// Los padres con hijos en la escuela y cómo va su cuenta. Solo la administración las maneja
router.use(auth, allow('admin'));

const LISTA = `
  SELECT r.num_control, r.nombre, r.telefono,
         u.username, u.registrado_en, u.confirmada, u.requiere_revision, u.telefono_registro, u.recuperar_pedido_en, u.enlace_vence
  FROM responsables r
  LEFT JOIN usuarios u ON u.num_control_responsable = r.num_control
  WHERE EXISTS (SELECT 1 FROM alumnos a WHERE a.num_control_responsable = r.num_control)`;

const una = async (id) => (await pool.query(`${LISTA} AND r.num_control = $1`, [id])).rows[0];

// GET /api/familias
router.get('/', async (req, res) => {
  try {
    const { rows } = await pool.query(`${LISTA} ORDER BY r.nombre`);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al obtener familias' });
  }
});

// PUT /api/familias/:id — corrige el nombre o el teléfono del padre
router.put('/:id', async (req, res) => {
  const nombre = String(req.body.nombre || '').trim(), telefono = String(req.body.telefono || '').trim();
  if (!nombre || nombre.length > 100) return res.status(400).json({ error: 'Revisa el nombre del padre' });
  if (telefono.length > 20) return res.status(400).json({ error: 'Revisa el teléfono' });
  try {
    const { rowCount } = await pool.query(
      'UPDATE responsables SET nombre = $1, telefono = $2 WHERE num_control = $3',
      [nombre, telefono, req.params.id]
    );
    if (!rowCount) return res.status(404).json({ error: 'Padre no encontrado' });
    res.json(await una(req.params.id));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al guardar' });
  }
});

// POST /api/familias/:id/confirmar — el teléfono no coincidió, pero el maestro reconoce al padre
// Con { guardar_telefono: true } se queda el teléfono que escribió al registrarse
router.post('/:id/confirmar', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `UPDATE usuarios SET confirmada = true, requiere_revision = false
        WHERE num_control_responsable = $1 AND registrado_en IS NOT NULL RETURNING telefono_registro`, [req.params.id]
    );
    if (!rows.length) return res.status(404).json({ error: 'Esa cuenta ya no existe' });
    if (req.body.guardar_telefono && rows[0].telefono_registro)
      await pool.query('UPDATE responsables SET telefono = $1 WHERE num_control = $2', [rows[0].telefono_registro, req.params.id]);
    res.json(await una(req.params.id));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al confirmar la cuenta' });
  }
});

// POST /api/familias/:id/enlace — enlace de un solo uso, válido 24 horas, para que elija otra contraseña.
// Se regresa una sola vez; pedir otro invalida el anterior.
router.post('/:id/enlace', async (req, res) => {
  try {
    const token = nuevoToken();
    const { rowCount } = await pool.query(
      `UPDATE usuarios SET enlace_hash = $1, enlace_vence = now() + interval '24 hours'
        WHERE num_control_responsable = $2 AND registrado_en IS NOT NULL`, [huella(token), req.params.id]
    );
    if (!rowCount) return res.status(404).json({ error: 'Este padre todavía no crea su cuenta' });
    res.json({ token, familia: await una(req.params.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al crear el enlace' });
  }
});

// DELETE /api/familias/:id/recuperar — descarta el aviso de contraseña olvidada
router.delete('/:id/recuperar', async (req, res) => {
  try {
    await pool.query('UPDATE usuarios SET recuperar_pedido_en = NULL WHERE num_control_responsable = $1', [req.params.id]);
    res.json(await una(req.params.id) || {});
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al descartar el aviso' });
  }
});

// DELETE /api/familias/:id/cuenta — quita el acceso. Los alumnos y sus pagos no cambian.
// La fila se queda, sin usuario ni contraseña, para recordar que la siguiente cuenta la confirma el maestro.
// El ":" no se puede escribir en un usuario, así que nadie lo ocupa.
router.delete('/:id/cuenta', async (req, res) => {
  try {
    const { rowCount } = await pool.query(
      `UPDATE usuarios SET username = 'sin-acceso:' || num_control_responsable, password = '-', confirmada = false, requiere_revision = true,
              registrado_en = NULL, telefono_registro = NULL, recuperar_pedido_en = NULL, enlace_hash = NULL, enlace_vence = NULL
        WHERE num_control_responsable = $1 AND rol = 'responsable'`, [req.params.id]
    );
    if (!rowCount) return res.status(404).json({ error: 'Esa cuenta ya no existe' });
    res.json(await una(req.params.id) || {});
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al quitar el acceso' });
  }
});

module.exports = router;
