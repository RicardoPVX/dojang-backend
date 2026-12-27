const jwt  = require('jsonwebtoken');
const pool = require('../db/pool');
const { sello } = require('./cuentas');

// Verifica que el token sea válido y que la cuenta siga vigente: si se cambió la contraseña,
// se quitó el acceso o el alumno pasó a otro padre, se nota en la siguiente petición
async function auth(req, res, next) {
  const header = req.headers['authorization'];
  if (!header) return res.status(401).json({ error: 'Sin token' });

  let datos;
  try {
    datos = jwt.verify(header.split(' ')[1], process.env.JWT_SECRET);   // "Bearer <token>"
  } catch {
    return res.status(401).json({ error: 'Token inválido o expirado' });
  }

  try {
    const { rows } = await pool.query(
      'SELECT password, rol, confirmada, num_control_responsable, id_instructor FROM usuarios WHERE id_usuario = $1',
      [datos.id_usuario ?? null]
    );
    const cuenta = rows[0];
    if (!cuenta || !cuenta.confirmada || sello(cuenta.password) !== datos.sello)
      return res.status(401).json({ error: 'Tu sesión terminó' });
    req.user = { ...datos, rol: cuenta.rol, id_responsable: cuenta.num_control_responsable, id_instructor: cuenta.id_instructor };
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error del servidor' });
  }
}

// Solo permite ciertos roles
function allow(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.rol))
      return res.status(403).json({ error: 'Sin permiso para esta acción' });
    next();
  };
}

module.exports = { auth, allow };
