-- Catálogo de clientes y productos. Para bases creadas antes de este cambio.
--   psql -v ON_ERROR_STOP=1 -d tu_db -f database/actualizaciones/catalogo-clientes-productos.sql
-- Un único bloque: es atómico y se puede repetir. Nunca borra ni modifica los
-- datos de un comprobante; solo completa sus vínculos.
--   * Crea un cliente por cada identidad de los comprobantes de producción
--     AUTORIZADOS (facturas, notas de crédito y de débito), con los datos del
--     más reciente.
--   * Vincula los comprobantes existentes con clientes y productos.
--   * No crea productos: no se sabe qué sistema emitió los comprobantes.
DO $$
BEGIN
  CREATE TABLE IF NOT EXISTS public.clientes (
      id uuid DEFAULT gen_random_uuid() NOT NULL,
      tenant_id uuid NOT NULL,
      tipo_identificacion character varying(2) NOT NULL,
      identificacion character varying(20) NOT NULL,
      razon_social character varying(300) NOT NULL,
      direccion text,
      email character varying(255),
      telefono character varying(20),
      estado character varying(10) DEFAULT 'ACTIVO' NOT NULL,
      origen character varying(10) DEFAULT 'PORTAL' NOT NULL,
      created_at timestamp with time zone DEFAULT now() NOT NULL,
      updated_at timestamp with time zone DEFAULT now() NOT NULL,
      CONSTRAINT clientes_pkey PRIMARY KEY (id),
      CONSTRAINT clientes_tenant_identificacion_key UNIQUE (tenant_id, tipo_identificacion, identificacion),
      CONSTRAINT clientes_tipo_identificacion_check CHECK (((tipo_identificacion)::text <> '07'::text)),
      CONSTRAINT clientes_identificacion_check CHECK ((((identificacion)::text <> ''::text) AND ((identificacion)::text = btrim((identificacion)::text)))),
      CONSTRAINT clientes_estado_check CHECK (((estado)::text = ANY ((ARRAY['ACTIVO'::character varying, 'INACTIVO'::character varying])::text[]))),
      CONSTRAINT clientes_origen_check CHECK (((origen)::text = ANY ((ARRAY['PORTAL'::character varying, 'API'::character varying])::text[]))),
      CONSTRAINT clientes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS public.productos (
      id uuid DEFAULT gen_random_uuid() NOT NULL,
      tenant_id uuid NOT NULL,
      codigo character varying(25) NOT NULL,
      codigo_auxiliar character varying(25),
      nombre character varying(300) NOT NULL,
      precio numeric(18,6) NOT NULL,
      codigo_porcentaje_iva character varying(4),
      estado character varying(10) DEFAULT 'ACTIVO' NOT NULL,
      origen character varying(10) DEFAULT 'PORTAL' NOT NULL,
      created_at timestamp with time zone DEFAULT now() NOT NULL,
      updated_at timestamp with time zone DEFAULT now() NOT NULL,
      CONSTRAINT productos_pkey PRIMARY KEY (id),
      CONSTRAINT productos_tenant_codigo_key UNIQUE (tenant_id, codigo),
      CONSTRAINT productos_codigo_check CHECK ((((codigo)::text <> ''::text) AND ((codigo)::text = btrim((codigo)::text)))),
      CONSTRAINT productos_precio_check CHECK ((precio >= (0)::numeric)),
      CONSTRAINT productos_estado_check CHECK (((estado)::text = ANY ((ARRAY['ACTIVO'::character varying, 'INACTIVO'::character varying])::text[]))),
      CONSTRAINT productos_origen_check CHECK (((origen)::text = ANY ((ARRAY['PORTAL'::character varying, 'API'::character varying])::text[]))),
      CONSTRAINT productos_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE
  );

  COMMENT ON TABLE public.clientes IS 'Clientes guardados de cada tenant. El comprobante conserva su propia copia de los datos';

  COMMENT ON TABLE public.productos IS 'Productos guardados de cada tenant. El comprobante conserva su propia copia de los datos';

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.comprobantes'::regclass AND conname = 'comprobantes_receptor_id_fkey'
  ) THEN
    ALTER TABLE public.comprobantes
      ADD CONSTRAINT comprobantes_receptor_id_fkey FOREIGN KEY (receptor_id) REFERENCES public.clientes(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.comprobante_detalles'::regclass AND conname = 'comprobante_detalles_producto_id_fkey'
  ) THEN
    ALTER TABLE public.comprobante_detalles
      ADD CONSTRAINT comprobante_detalles_producto_id_fkey FOREIGN KEY (producto_id) REFERENCES public.productos(id) ON DELETE SET NULL;
  END IF;

  CREATE INDEX IF NOT EXISTS idx_comprobantes_receptor_id ON public.comprobantes USING btree (receptor_id);

  CREATE INDEX IF NOT EXISTS idx_comprobante_detalles_producto_id ON public.comprobante_detalles USING btree (producto_id);

  INSERT INTO public.clientes (tenant_id, tipo_identificacion, identificacion,
    razon_social, direccion, email, telefono, origen)
  SELECT DISTINCT ON (e.tenant_id, c.receptor_tipo_identificacion, x.identificacion)
    e.tenant_id, c.receptor_tipo_identificacion, x.identificacion,
    btrim(c.receptor_razon_social, E' \t\r\n'), c.receptor_direccion,
    c.receptor_email, c.receptor_telefono,
    CASE WHEN c.tipo_sistema_externo = 'API' THEN 'API' ELSE 'PORTAL' END
  FROM public.comprobantes c
  JOIN public.emisores e ON e.id = c.emisor_id
  CROSS JOIN LATERAL (
    SELECT btrim(c.receptor_identificacion, E' \t\r\n') AS identificacion
  ) x
  WHERE e.tenant_id IS NOT NULL
    AND c.ambiente = '2' AND c.estado = 'AUTORIZADO'
    AND c.tipo_comprobante IN ('01', '04', '05')
    AND c.receptor_tipo_identificacion IN ('04', '05', '06', '08')
    AND x.identificacion <> ''
    AND btrim(c.receptor_razon_social, E' \t\r\n') <> ''
  ORDER BY e.tenant_id, c.receptor_tipo_identificacion, x.identificacion,
    c.fecha_emision DESC, c.created_at DESC, c.id DESC
  ON CONFLICT (tenant_id, tipo_identificacion, identificacion) DO NOTHING;

  UPDATE public.comprobantes c SET receptor_id = cl.id
  FROM public.emisores e, public.clientes cl
  WHERE e.id = c.emisor_id AND cl.tenant_id = e.tenant_id
    AND c.receptor_id IS NULL
    AND c.tipo_comprobante IN ('01', '04', '05')
    AND cl.tipo_identificacion = c.receptor_tipo_identificacion
    AND cl.identificacion = btrim(c.receptor_identificacion, E' \t\r\n');

  UPDATE public.comprobante_detalles d SET producto_id = p.id
  FROM public.comprobantes c, public.emisores e, public.productos p
  WHERE c.id = d.comprobante_id AND e.id = c.emisor_id
    AND p.tenant_id = e.tenant_id
    AND d.producto_id IS NULL
    AND c.tipo_comprobante IN ('01', '04')
    AND p.codigo = btrim(d.codigo_principal, E' \t\r\n');
END
$$;
