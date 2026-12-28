const pool = require('../db/pool');
const { cifrar, nuevasLlaves, firmar } = require('./cifrado');

// Notificaciones al teléfono. Son un extra: si algo falla solo se anota, y lo que las provocó ya quedó guardado.

const SITIO = (process.env.FRONTEND_URL || 'https://dojang-tm69.vercel.app').replace(/\/+$/, '');
const ESPERA = Number(process.env.PUSH_ESPERA_MS || 45000);   // da tiempo a que «Deshacer» la cancele

// Las llaves de la escuela se crean solas la primera vez y se guardan juntas, para que siempre sean pareja
let llaves = null;
async function misLlaves() {
  if (llaves) return llaves;
  const n = nuevasLlaves();
  await pool.query("INSERT INTO ajustes (clave, valor) VALUES ('push_llaves', $1) ON CONFLICT (clave) DO NOTHING", [`${n.publica}.${n.privada}`]);
  const { rows } = await pool.query("SELECT valor FROM ajustes WHERE clave = 'push_llaves'");
  const [publica, privada] = rows[0].valor.split('.');
  return (llaves = { publica, privada });
}

// El navegador dice a dónde mandarle; solo se aceptan los servicios conocidos, para que nadie use al servidor de mensajero
const SERVICIOS = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
function destinoValido(endpoint) {
  try {
    const u = new URL(endpoint);
    return (u.protocol === 'https:' && !u.port && SERVICIOS.test(u.hostname)) || (!!process.env.PUSH_PRUEBAS && u.hostname === '127.0.0.1');
  } catch { return false; }
}

async function mandar(sub, cuerpo) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', Authorization: firmar(sub.endpoint, await misLlaves(), SITIO) },
    body: cifrar(cuerpo, sub), redirect: 'error', signal: AbortSignal.timeout(10000)
  });
  // El teléfono desinstaló la página o quitó el permiso
  if (res.status === 404 || res.status === 410) await pool.query('DELETE FROM suscripciones_push WHERE id_suscripcion = $1', [sub.id_suscripcion]);
  else if (!res.ok) console.error('Notificación rechazada:', res.status, new URL(sub.endpoint).hostname);
}

async function enviar(quienes, params, { titulo, texto, etiqueta, url }) {
  try {
    const { rows } = await pool.query(
      `SELECT s.* FROM suscripciones_push s JOIN usuarios u ON u.id_usuario = s.id_usuario WHERE u.confirmada AND ${quienes}`, params
    );
    const cuerpo = JSON.stringify({ titulo: titulo.slice(0, 80), texto: texto.slice(0, 180), etiqueta, url });
    const r = await Promise.allSettled(rows.map(s => mandar(s, cuerpo)));
    r.filter(x => x.status === 'rejected').forEach(x => console.error('Notificación sin enviar:', x.reason.message));
  } catch (err) {
    console.error('Notificaciones sin enviar:', err.message);
  }
}
const aFamilias = (m) => enviar("u.rol = 'responsable'", [], { url: '/', ...m });
const aFamilia  = (responsable, m) => enviar("u.rol = 'responsable' AND u.num_control_responsable = $1", [responsable], { url: '/', ...m });
const aMaestros = (m) => enviar("u.rol = 'admin'", [], { url: '/maestro/', ...m });

// Espera un poco y, si aquello sigue en pie, avisa. fn recibe la fila que encontró la consulta
function luego(consulta, params, fn) {
  setTimeout(async () => {
    try {
      const { rows } = await pool.query(consulta, params);
      if (rows.length) await fn(rows[0]);
    } catch (err) { console.error('Notificación sin enviar:', err.message); }
  }, ESPERA);
}

module.exports = { misLlaves, destinoValido, aFamilias, aFamilia, aMaestros, luego };
