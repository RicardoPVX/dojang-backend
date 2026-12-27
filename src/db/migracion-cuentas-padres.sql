-- ============================================================
-- MIGRACIÓN — Cuentas creadas por los padres, recuperar contraseña y objetivo de alumnos
-- Solo agrega; no cambia ni borra datos. Es seguro correrlo más de una vez.
-- Se corre ANTES de publicar el backend de esta rama.
-- ============================================================

-- Cuándo creó el padre su propia cuenta. NULL = cuenta anterior, hecha por la escuela con el ID del alumno
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS registrado_en TIMESTAMPTZ;

-- false = el teléfono no coincidió: el maestro la confirma antes de que pueda entrar
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS confirmada BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS telefono_registro VARCHAR(20);

-- true = el maestro ya le quitó el acceso a esta familia: la siguiente cuenta la confirma él, aunque coincida el teléfono
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS requiere_revision BOOLEAN NOT NULL DEFAULT false;

-- Recuperar contraseña: cuándo la pidió y su enlace de un solo uso (solo se guarda la huella del enlace)
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS recuperar_pedido_en TIMESTAMPTZ;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS enlace_hash VARCHAR(64);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS enlace_vence TIMESTAMPTZ;

-- Una sola cuenta por padre, y usuarios que no se distinguen por mayúsculas
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_username_minusculas ON usuarios (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_una_por_responsable ON usuarios (num_control_responsable)
  WHERE num_control_responsable IS NOT NULL;

-- Ajustes de la escuela, como el objetivo de alumnos
CREATE TABLE IF NOT EXISTS ajustes (
  clave          VARCHAR(40) PRIMARY KEY,
  valor          VARCHAR(200),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ajustes ENABLE ROW LEVEL SECURITY;
