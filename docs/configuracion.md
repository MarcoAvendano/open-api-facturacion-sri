# Configuración del Proyecto

## Variables de Entorno

### Configuración Principal

| Variable       | Descripción              | Ejemplo                      |
| -------------- | ------------------------ | ---------------------------- |
| `NODE_ENV`     | Ambiente de Node.js      | `development` / `production` |
| `PORT`         | Puerto del servidor      | `3001`                       |
| `PUBLIC_URL`   | URL pública de la API    | `https://api.dominio.com`    |

### Base de Datos (PostgreSQL)

| Variable                    | Descripción                         | Obligatorio |
| --------------------------- | ----------------------------------- | ----------- |
| `DB_HOST`                   | Host de PostgreSQL                  | ✅          |
| `DB_PORT`                   | Puerto de PostgreSQL                | ✅          |
| `DB_NAME`                   | Nombre de la base de datos          | ✅          |
| `DB_USER`                   | Usuario de la base de datos         | ✅          |
| `DB_PASSWORD`               | Contraseña de la base de datos      | ✅          |
| `DB_SSL`                    | Habilitar SSL para la conexión      | ❌          |
| `DB_POOL_MAX`               | Máx. conexiones en el pool          | ❌          |
| `DB_SLOW_QUERY_THRESHOLD_MS`| Umbral para loguear queries lentas  | ❌          |

### Redis (BullMQ + Cache)

| Variable             | Descripción                | Obligatorio |
| -------------------- | -------------------------- | ----------- |
| `REDIS_HOST`         | Host de Redis              | ✅          |
| `REDIS_PORT`         | Puerto de Redis            | ❌          |
| `REDIS_PASSWORD`     | Contraseña de Redis        | ❌          |
| `CACHE_TTL_SECONDS`  | Tiempo de vida de caché    | ❌          |

### Seguridad

| Variable          | Descripción                        | Obligatorio |
| ----------------- | ---------------------------------- | ----------- |
| `JWT_SECRET`      | Semilla para JWT (32+ chars)       | ✅          |
| `ENCRYPTION_KEY`  | Clave AES-256 (32 chars mín.)      | ✅          |
| `ENCRYPTION_SALT` | Salt para cifrado                  | ✅          |

### Carbone (Motor RIDE)

| Variable             | Descripción                  | Obligatorio |
| -------------------- | ---------------------------- | ----------- |
| `CARBONE_API`        | URL del servidor Carbone     | ✅          |
| `CARBONE_DEBUG`      | Habilitar debug de Carbone   | ❌          |
| `CARBONE_CONVERT_TO` | Formato de salida (pdf, etc) | ❌          |

### SRI Ecuador

| Variable                 | Descripción                    | Valores                                |
| ------------------------ | ------------------------------ | -------------------------------------- |
| `SRI_ENVIRONMENT`        | Ambiente del SRI               | `development` (pruebas) / `production` |
| `SRI_RECEPTION_WSDL`     | WSDL de recepción. Obligatoria | No puede estar vacía: la API no arranca |
| `SRI_AUTHORIZATION_WSDL` | WSDL de autorización. Obligatoria | No puede estar vacía: la API no arranca |
| `SRI_RECEPCION_TIMEOUT_MS`    | Límite de cada llamada de recepción, incluida la carga del WSDL    | Milisegundos; por defecto `30000` |
| `SRI_AUTORIZACION_TIMEOUT_MS` | Límite de cada consulta de autorización, incluida la carga del WSDL | Milisegundos; por defecto `60000` |

Las dos variables WSDL son obligatorias, pero las URLs que se usan hoy son las oficiales del SRI según el ambiente de cada comprobante; su valor no las cambia.

El límite es por llamada. La recepción se reintenta (`SRI_RECEPCION_RETRIES`, 3 por defecto), así que una emisión puede tardar varias veces ese valor. Si la recepción no responde, el comprobante queda `PENDIENTE`; si falla la consulta de autorización, se trata como cualquier otro error de esa consulta.

### Archivos generados y subidos

| Variable              | Descripción                                              | Obligatorio |
| --------------------- | -------------------------------------------------------- | ----------- |
| `PDF_URL_TTL_SECONDS` | Vigencia en segundos de los enlaces firmados de `/pdfs`. Entero positivo; por defecto `86400`. Con otro valor la API no arranca | ❌ |

### Directorios

| Variable        | Descripción                       |
| --------------- | --------------------------------- |
| `TEMPLATES_DIR` | Ruta a carpeta de plantillas      |
| `PDFS_DIR`      | Ruta a carpeta de PDFs generados  |
| `CERTS_DIR`     | Ruta a carpeta de certificados P12|
| `XMLS_DIR`      | Ruta a carpeta de XMLs SRI        |

---

## Ambientes SRI

El ambiente de cada comprobante es el `ambiente` del pedido; si se omite, el de la API key o, sin key, el del emisor. Ese valor decide el endpoint y el secuencial. `SRI_ENVIRONMENT` no decide el ambiente de lo que se emite por la API.

### Pruebas (development)

```
SRI_ENVIRONMENT=development
```

- Endpoint: `celcer.sri.gob.ec`
- Ambiente XML: `1`
- Comprobantes **NO válidos** fiscalmente

### Producción

```
SRI_ENVIRONMENT=production
```

- Endpoint: `cel.sri.gob.ec`
- Ambiente XML: `2`
- Comprobantes **válidos** fiscalmente ⚠️

---

## Ejemplo de Archivo .env

```bash
# Servidor
NODE_ENV=development
PORT=3001
PUBLIC_URL=http://localhost:3001

# Carbone API
CARBONE_API=http://your-carbone-server:3000

# Directorios
TEMPLATES_DIR=../templates
PDFS_DIR=../pdfs
CERTS_DIR=../certs
XMLS_DIR=../xmls

# Base de Datos PostgreSQL
DB_HOST=localhost
DB_PORT=5432
DB_NAME=db_sri
DB_USER=postgres
DB_PASSWORD=your-password

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379

# Seguridad
JWT_SECRET=your-jwt-secret-key-32bytes-here
ENCRYPTION_KEY=your-32-byte-encryption-key-here

# SRI
SRI_ENVIRONMENT=development
SRI_RECEPTION_WSDL=https://celcer.sri.gob.ec/comprobantes-electronicos-ws/RecepcionComprobantesOffline?wsdl
SRI_AUTHORIZATION_WSDL=https://celcer.sri.gob.ec/comprobantes-electronicos-ws/AutorizacionComprobantesOffline?wsdl
```

> **Nota:** Consulta el archivo [.env.example](../.env.example) para la lista completa de variables disponibles.

---

## Archivos de Configuración

| Archivo            | Uso                       |
| ------------------ | ------------------------- |
| `.env.example`     | Plantilla de referencia   |
| `.env.development` | Desarrollo local          |
| `.env.production`  | Producción                |
| `.env.docker`      | Docker con docker-compose |
