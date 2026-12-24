-- Un tenant tiene un solo emisor, activo o inactivo. Para bases creadas antes
-- de este cambio. Ejecutar después de ruc-unico.sql.
--   psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/emisor-unico-por-tenant.sql
-- Un único bloque: es atómico y se puede repetir. Nunca borra ni reasigna filas.
DO $$
DECLARE
  repetidos text;
BEGIN
  LOCK TABLE public.emisores IN ACCESS EXCLUSIVE MODE;

  SELECT string_agg(tenant_id || ' (' || rucs || ')', ', ' ORDER BY tenant_id)
    INTO repetidos
    FROM (SELECT tenant_id, string_agg(ruc, ', ' ORDER BY ruc) AS rucs
          FROM public.emisores WHERE tenant_id IS NOT NULL
          GROUP BY tenant_id HAVING count(*) > 1) r;
  IF repetidos IS NOT NULL THEN
    RAISE EXCEPTION 'Hay tenants con varios emisores (tenant y sus RUC), resuélvalos y vuelva a ejecutar: %', repetidos;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.emisores'::regclass AND conname = 'emisores_tenant_id_key'
  ) THEN
    ALTER TABLE public.emisores ADD CONSTRAINT emisores_tenant_id_key UNIQUE (tenant_id);
  END IF;
  DROP INDEX IF EXISTS public.idx_emisores_tenant;
END
$$;
