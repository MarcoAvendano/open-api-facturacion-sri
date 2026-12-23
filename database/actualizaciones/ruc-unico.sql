-- Un RUC pertenece a un solo emisor. Para bases creadas antes de este cambio.
--   psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/ruc-unico.sql
-- Un único bloque: es atómico y se puede repetir. Nunca borra ni fusiona filas.
DO $$
DECLARE
  repetidos text;
  sin_tenant text;
BEGIN
  LOCK TABLE public.emisores IN ACCESS EXCLUSIVE MODE;

  SELECT string_agg(ruc || ' (' || total || ' emisores)', ', ' ORDER BY ruc)
    INTO repetidos
    FROM (SELECT ruc, count(*) AS total FROM public.emisores
          GROUP BY ruc HAVING count(*) > 1) r;
  IF repetidos IS NOT NULL THEN
    RAISE EXCEPTION 'Hay RUC repetidos, resuélvalos y vuelva a ejecutar: %', repetidos;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.emisores'::regclass AND conname = 'emisores_ruc_key'
  ) THEN
    ALTER TABLE public.emisores ADD CONSTRAINT emisores_ruc_key UNIQUE (ruc);
  END IF;
  ALTER TABLE public.emisores DROP CONSTRAINT IF EXISTS emisores_tenant_id_ruc_key;
  DROP INDEX IF EXISTS public.idx_emisores_ruc;

  SELECT string_agg(ruc, ', ' ORDER BY ruc) INTO sin_tenant
    FROM public.emisores WHERE tenant_id IS NULL;
  IF sin_tenant IS NOT NULL THEN
    RAISE NOTICE 'Emisores sin tenant (solo SUPERADMIN accede): %', sin_tenant;
  END IF;
END
$$;
