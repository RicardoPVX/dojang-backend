const { Pool } = require('pg');
require('dotenv').config();

// Postgres local (pruebas en tu PC) no usa SSL; Supabase / Render sí
const esLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: esLocal ? false : { rejectUnauthorized: false }
});

// Si la base corta una conexión inactiva solo se anota: sin esto se caería todo el servidor
pool.on('error', (err) => console.error('Conexión perdida con la base:', err.message));

module.exports = pool;
