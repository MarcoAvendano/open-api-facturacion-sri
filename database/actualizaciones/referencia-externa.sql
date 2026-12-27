-- Referencia externa de las emisiones. Para bases creadas antes de este cambio.
--   psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/referencia-externa.sql
-- Se puede repetir y no toca ningún dato existente.

CREATE TABLE IF NOT EXISTS public.referencias_externas (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    emisor_id uuid NOT NULL,
    ambiente character varying(1) NOT NULL,
    tipo_comprobante character varying(2) NOT NULL,
    referencia character varying(100) NOT NULL,
    hash character varying(64) NOT NULL,
    clave_acceso character varying(49),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    en_cola boolean DEFAULT false NOT NULL,
    CONSTRAINT referencias_externas_pkey PRIMARY KEY (id),
    CONSTRAINT referencias_externas_referencia_key UNIQUE (emisor_id, ambiente, tipo_comprobante, referencia),
    CONSTRAINT referencias_externas_emisor_id_fkey FOREIGN KEY (emisor_id) REFERENCES public.emisores(id) ON DELETE CASCADE
);

-- Bases que ejecutaron la primera versión de este archivo
ALTER TABLE public.referencias_externas ADD COLUMN IF NOT EXISTS en_cola boolean DEFAULT false NOT NULL;

COMMENT ON TABLE public.referencias_externas IS 'Reserva de cada referenciaExterna: impide emitir dos veces el mismo pedido de otro sistema';
