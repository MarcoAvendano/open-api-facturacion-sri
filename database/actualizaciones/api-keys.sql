-- Agrega la tabla de API keys a una base instalada antes de este cambio.
-- Las instalaciones nuevas ya la reciben de database/init.sql.
-- Se puede ejecutar más de una vez:
--   psql -U postgres -d tu_db -f database/actualizaciones/api-keys.sql

CREATE TABLE IF NOT EXISTS public.api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    nombre character varying(100) NOT NULL,
    ambiente character varying(1) NOT NULL,
    key_hash character varying(64) NOT NULL,
    key_hint character varying(20) NOT NULL,
    creado_por uuid,
    expira_at timestamp with time zone,
    ultimo_uso_at timestamp with time zone,
    revocada_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT api_keys_ambiente_check CHECK (((ambiente)::text = ANY ((ARRAY['1'::character varying, '2'::character varying])::text[]))),
    CONSTRAINT api_keys_key_hash_key UNIQUE (key_hash),
    CONSTRAINT api_keys_pkey PRIMARY KEY (id),
    CONSTRAINT api_keys_creado_por_fkey FOREIGN KEY (creado_por) REFERENCES public.usuarios(id) ON DELETE SET NULL,
    CONSTRAINT api_keys_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_api_keys_tenant_id ON public.api_keys USING btree (tenant_id);

COMMENT ON TABLE public.api_keys IS 'API keys privadas de cada tenant. Solo se guarda el SHA-256 de la key';
