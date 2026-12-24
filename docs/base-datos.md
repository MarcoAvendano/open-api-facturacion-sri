# Base de Datos

Esquema de la base de datos PostgreSQL (Supabase) para el sistema de facturación electrónica.

---

## Tablas Principales

### `emisores`

Almacena información de los contribuyentes emisores.

| Columna                  | Tipo        | Descripción                 |
| ------------------------ | ----------- | --------------------------- |
| `id`                     | UUID        | Identificador único         |
| `ruc`                    | VARCHAR(13) | RUC del emisor (único)      |
| `tenant_id`              | UUID        | Tenant dueño del emisor     |
| `razon_social`           | VARCHAR     | Razón social                |
| `nombre_comercial`       | VARCHAR     | Nombre comercial            |
| `direccion_matriz`       | TEXT        | Dirección matriz            |
| `obligado_contabilidad`  | BOOLEAN     | Obligado a contabilidad     |
| `contribuyente_especial` | VARCHAR     | Nro. contribuyente especial |
| `activo`                 | BOOLEAN     | Estado activo               |
| `logo`                   | BYTEA       | Imagen del logo, opcional   |
| `logo_tipo`              | VARCHAR(20) | `image/png` o `image/jpeg`  |

Un RUC pertenece a un solo emisor, y un tenant tiene un solo emisor, activo o
inactivo (`emisores_tenant_id_key`). Un emisor sin tenant no cuenta y solo es
accesible para SUPERADMIN, que puede asignarlo una vez con `PUT /emisores/:id`
(`tenantId`). En bases anteriores:
`database/actualizaciones/emisor-unico-por-tenant.sql`.

El logo se guarda en la base: `logo` y `logo_tipo` son ambos nulos o ambos con
valor (`emisores_logo_check`). Se gestiona con `PUT`, `GET` y `DELETE
/emisores/:id/logo` y se imprime en el RIDE, ajustado a 180 × 60 px sin
deformarlo. En bases anteriores: `database/actualizaciones/logo-emisor.sql`.

---

### `puntos_emision`

Puntos de emisión por establecimiento.

| Columna           | Tipo       | Descripción            |
| ----------------- | ---------- | ---------------------- |
| `id`              | UUID       | Identificador único    |
| `emisor_id`       | UUID       | FK a emisores          |
| `establecimiento` | VARCHAR(3) | Código establecimiento |
| `punto_emision`   | VARCHAR(3) | Código punto emisión   |
| `direccion`       | TEXT       | Dirección del local    |
| `activo`          | BOOLEAN    | Estado activo          |

---

### `secuenciales`

Último número usado por punto de emisión, tipo de comprobante y ambiente
(`secuenciales_punto_tipo_ambiente_key`).

| Columna             | Tipo       | Descripción                      |
| ------------------- | ---------- | -------------------------------- |
| `id`                | UUID       | Identificador único              |
| `punto_emision_id`  | UUID       | FK a puntos_emision              |
| `tipo_comprobante`  | VARCHAR(2) | Código tipo (01, 04, 05, 06, 07) |
| `ultimo_secuencial` | INTEGER    | Último número usado              |
| `updated_at`        | TIMESTAMPTZ | Última modificación             |
| `ambiente`          | VARCHAR(1) | 1=Pruebas, 2=Producción          |

En bases anteriores: `database/actualizaciones/secuenciales-por-ambiente.sql`,
con la API detenida. Copia cada contador a ambos ambientes.

---

### `comprobantes`

Tabla principal de comprobantes electrónicos.

| Columna               | Tipo        | Descripción                      |
| --------------------- | ----------- | -------------------------------- |
| `id`                  | UUID        | Identificador único              |
| `emisor_id`           | UUID        | FK a emisores                    |
| `punto_emision_id`    | UUID        | FK a puntos_emision              |
| `tipo_comprobante`    | VARCHAR(2)  | Código tipo (01, 04, 05, 06, 07) |
| `ambiente`            | VARCHAR(1)  | 1=Pruebas, 2=Producción          |
| `secuencial`          | VARCHAR(9)  | Número secuencial                |
| `clave_acceso`        | VARCHAR(49) | Clave de acceso única            |
| `fecha_emision`       | DATE        | Fecha de emisión                 |
| `estado`              | VARCHAR     | Estado del comprobante           |
| `fecha_autorizacion`  | TIMESTAMPTZ | Fecha de autorización SRI        |
| `numero_autorizacion` | VARCHAR     | Número autorización SRI          |

#### Campos del Receptor

| `receptor_tipo_identificacion` | VARCHAR(2) | Tipo ID |
| `receptor_identificacion` | VARCHAR | Número ID |
| `receptor_razon_social` | VARCHAR | Razón social |
| `receptor_email` | VARCHAR | Email |

#### Campos para Notas de Crédito/Débito

| `doc_modificado_tipo` | VARCHAR(2) | Tipo doc. modificado |
| `doc_modificado_numero` | VARCHAR | Número doc. modificado |
| `doc_modificado_fecha` | DATE | Fecha doc. modificado |
| `motivo` | TEXT | Motivo de la nota |

#### Campos para Guía de Remisión

| `dir_partida` | TEXT | Dirección de partida |
| `placa` | VARCHAR | Placa del vehículo |
| `ruc_transportista` | VARCHAR | RUC transportista |
| `razon_social_transportista` | VARCHAR | Nombre transportista |
| `fecha_ini_transporte` | DATE | Fecha inicio |
| `fecha_fin_transporte` | DATE | Fecha fin |

---

### `comprobante_detalles`

Detalle de productos/servicios.

| Columna            | Tipo    | Descripción            |
| ------------------ | ------- | ---------------------- |
| `id`               | UUID    | Identificador único    |
| `comprobante_id`   | UUID    | FK a comprobantes      |
| `codigo_principal` | VARCHAR | Código del producto    |
| `descripcion`      | TEXT    | Descripción            |
| `cantidad`         | DECIMAL | Cantidad               |
| `precio_unitario`  | DECIMAL | Precio unitario        |
| `descuento`        | DECIMAL | Descuento              |
| `subtotal`         | DECIMAL | Subtotal sin impuestos |

---

### `guia_destinatarios`

Destinatarios de guías de remisión.

| Columna                            | Tipo       | Descripción         |
| ---------------------------------- | ---------- | ------------------- |
| `id`                               | UUID       | Identificador único |
| `comprobante_id`                   | UUID       | FK a comprobantes   |
| `tipo_identificacion_destinatario` | VARCHAR(2) | Tipo ID             |
| `identificacion_destinatario`      | VARCHAR    | Número ID           |
| `razon_social_destinatario`        | VARCHAR    | Razón social        |
| `dir_destinatario`                 | TEXT       | Dirección destino   |
| `email_destinatario`               | VARCHAR    | Email               |
| `motivo_traslado`                  | VARCHAR    | Motivo              |

---

### `guia_detalles`

Detalle de productos en guía de remisión.

| Columna           | Tipo    | Descripción             |
| ----------------- | ------- | ----------------------- |
| `id`              | UUID    | Identificador único     |
| `destinatario_id` | UUID    | FK a guia_destinatarios |
| `codigo_interno`  | VARCHAR | Código producto         |
| `descripcion`     | TEXT    | Descripción             |
| `cantidad`        | DECIMAL | Cantidad                |

---

### `api_keys`

API keys de cada tenant. La key completa no se guarda.

| Columna         | Tipo         | Descripción                            |
| --------------- | ------------ | -------------------------------------- |
| `id`            | UUID         | Identificador único                    |
| `tenant_id`     | UUID         | Tenant dueño; se borra con él          |
| `nombre`        | VARCHAR(100) | Nombre para reconocerla                |
| `ambiente`      | VARCHAR(1)   | `1` pruebas, `2` producción            |
| `key_hash`      | VARCHAR(64)  | SHA-256 de la key, único               |
| `key_hint`      | VARCHAR(20)  | Prefijo y últimos 4 caracteres         |
| `creado_por`    | UUID         | Usuario que la creó                    |
| `expira_at`     | TIMESTAMPTZ  | Vencimiento opcional                   |
| `ultimo_uso_at` | TIMESTAMPTZ  | Último uso, con precisión de un minuto |
| `revocada_at`   | TIMESTAMPTZ  | Momento de la revocación               |
| `created_at`    | TIMESTAMPTZ  | Creación                               |

---

### `invitaciones`

Invitaciones de un solo uso para crear usuarios. El token completo no se guarda.

| Columna       | Tipo         | Descripción                                          |
| ------------- | ------------ | ---------------------------------------------------- |
| `id`          | UUID         | Identificador único                                  |
| `email`       | VARCHAR(255) | Persona invitada; una sola invitación pendiente      |
| `rol`         | user_role    | Rol que tendrá la cuenta                             |
| `tenant_id`   | UUID         | Tenant; nulo solo para `SUPERADMIN`. Se borra con él |
| `token_hash`  | VARCHAR(64)  | SHA-256 del token, único                             |
| `creado_por`  | UUID         | Usuario que la creó                                  |
| `expira_at`   | TIMESTAMPTZ  | Vencimiento                                          |
| `aceptada_at` | TIMESTAMPTZ  | Momento en que se creó la cuenta                     |
| `anulada_at`  | TIMESTAMPTZ  | Momento de la anulación                              |
| `created_at`  | TIMESTAMPTZ  | Creación                                             |

---

### `clientes` y `productos`

Catálogo de cada tenant. Se dan de baja (`estado`), nunca se borran. `origen` es `PORTAL` o `API`.

| Tabla | Único por | Campos |
|-------|-----------|--------|
| `clientes` | `tenant_id`, `tipo_identificacion`, `identificacion` | `razon_social`, `direccion`, `email`, `telefono`. Nunca tipo `07` |
| `productos` | `tenant_id`, `codigo` | `codigo_auxiliar`, `nombre`, `precio` (sin IVA), `codigo_porcentaje_iva` |

`comprobantes.receptor_id` y `comprobante_detalles.producto_id` apuntan a ellos (`ON DELETE SET NULL`). El comprobante conserva su propia copia de los datos, que es el documento legal. `comprobantes.tipo_sistema_externo` es `API` si se emitió con API key.

En bases anteriores: `database/actualizaciones/catalogo-clientes-productos.sql`.

### `referencias_externas`

Reserva de cada `referenciaExterna`, única por `emisor_id`, `ambiente`, `tipo_comprobante` y `referencia`. `hash` resume los datos del pedido y `clave_acceso` se guarda antes de contactar al SRI. El valor queda además en `comprobantes.id_referencia_externa`.

En bases anteriores: `database/actualizaciones/referencia-externa.sql`.

## Diagrama ER

```mermaid
erDiagram
    emisores ||--o{ puntos_emision : tiene
    emisores ||--o{ comprobantes : emite
    puntos_emision ||--o{ comprobantes : genera
    comprobantes ||--o{ comprobante_detalles : contiene
    comprobantes ||--o{ guia_destinatarios : tiene
    guia_destinatarios ||--o{ guia_detalles : contiene
```
