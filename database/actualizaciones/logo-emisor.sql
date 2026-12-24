-- Logo del emisor, guardado en la base. Para bases creadas antes de este
-- cambio.
--   psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/logo-emisor.sql
-- Un único bloque: es atómico y se puede repetir. No modifica filas.
DO $$
BEGIN
  LOCK TABLE public.emisores IN ACCESS EXCLUSIVE MODE;

  ALTER TABLE public.emisores ADD COLUMN IF NOT EXISTS logo bytea;
  ALTER TABLE public.emisores ADD COLUMN IF NOT EXISTS logo_tipo character varying(20);

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.emisores'::regclass AND conname = 'emisores_logo_check'
  ) THEN
    ALTER TABLE public.emisores ADD CONSTRAINT emisores_logo_check
      CHECK (((logo IS NULL) = (logo_tipo IS NULL)));
  END IF;
END
$$;
