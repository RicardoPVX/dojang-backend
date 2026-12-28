const crypto = require('crypto');
const jwt    = require('jsonwebtoken');

// ── Nombres y teléfonos ───────────────────────────────────────

// Sin mayúsculas, acentos ni espacios de más: "José  Peña" y "jose pena" son lo mismo
const normalizar = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();

const CONECTORES = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
const palabras = (t) => normalizar(t).replace(/[^a-z ]/g, ' ').split(' ').filter(p => p && !CONECTORES.has(p));

// Nombre completo, sin importar si pusieron primero los apellidos
const mismoNombre = (a, b) => {
  const x = palabras(a).sort().join(' ');
  return x !== '' && x === palabras(b).sort().join(' ');
};

// Uno contiene al otro: faltó un segundo nombre o un apellido. Solo se acepta si además coincide el teléfono
function nombreParecido(a, b) {
  const [corto, largo] = [palabras(a), palabras(b)].sort((x, y) => x.length - y.length);
  if (corto.length < 2) return false;
  const quedan = [...largo];
  return corto.every(p => {
    const i = quedan.indexOf(p);
    if (i < 0) return false;
    quedan.splice(i, 1);
    return true;
  });
}

// Los últimos 10 dígitos, o '' si no hay un teléfono completo: acepta "+52 961 123 4567"
const telefono10 = (t) => {
  const d = String(t ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

// ── Usuario y contraseña que elige el padre ───────────────────

const RESERVADOS = new Set(['admin', 'administrador', '0001', 'maestro', 'escuela', 'dojang']);
const PASS_COMUNES = new Set(['12345678', '123456789', '1234567890', 'password', 'contrasena', 'taekwondo', 'qwertyui']);

function problemaUsuario(usuario) {
  if (usuario.length < 3) return 'Tu usuario necesita al menos 3 letras o números';
  if (usuario.length > 40) return 'Tu usuario es muy largo';
  if (!/^[a-z0-9][a-z0-9 ._@+-]*$/.test(usuario)) return 'Usa solo letras, números, puntos o guiones en tu usuario';
  if (RESERVADOS.has(usuario)) return 'Ese usuario ya está ocupado';
  return null;
}

function problemaPass(pass, usuario) {
  if (typeof pass !== 'string' || pass.length < 8) return 'Tu contraseña necesita al menos 8 caracteres';
  if (pass.length > 72) return 'Tu contraseña es muy larga';
  const p = normalizar(pass);
  if (PASS_COMUNES.has(p) || /^(.)\1+$/.test(p) || p === normalizar(usuario)) return 'Elige una contraseña más difícil de adivinar';
  return null;
}

// ── Tokens ────────────────────────────────────────────────────

// Cambia junto con la contraseña: así una sesión abierta con la anterior deja de servir
const sello = (hash) => crypto.createHash('sha256').update(hash).digest('hex').slice(0, 16);

// Lo que recibe la página al entrar. nombre_visible trae el nombre del padre cuando la cuenta no tiene uno propio
function sesionDe(user) {
  const nombre = user.nombre || user.nombre_visible || user.username;
  // Los padres entran de vez en cuando y desde su propio teléfono: volver a escribir la contraseña cada día los aleja.
  // Cambiarla o quitarles el acceso corta la sesión de inmediato. El panel de la escuela sigue venciendo el mismo día
  const dura = user.rol === 'responsable' ? '90d' : '8h';
  const token = jwt.sign(
    {
      id_usuario:     user.id_usuario,
      username:       user.username,
      rol:            user.rol,
      id_responsable: user.num_control_responsable,
      id_instructor:  user.id_instructor,
      sello:          sello(user.password)
    },
    process.env.JWT_SECRET,
    { expiresIn: dura }
  );
  return { token, rol: user.rol, username: user.username, nombre, id_instructor: user.id_instructor || null };
}

// Pase corto entre "¿de quién eres papá?" y "elige tu usuario": lleva lo que el servidor ya comprobó
const paseRegistro = (datos) => jwt.sign({ uso: 'registro', ...datos }, process.env.JWT_SECRET, { expiresIn: '20m' });
function leerPase(pase) {
  try {
    const d = jwt.verify(String(pase || ''), process.env.JWT_SECRET);
    return d.uso === 'registro' ? d : null;
  } catch { return null; }
}

// Enlace de un solo uso para elegir otra contraseña: al padre le llega el token, en la base queda su huella
const huella = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex');
const nuevoToken = () => crypto.randomBytes(24).toString('base64url');

module.exports = {
  normalizar, palabras, mismoNombre, nombreParecido, telefono10,
  problemaUsuario, problemaPass, sello, sesionDe, paseRegistro, leerPase, huella, nuevoToken
};
