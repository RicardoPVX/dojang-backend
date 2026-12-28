const router = require('express').Router();
const pool   = require('../db/pool');
const { auth } = require('../middleware/auth');
const { misLlaves, destinoValido } = require('../push');

// GET /api/push — la llave pública con la que el navegador se suscribe
router.get('/', auth, async (req, res) => {
  try {
    await pool.query('SELECT 1 FROM suscripciones_push LIMIT 1');
    res.json({ llave: (await misLlaves()).publica });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Las notificaciones no están disponibles' });
  }
});

// POST /api/push — este teléfono acepta recibirlas. Body: la suscripción del navegador
router.post('/', auth, async (req, res) => {
  const { endpoint, keys } = req.body;
  const p256dh = String(keys?.p256dh || ''), secreto = String(keys?.auth || '');
  if (typeof endpoint !== 'string' || endpoint.length > 1000 || !destinoValido(endpoint) ||
      Buffer.from(p256dh, 'base64url').length !== 65 || Buffer.from(secreto, 'base64url').length !== 16)
    return res.status(400).json({ error: 'Este navegador no permite notificaciones' });
  try {
    // El mismo teléfono puede pasar a otra cuenta: se queda con la última que entró
    await pool.query(
      `INSERT INTO suscripciones_push (id_usuario, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4)
       ON CONFLICT (endpoint) DO UPDATE SET id_usuario = EXCLUDED.id_usuario, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
      [req.user.id_usuario, endpoint, p256dh, secreto]
    );
    await pool.query(
      `DELETE FROM suscripciones_push WHERE id_usuario = $1 AND id_suscripcion NOT IN
         (SELECT id_suscripcion FROM suscripciones_push WHERE id_usuario = $1 ORDER BY id_suscripcion DESC LIMIT 6)`, [req.user.id_usuario]
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'No se pudieron activar las notificaciones' });
  }
});

// DELETE /api/push — Body: { endpoint }
router.delete('/', auth, async (req, res) => {
  try {
    await pool.query('DELETE FROM suscripciones_push WHERE endpoint = $1 AND id_usuario = $2', [String(req.body.endpoint || ''), req.user.id_usuario]);
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'No se pudieron apagar las notificaciones' });
  }
});

module.exports = router;
