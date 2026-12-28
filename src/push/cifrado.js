const crypto = require('crypto');

// Cifra una notificación para que solo la pueda leer el teléfono que la pidió (RFC 8291)
// y firma la petición con la llave de la escuela (VAPID, RFC 8292). Sin dependencias.

const b64 = (b) => Buffer.from(b).toString('base64url');
const hmac = (llave, ...datos) => { const h = crypto.createHmac('sha256', llave); datos.forEach(d => h.update(d)); return h.digest(); };
const UNO = Buffer.from([1]);

// efimera y sal solo se indican en las pruebas; en uso normal son nuevas en cada mensaje
function cifrar(texto, { p256dh, auth }, { efimera, sal = crypto.randomBytes(16) } = {}) {
  const telefono = Buffer.from(p256dh, 'base64url'), secreto = Buffer.from(auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  if (efimera) ecdh.setPrivateKey(efimera); else ecdh.generateKeys();
  const publica = ecdh.getPublicKey();
  const inicial = hmac(hmac(secreto, ecdh.computeSecret(telefono)), 'WebPush: info\0', telefono, publica, UNO);
  const base  = hmac(sal, inicial);
  const llave = hmac(base, 'Content-Encoding: aes128gcm\0', UNO).subarray(0, 16);
  const nonce = hmac(base, 'Content-Encoding: nonce\0', UNO).subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', llave, nonce);
  const cuerpo = Buffer.concat([c.update(texto, 'utf8'), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
  const tamano = Buffer.alloc(4); tamano.writeUInt32BE(4096);
  return Buffer.concat([sal, tamano, Buffer.from([publica.length]), publica, cuerpo]);
}

function nuevasLlaves() {
  const e = crypto.createECDH('prime256v1'); e.generateKeys();
  return { publica: b64(e.getPublicKey()), privada: b64(Buffer.concat([Buffer.alloc(32), e.getPrivateKey()]).subarray(-32)) };
}

function firmar(endpoint, { publica, privada }, contacto) {
  const p = Buffer.from(publica, 'base64url');
  const llave = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(p.subarray(1, 33)), y: b64(p.subarray(33, 65)), d: privada } });
  const texto = [{ typ: 'JWT', alg: 'ES256' }, { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contacto }]
    .map(x => b64(JSON.stringify(x))).join('.');
  const firma = crypto.sign('sha256', Buffer.from(texto), { key: llave, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${texto}.${b64(firma)}, k=${publica}`;
}

module.exports = { cifrar, nuevasLlaves, firmar };
