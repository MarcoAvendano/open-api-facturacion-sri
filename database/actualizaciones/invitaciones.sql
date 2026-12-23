-- Agrega la tabla de invitaciones a una base instalada antes de este cambio.
-- Las instalaciones nuevas ya la reciben de database/init.sql.
-- Se puede ejecutar más de una vez:
--   psql -U postgres -d tu_db -f database/actualizaciones/invitaciones.sql

CREATE TABLE IF NOT EXISTS public.invitaciones (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email character varying(255) NOT NULL,
    rol public.user_role NOT NULL,
    tenant_id uuid,
    token_hash character varying(64) NOT NULL,
    creado_por uuid,
    expira_at timestamp with time zone NOT NULL,
    aceptada_at timestamp with time zone,
    anulada_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invitaciones_token_hash_key UNIQUE (token_hash),
    CONSTRAINT invitaciones_pkey PRIMARY KEY (id),
    CONSTRAINT invitaciones_creado_por_fkey FOREIGN KEY (creado_por) REFERENCES public.usuarios(id) ON DELETE SET NULL,
    CONSTRAINT invitaciones_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS invitaciones_email_pendiente_key ON public.invitaciones USING btree (lower((email)::text)) WHERE ((aceptada_at IS NULL) AND (anulada_at IS NULL));

COMMENT ON TABLE public.invitaciones IS 'Invitaciones de un solo uso para crear usuarios. Solo se guarda el SHA-256 del token';
