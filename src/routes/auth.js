const router  = require('express').Router();
const bcrypt  = require('bcrypt');
const pool    = require('../db/pool');
const { auth } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const push = require('../push');
const { normalizar, palabras, mismoNombre, nombreParecido, telefono10,
        problemaUsuario, problemaPass, sesionDe, paseRegistro, leerPase, huella } = require('../middleware/cuentas');

const QUINCE_MIN = 15 * 60 * 1000;
const DEMASIADOS = 'Demasiados intentos. Espera unos minutos e intenta de nuevo.';

// Máx. 10 intentos fallidos por IP cada 15 minutos
const loginLimiter  = rateLimit({ windowMs: QUINCE_MIN, max: 10, message: DEMASIADOS });
const enlaceLimiter = rateLimit({ windowMs: QUINCE_MIN, max: 10, message: DEMASIADOS });
// El nombre de un niño no debe servir para averiguar quién entrena aquí ni para adivinar teléfonos
const buscarLimiter    = rateLimit({ windowMs: QUINCE_MIN, max: 10, message: DEMASIADOS });
const recuperarLimiter = rateLimit({ windowMs: QUINCE_MIN, max: 6,  message: DEMASIADOS });

// La cuenta con el nombre del padre, para saludarlo
const CUENTA = `SELECT u.*, r.nombre AS nombre_visible
                FROM usuarios u LEFT JOIN responsables r ON r.num_control = u.num_control_responsable`;

// El usuario se olvida; el teléfono no. Si dos familias tienen el mismo, entra la de esa contraseña
async function porTelefono(username, password) {
  const telefono = /^[\d\s()+.-]+$/.test(String(username)) && telefono10(username);
  if (!telefono) return null;
  const { rows } = await pool.query(
    `${CUENTA} WHERE u.rol = 'responsable' AND u.registrado_en IS NOT NULL
       AND right(regexp_replace(r.telefono, '\\D', '', 'g'), 10) = $1 ORDER BY u.id_usuario LIMIT 3`, [telefono]
  );
  for (const u of rows) if (await bcrypt.compare(password, u.password)) return u;
  return null;
}

// POST /api/auth/login
// Body: { username, password } — username también puede ser el teléfono del padre
router.post('/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body;
  if (!username || typeof password !== 'string' || !password)
    return res.status(400).json({ error: 'Faltan credenciales' });

  try {
    const { rows } = await pool.query(
      // Las cuentas anteriores todavía entran con el ID de cualquiera de sus hijos; las nuevas, solo con su usuario
      `${CUENTA}
        WHERE LOWER(u.username) IN ($1, $2)
           OR (u.registrado_en IS NULL AND u.num_control_responsable =
                (SELECT a.num_control_responsable FROM alumnos a WHERE LOWER(a.num_control) = $1))
        ORDER BY (LOWER(u.username) IN ($1, $2)) DESC LIMIT 1`,
      [normalizar(username), String(username).trim().toLowerCase()]
    );
    const user = rows[0] || await porTelefono(username, password);
    if (!user) return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

    const anterior  = user.rol === 'responsable' && !user.registrado_en;
    const esCambiar = anterior && password.trim().toUpperCase() === 'CAMBIAR';
    if (!(await bcrypt.compare(esCambiar ? 'CAMBIAR' : password, user.password)))
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });

    // Las contraseñas que repartía la escuela ya no abren nada: cualquiera podía adivinarlas
    if (anterior && (esCambiar || user.debe_cambiar))
      return res.status(403).json({ codigo: 'crear_cuenta', error: 'Ese acceso ya no se usa. Crea tu cuenta con el nombre de tu hijo.' });
    if (!user.confirmada)
      return res.status(403).json({ codigo: 'por_confirmar', error: 'Tu cuenta está por confirmar. En cuanto el maestro la revise podrás entrar.' });

    // Si pudo entrar, ya no necesita el enlace que había pedido
    if (user.recuperar_pedido_en)
      await pool.query('UPDATE usuarios SET recuperar_pedido_en = NULL WHERE id_usuario = $1', [user.id_usuario]);
    res.json(sesionDe(user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// ── Crear cuenta ──────────────────────────────────────────────

// POST /api/auth/registro/buscar — primer paso: el padre escribe el nombre de su hijo y su teléfono
// Body: { alumno, telefono }
router.post('/registro/buscar', buscarLimiter, async (req, res) => {
  const { alumno } = req.body;
  const telefono = telefono10(req.body.telefono);
  if (palabras(alumno).length < 2)
    return res.status(400).json({ codigo: 'nombre', error: 'Escribe su nombre completo, con apellidos.' });
  if (!telefono)
    return res.status(400).json({ codigo: 'telefono', error: 'Escribe tu teléfono a 10 dígitos.' });

  try {
    const { rows } = await pool.query(
      `SELECT a.nombre, a.num_control_responsable AS tutor, r.nombre AS tutor_nombre, r.telefono,
              u.username, u.registrado_en, u.confirmada, u.requiere_revision
       FROM alumnos a
       JOIN responsables r ON r.num_control = a.num_control_responsable
       LEFT JOIN usuarios u ON u.num_control_responsable = r.num_control`
    );
    // Con el teléfono correcto se perdona un apellido o un segundo nombre que falte
    const conTelefono = rows.filter(a => telefono10(a.telefono) === telefono && nombreParecido(alumno, a.nombre));
    const exactos     = rows.filter(a => mismoNombre(alumno, a.nombre));
    const verificado  = conTelefono.length > 0;
    const hallado     = verificado ? (conTelefono.find(a => mismoNombre(alumno, a.nombre)) || conTelefono[0]) : exactos[0];

    if (!hallado)
      return res.status(404).json({ codigo: 'nombre', error: 'No encontramos a ese alumno. Escribe su nombre completo, igual que en el dojang.' });
    if (!verificado && new Set(exactos.map(a => a.tutor)).size > 1)
      return res.status(409).json({ codigo: 'telefono', error: 'Hay más de un alumno con ese nombre. Revisa tu teléfono o pregunta en el dojang.' });

    // Sin el teléfono correcto no se cuenta nada de la familia, y el intento cuenta como fallido
    if (!verificado) res.locals.cuentaIntento = true;

    // Una solicitud sin confirmar no estorba a quien sí trae el teléfono correcto: la reemplaza
    if (hallado.registrado_en && (hallado.confirmada || !verificado))
      return res.json({ estado: 'con_cuenta', username: verificado ? hallado.username : null });

    const pase = paseRegistro({ tutor: hallado.tutor, verificado, telefono });
    if (!verificado) return res.json({ estado: 'por_confirmar', motivo: 'telefono', pase });
    // El maestro ya le quitó el acceso a esta familia una vez: aunque el teléfono coincida, él decide
    if (hallado.requiere_revision) return res.json({ estado: 'por_confirmar', motivo: 'revision', pase });

    const { rows: hijos } = await pool.query(
      'SELECT nombre, id_cinta_actual FROM alumnos WHERE num_control_responsable = $1 ORDER BY nombre', [hallado.tutor]
    );
    res.json({ estado: 'verificado', pase, tutor: hallado.tutor_nombre, hijos });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// POST /api/auth/registro — segundo paso: elige su usuario y su contraseña
// Body: { pase, username, password }
router.post('/registro', enlaceLimiter, async (req, res) => {
  const pase = leerPase(req.body.pase);
  if (!pase)
    return res.status(410).json({ codigo: 'vencido', error: 'Pasó mucho tiempo. Escribe otra vez el nombre de tu hijo.' });
  const usuario = normalizar(req.body.username);
  const malUsuario = problemaUsuario(usuario);
  if (malUsuario) return res.status(400).json({ codigo: 'usuario', error: malUsuario });
  const malaPass = problemaPass(req.body.password, usuario);
  if (malaPass) return res.status(400).json({ codigo: 'password', error: malaPass });

  const client = await pool.connect();
  try {
    const hash = await bcrypt.hash(req.body.password, 10);
    await client.query('BEGIN');
    // La fila del padre se aparta: si dos personas crean la cuenta a la vez, solo entra una
    const { rows: tutor } = await client.query(
      `SELECT r.num_control FROM responsables r
        WHERE r.num_control = $1 AND EXISTS (SELECT 1 FROM alumnos a WHERE a.num_control_responsable = r.num_control)
        FOR UPDATE`, [pase.tutor]
    );
    if (!tutor.length) {
      await client.query('ROLLBACK');
      return res.status(410).json({ codigo: 'vencido', error: 'Algo cambió en el dojang. Escribe otra vez el nombre de tu hijo.' });
    }
    const { rows: previa } = await client.query(
      'SELECT id_usuario, registrado_en, confirmada, requiere_revision FROM usuarios WHERE num_control_responsable = $1', [pase.tutor]
    );
    if (previa[0]?.registrado_en && (previa[0].confirmada || !pase.verificado)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ codigo: 'con_cuenta', error: 'Tu familia ya tiene una cuenta.' });
    }
    const { rows: ocupado } = await client.query(
      `SELECT 1 FROM usuarios WHERE LOWER(username) = $1 AND id_usuario IS DISTINCT FROM $2
       UNION ALL SELECT 1 FROM alumnos WHERE LOWER(num_control) = $1`,
      [usuario, previa[0]?.id_usuario ?? null]
    );
    if (ocupado.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({ codigo: 'usuario', error: 'Ese usuario ya está ocupado. Prueba con otro.' });
    }

    // La cuenta que había hecho la escuela, o la solicitud pendiente, se convierte en la del padre
    const confirmada = pase.verificado && !previa[0]?.requiere_revision;
    const valores = [usuario, hash, confirmada, pase.telefono, pase.tutor];
    const { rows } = previa.length
      ? await client.query(
          `UPDATE usuarios SET username = $1, password = $2, confirmada = $3, telefono_registro = $4, registrado_en = now(),
                  debe_cambiar = false, recuperar_pedido_en = NULL, enlace_hash = NULL, enlace_vence = NULL
            WHERE num_control_responsable = $5 RETURNING id_usuario`, valores)
      : await client.query(
          `INSERT INTO usuarios (username, password, confirmada, telefono_registro, num_control_responsable, rol, registrado_en)
           VALUES ($1, $2, $3, $4, $5, 'responsable', now()) RETURNING id_usuario`, valores);
    await client.query('COMMIT');

    if (!confirmada) {
      res.status(202).json({ pendiente: true, username: usuario });
      push.aMaestros({ titulo: 'Una familia quiere entrar al portal', texto: `Eligió el usuario ${usuario}. Revisa si la conoces y confírmala.`, etiqueta: 'cuenta' });
      return;
    }
    const { rows: cuenta } = await pool.query(`${CUENTA} WHERE u.id_usuario = $1`, [rows[0].id_usuario]);
    res.status(201).json(sesionDe(cuenta[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ codigo: 'usuario', error: 'Ese usuario ya está ocupado. Prueba con otro.' });
    console.error(err);
    res.status(500).json({ error: 'No se pudo crear la cuenta' });
  } finally {
    client.release();
  }
});

// ── Recuperar contraseña ──────────────────────────────────────

// POST /api/auth/recuperar — el padre avisa que la olvidó; el maestro le manda el enlace a su teléfono.
// Siempre responde igual, para que nadie averigüe qué cuentas existen.
// Body: { quien } — su usuario o el nombre completo de un hijo
router.post('/recuperar', recuperarLimiter, async (req, res) => {
  const quien = normalizar(req.body.quien);
  if (!quien) return res.status(400).json({ error: 'Escribe tu usuario o el nombre completo de tu hijo.' });
  res.locals.cuentaIntento = true;
  try {
    const { rows } = await pool.query(
      `SELECT u.id_usuario, LOWER(u.username) = $1 AS es_usuario, a.nombre
       FROM usuarios u JOIN alumnos a ON a.num_control_responsable = u.num_control_responsable
       WHERE u.registrado_en IS NOT NULL`, [quien]
    );
    const cuenta = rows.find(r => r.es_usuario) || rows.find(r => mismoNombre(quien, r.nombre));
    if (cuenta) await pool.query('UPDATE usuarios SET recuperar_pedido_en = now() WHERE id_usuario = $1', [cuenta.id_usuario]);
    res.json({ ok: true });
    if (cuenta) push.aMaestros({ titulo: 'Olvidaron su contraseña', texto: `Es la familia de ${cuenta.nombre.split(' ')[0]}. Mándale el enlace desde tu panel.`, etiqueta: 'cuenta' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'No se pudo enviar el aviso' });
  }
});

const ENLACE_VENCIDO = { codigo: 'vencido', error: 'Este enlace ya venció o ya se usó.' };

// POST /api/auth/enlace — ¿de quién es este enlace? Abrirlo no lo gasta: WhatsApp también lo abre para la vista previa
router.post('/enlace', enlaceLimiter, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `${CUENTA} WHERE u.enlace_hash = $1 AND u.enlace_vence > now()`, [huella(req.body.token)]
    );
    if (!rows.length) return res.status(410).json(ENLACE_VENCIDO);
    res.json({ username: rows[0].username, nombre: rows[0].nombre || rows[0].nombre_visible });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error del servidor' });
  }
});

// POST /api/auth/restablecer — usa el enlace para elegir otra contraseña. Solo sirve una vez.
// Body: { token, password }
router.post('/restablecer', enlaceLimiter, async (req, res) => {
  try {
    const { rows: dueno } = await pool.query(
      'SELECT username FROM usuarios WHERE enlace_hash = $1 AND enlace_vence > now()', [huella(req.body.token)]
    );
    if (!dueno.length) return res.status(410).json(ENLACE_VENCIDO);
    const malaPass = problemaPass(req.body.password, dueno[0].username);
    if (malaPass) return res.status(400).json({ codigo: 'password', error: malaPass });

    const hash = await bcrypt.hash(req.body.password, 10);
    const { rows } = await pool.query(
      `UPDATE usuarios SET password = $1, enlace_hash = NULL, enlace_vence = NULL, recuperar_pedido_en = NULL
        WHERE enlace_hash = $2 AND enlace_vence > now() RETURNING id_usuario, confirmada`,
      [hash, huella(req.body.token)]
    );
    if (!rows.length) return res.status(410).json(ENLACE_VENCIDO);
    if (!rows[0].confirmada) return res.status(202).json({ pendiente: true, username: dueno[0].username });
    const { rows: cuenta } = await pool.query(`${CUENTA} WHERE u.id_usuario = $1`, [rows[0].id_usuario]);
    res.json(sesionDe(cuenta[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'No se pudo cambiar la contraseña' });
  }
});

// ── Mi cuenta ─────────────────────────────────────────────────

// POST /api/auth/cambiar-pass — cambia la contraseña con la sesión abierta.
// Las demás sesiones se cierran; esta sigue con el token que se regresa.
router.post('/cambiar-pass', auth, async (req, res) => {
  const malaPass = problemaPass(req.body.nuevaPassword, req.user.username);
  if (malaPass) return res.status(400).json({ error: malaPass });
  try {
    const hash = await bcrypt.hash(req.body.nuevaPassword, 10);
    await pool.query('UPDATE usuarios SET password = $1, debe_cambiar = false WHERE id_usuario = $2', [hash, req.user.id_usuario]);
    const { rows } = await pool.query(`${CUENTA} WHERE u.id_usuario = $1`, [req.user.id_usuario]);
    res.json({ ok: true, ...sesionDe(rows[0]) });
  } catch(err) {
    console.error(err);
    res.status(500).json({ error: 'Error al cambiar contraseña' });
  }
});

// PUT /api/auth/perfil — actualizar nombre del usuario
router.put('/perfil', auth, async (req, res) => {
  const { nombre } = req.body;
  if (!nombre || nombre.trim().length < 2)
    return res.status(400).json({ error: 'Nombre muy corto' });
  try {
    await pool.query(
      'UPDATE usuarios SET nombre=$1 WHERE id_usuario=$2',
      [nombre.trim(), req.user.id_usuario]
    );
    res.json({ ok: true, nombre: nombre.trim() });
  } catch(err) {
    console.error(err);
    res.status(500).json({ error: 'Error al actualizar perfil' });
  }
});

// PUT /api/auth/mi-contacto — el tutor actualiza su propio teléfono, que es a donde se manda el enlace de recuperación
router.put('/mi-contacto', auth, async (req, res) => {
  if (req.user.rol !== 'responsable')
    return res.status(403).json({ error: 'Sin permiso para esta acción' });
  const telefono = telefono10(req.body.telefono);
  if (!telefono)
    return res.status(400).json({ error: 'Escribe tu teléfono a 10 dígitos' });
  try {
    await pool.query(
      'UPDATE responsables SET telefono=$1 WHERE num_control=$2',
      [telefono, req.user.id_responsable]
    );
    res.json({ ok: true, telefono });
  } catch(err) {
    console.error(err);
    res.status(500).json({ error: 'Error al actualizar el teléfono' });
  }
});

module.exports = router;
