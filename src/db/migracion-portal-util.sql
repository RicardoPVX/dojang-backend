-- ============================================================
-- MIGRACIÓN — Pagos en línea y portal más útil para los padres
-- Solo agrega; no cambia ni borra datos. Es seguro correrlo más de una vez.
-- Incluye la tabla de migracion-avisos-pago.sql: con correr este archivo basta.
-- Se corre ANTES de publicar el backend de esta rama.
-- ============================================================

-- Avisos de «ya pagué» que mandan los padres
CREATE TABLE IF NOT EXISTS avisos_pago (
  id_aviso           SERIAL PRIMARY KEY,
  num_control_alumno VARCHAR(20) NOT NULL REFERENCES alumnos(num_control),
  mes                INTEGER NOT NULL CHECK (mes BETWEEN 1 AND 12),
  anio               INTEGER NOT NULL,
  creado_en          TIMESTAMPTZ NOT NULL DEFAULT now(),
  descartado_en      TIMESTAMPTZ,   -- el maestro revisó y no encontró el pago
  UNIQUE (num_control_alumno, anio, mes)
);
ALTER TABLE avisos_pago ENABLE ROW LEVEL SECURITY;
-- 'transferencia' cuando el padre pagó con los datos que muestra el portal; NULL en los demás
ALTER TABLE avisos_pago ADD COLUMN IF NOT EXISTS forma VARCHAR(20);

-- Lo que la escuela les dice a todas las familias. Con días sin clase, el portal corrige la próxima clase
CREATE TABLE IF NOT EXISTS avisos_escuela (
  id_aviso         SERIAL PRIMARY KEY,
  texto            VARCHAR(300) NOT NULL,
  sin_clase_desde  DATE,
  sin_clase_hasta  DATE,
  vence            DATE NOT NULL,          -- último día en que se muestra
  creado_en        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (sin_clase_hasta >= sin_clase_desde)
);
ALTER TABLE avisos_escuela ENABLE ROW LEVEL SECURITY;

-- «Ese día no va a ir»: lo avisa el padre y el maestro lo ve en Hoy
CREATE TABLE IF NOT EXISTS faltas (
  num_control_alumno VARCHAR(20) NOT NULL REFERENCES alumnos(num_control),
  fecha              DATE NOT NULL,
  avisado_en         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (num_control_alumno, fecha)
);
ALTER TABLE faltas ENABLE ROW LEVEL SECURITY;

-- Una compra en línea. Aquí no se guarda ningún dato de la tarjeta: eso solo lo ve Mercado Pago
CREATE TABLE IF NOT EXISTS cobros_en_linea (
  id_cobro        SERIAL PRIMARY KEY,
  referencia      VARCHAR(64) NOT NULL UNIQUE,   -- viaja a Mercado Pago y regresa con el pago
  num_control_responsable VARCHAR(20) NOT NULL REFERENCES responsables(num_control),
  monto           NUMERIC(10,2) NOT NULL,        -- lo decide el servidor, nunca la página
  estado          VARCHAR(20) NOT NULL DEFAULT 'iniciado',  -- iniciado | pendiente | pagado | rechazado | vencido | devuelto
  id_pago_mp      VARCHAR(40),
  forma           VARCHAR(40),                   -- credit_card, debit_card, ticket, bank_transfer…
  ficha_url       TEXT,                          -- comprobante para pagar en tienda
  ficha_vence     TIMESTAMPTZ,
  revisar         VARCHAR(300),                  -- lo que el maestro debe ver: pago doble, devolución…
  visto_en        TIMESTAMPTZ,                   -- cuándo lo vio
  consultado_en   TIMESTAMPTZ,                   -- última vez que se le preguntó a Mercado Pago
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now(),
  pagado_en       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS cobros_en_linea_estado_idx ON cobros_en_linea (estado, creado_en DESC);
ALTER TABLE cobros_en_linea ENABLE ROW LEVEL SECURITY;

-- Las mensualidades que cubre cada compra. id_pago va sin llave foránea para que quitar un pago no se bloquee
CREATE TABLE IF NOT EXISTS cobros_en_linea_meses (
  id_cobro           INTEGER NOT NULL REFERENCES cobros_en_linea(id_cobro) ON DELETE CASCADE,
  num_control_alumno VARCHAR(20) NOT NULL REFERENCES alumnos(num_control),
  mes                INTEGER NOT NULL CHECK (mes BETWEEN 1 AND 12),
  anio               INTEGER NOT NULL,
  id_pago            INTEGER,
  PRIMARY KEY (id_cobro, num_control_alumno, anio, mes)
);
ALTER TABLE cobros_en_linea_meses ENABLE ROW LEVEL SECURITY;

-- Teléfonos que aceptaron recibir notificaciones
CREATE TABLE IF NOT EXISTS suscripciones_push (
  id_suscripcion SERIAL PRIMARY KEY,
  id_usuario     INTEGER NOT NULL REFERENCES usuarios(id_usuario) ON DELETE CASCADE,
  endpoint       TEXT NOT NULL UNIQUE,
  p256dh         VARCHAR(120) NOT NULL,
  auth           VARCHAR(40) NOT NULL,
  creado_en      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS suscripciones_push_usuario_idx ON suscripciones_push (id_usuario);
ALTER TABLE suscripciones_push ENABLE ROW LEVEL SECURITY;
