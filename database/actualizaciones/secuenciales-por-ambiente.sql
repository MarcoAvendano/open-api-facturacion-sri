-- Cada ambiente (1 pruebas, 2 producción) lleva su propio secuencial. Para
-- bases creadas antes de este cambio. Detenga la API antes: la versión anterior
-- no puede emitir sobre el esquema nuevo.
--   psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/secuenciales-por-ambiente.sql
-- Un único bloque: es atómico y se puede repetir. La primera vez copia cada
-- contador a ambos ambientes, para no repetir números; después no cambia ninguno.
DO $$
BEGIN
  LOCK TABLE public.secuenciales IN ACCESS EXCLUSIVE MODE;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.secuenciales'::regclass AND attname = 'ambiente'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE public.secuenciales ADD COLUMN ambiente character varying(1);
    ALTER TABLE public.secuenciales
      DROP CONSTRAINT IF EXISTS secuenciales_punto_emision_id_tipo_comprobante_key;
    UPDATE public.secuenciales SET ambiente = '1';
    INSERT INTO public.secuenciales
        (punto_emision_id, tipo_comprobante, ultimo_secuencial, updated_at, ambiente)
      SELECT punto_emision_id, tipo_comprobante, ultimo_secuencial, updated_at, '2'
      FROM public.secuenciales;
    ALTER TABLE public.secuenciales ALTER COLUMN ambiente SET NOT NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.secuenciales'::regclass AND conname = 'secuenciales_ambiente_check'
  ) THEN
    ALTER TABLE public.secuenciales ADD CONSTRAINT secuenciales_ambiente_check
      CHECK (((ambiente)::text = ANY ((ARRAY['1'::character varying, '2'::character varying])::text[])));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.secuenciales'::regclass AND conname = 'secuenciales_punto_tipo_ambiente_key'
  ) THEN
    ALTER TABLE public.secuenciales ADD CONSTRAINT secuenciales_punto_tipo_ambiente_key
      UNIQUE (punto_emision_id, tipo_comprobante, ambiente);
  END IF;

  COMMENT ON TABLE public.secuenciales IS 'Control de secuenciales por punto de emisión, tipo de comprobante y ambiente';
END
$$;
