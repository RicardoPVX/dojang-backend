-- ============================================================
-- MIGRACIÓN — Avisos de «ya pagué» que mandan los padres
-- Solo agrega; no cambia ni borra datos. Es seguro correrlo más de una vez.
-- Se corre ANTES de publicar el backend de esta rama.
-- ============================================================

-- Un aviso por alumno y mes. No es un pago: solo le recuerda al maestro que revise y lo registre.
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
