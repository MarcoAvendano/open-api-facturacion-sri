# Guía de integración con API key

Para quien conecta un sistema externo (ERP, tienda, punto de venta) y necesita emitir comprobantes electrónicos. Aquí están los pasos, un ejemplo de cada comprobante y [todos los endpoints permitidos](#endpoints-permitidos).

Crear, revocar y rotar keys lo hace un `ADMIN`: ver [Integraciones](./integraciones.md).

## Antes de empezar

Pide al `ADMIN` de la cuenta:

1. **La API key.** Define el ambiente: `sk_test_…` emite en pruebas y `sk_live_…` en producción, **con validez fiscal**.
2. **El establecimiento y el punto de emisión** que usará tu sistema (por ejemplo, `001` y `001`). La key no puede consultarlos. Para facturas no hacen falta si el emisor tiene [un único punto activo](#sin-emisor-el-configurado-en-la-cuenta).
3. Que el emisor tenga **cargado su certificado de firma**.

> Usa la key solo desde un servidor y guárdala como un secreto. Nunca la pongas en una página web ni en una app: quien la vea puede emitir a nombre del emisor.

## 1. Comprueba la conexión

Envía la key en la cabecera `X-API-Key`, sin `Authorization`:

```bash
export API_URL="http://localhost:3001"
export API_KEY="sk_test_..."

curl "$API_URL/emisores" -H "X-API-Key: $API_KEY"
```

La respuesta trae los datos del emisor que necesitas en los comprobantes (en la factura se pueden omitir). Revisa que `tieneCertificado` sea `true`.

| En `/emisores`                  | En el objeto `emisor` de la emisión                              |
| ------------------------------- | ---------------------------------------------------------------- |
| `ruc`                           | `ruc`                                                            |
| `razonSocial`                   | `razonSocial`                                                    |
| `nombreComercial`               | `nombreComercial` (opcional)                                     |
| `direccionMatriz`               | `dirMatriz`                                                      |
| `obligadoContabilidad` (`true`) | `obligadoContabilidad`: `"SI"` o `"NO"`                          |
| `contribuyenteEspecial`         | `contribuyenteEspecial` (opcional)                               |
| `agenteRetencion`               | `agenteRetencion` (opcional)                                     |
| `contribuyenteRimpe` (`true`)   | `contribuyenteRimpe`: `"CONTRIBUYENTE RÉGIMEN RIMPE"`, u omítelo |

## 2. Emite una factura

Guarda este cuerpo como `factura.json` y cambia los datos por los tuyos:

```json
{
  "referenciaExterna": "ORDEN-1042",
  "fechaEmision": "07/02/2026",
  "emisor": {
    "ruc": "1790012345001",
    "razonSocial": "MI EMPRESA S.A.",
    "dirMatriz": "Av. Amazonas N34-451, Quito",
    "establecimiento": "001",
    "puntoEmision": "001",
    "obligadoContabilidad": "SI"
  },
  "comprador": {
    "tipoIdentificacion": "05",
    "identificacion": "1710034065",
    "razonSocial": "Juan Pérez",
    "direccion": "Quito",
    "telefono": "0999999999",
    "email": "juan@example.com"
  },
  "detalles": [
    {
      "codigoPrincipal": "PROD-001",
      "descripcion": "Servicio de soporte",
      "cantidad": 2,
      "precioUnitario": 50,
      "descuento": 0,
      "impuestos": [
        {
          "codigo": "2",
          "codigoPorcentaje": "4",
          "tarifa": 15,
          "baseImponible": 100,
          "valor": 15
        }
      ]
    }
  ],
  "pagos": [{ "formaPago": "20", "total": 115 }],
  "infoAdicional": [{ "nombre": "Pedido", "valor": "1042" }]
}
```

```bash
curl -X POST "$API_URL/sri/emitir/factura" \
  -H "X-API-Key: $API_KEY" \
  -H "Content-Type: application/json" \
  -d @factura.json
```

- `baseImponible` es `cantidad × precioUnitario − descuento`. El `descuento` va en dólares, no en porcentaje.
- Los subtotales y el total los calcula la API. El impuesto de cada línea y los pagos los envías tú.
- Omite `secuencial`: la API asigna el siguiente número.
- Omite `ambiente`: se usa el de la key.
- **Un campo que no existe se rechaza con 400**; no se ignora.
- Los clientes y productos no necesitan un identificador: se vinculan por identificación y por `codigoPrincipal`. Ver [Clientes y productos](./integraciones.md#clientes-y-productos).

### Sin `emisor`: el configurado en la cuenta

En `POST /sri/emitir/factura`, con API key, puedes **omitir `emisor` por completo**. La API completa sus datos con el emisor activo de la cuenta, y el establecimiento (con su dirección como `dirEstablecimiento`) y el punto de emisión con su único punto activo de un establecimiento activo.

Si no se puede decidir responde **422**, sin emitir ni usar secuencial. El pedido es correcto: al arreglar la cuenta, repítelo sin cambiarlo.

| `error`                                                                      | Qué hacer                                    |
| ---------------------------------------------------------------------------- | -------------------------------------------- |
| ``La API key no tiene un emisor activo: configure uno o envíe `emisor` ``    | Pedir al `ADMIN` que configure el emisor     |
| `El emisor no tiene un punto de emisión activo en un establecimiento activo` | Pedir al `ADMIN` que cree o active un punto  |
| ``El emisor tiene varios puntos de emisión activos: envíe `emisor` ``        | Enviar `emisor` con el punto que corresponda |
| ``Hay varios emisores activos: envíe `emisor` ``                             | Enviar `emisor`                              |

Si envías `emisor`, se usa tal cual, como siempre. `"emisor": null` no equivale a omitirlo. Con JWT, y en los demás comprobantes y la vista previa, `emisor` sigue siendo obligatorio (`["emisor es obligatorio"]`).

## 3. Lee la respuesta

**Mira `success` y `estado`, no solo el código HTTP.** Un comprobante rechazado por el SRI también responde 201.

```json
{
  "success": true,
  "claveAcceso": "0702202601...49 dígitos",
  "estado": "AUTORIZADO",
  "fechaAutorizacion": "2026-02-07T10:00:00-05:00",
  "numeroAutorizacion": "0702202601...49 dígitos",
  "mensajes": []
}
```

Guarda `claveAcceso`: identifica el comprobante en el resto de la API.

| `estado`                                 | Significado                                                   | Qué hacer                                                                     |
| ---------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `AUTORIZADO`                             | Válido                                                        | Descargar el RIDE y el XML                                                    |
| `EN_COLA`                                | El servidor emite en segundo plano. Sin `claveAcceso` todavía | Repetir la misma petición más tarde: devuelve el comprobante cuando ya existe |
| `PENDIENTE`, `EN PROCESO`                | El SRI no respondió o aún no decide                           | Llamar a [`/sincronizar`](#actualizar-un-comprobante-pendiente)               |
| `DEVUELTA`, `NO AUTORIZADO`, `RECHAZADO` | El SRI lo rechazó; el motivo está en `mensajes`               | Corregir los datos y volver a emitir con la misma referencia                  |

## 4. Reintenta sin duplicar

Envía siempre `referenciaExterna` con tu número de orden (hasta 100 caracteres). Si la conexión se corta, **repite exactamente la misma petición**:

| Respuesta                      | Significado                                                                         |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| 201                            | Se emitió ahora                                                                     |
| 200 con `duplicado: true`      | Ya se había emitido: recibes ese comprobante                                        |
| 409, ya se usó con otros datos | La referencia pertenece a un pedido distinto. Usa otra                              |
| 409, en curso o incierto       | Espera y repite. Si trae `claveAcceso`, consúltala en `/sri/verificar/:claveAcceso` |

**Cuenta el cuerpo completo.** Cambiar cualquier campo, incluso de `comprador` o `infoAdicional`, es otro pedido (409). No cuentan el orden de las claves ni los espacios alrededor de `referenciaExterna`; omitir `ambiente` equivale a enviar el de la key.

Si omites `emisor`, los datos que completa la API no cuentan: editar el emisor entre un intento y otro no cambia el pedido. Omitirlo en un intento y enviarlo en otro sí son cuerpos distintos (409). Si entre ambos se agrega otro punto de emisión, la repetición sin `emisor` responde 400: consulta el comprobante en `GET /sri/comprobantes` antes de emitir de nuevo.

**Un fallo de conexión con el SRI puede responder 500.** No significa que no se emitió: repite **la misma petición**, con la misma referencia. Si el comprobante quedó guardado recibes 200 con `duplicado: true` y estado `PENDIENTE`; actualízalo como se indica abajo. Sin `referenciaExterna`, repetir puede duplicarlo.

Sin `referenciaExterna`, cada petición emite un comprobante nuevo. Los casos límite están en [Reintentos seguros](./integraciones.md#reintentos-seguros-referenciaexterna).

## Actualizar un comprobante pendiente

```bash
curl -X POST "$API_URL/sri/comprobantes/$CLAVE/sincronizar" -H "X-API-Key: $API_KEY"
```

Consulta la autorización en el SRI y guarda el resultado (estado, fechas, XML autorizado y eventos), **sin reenviar el XML**. Responde 200:

```json
{
  "claveAcceso": "0702202601...49 dígitos",
  "estado": "AUTORIZADO",
  "estadoAnterior": "PENDIENTE",
  "estadoSri": "AUTORIZADO",
  "actualizado": true,
  "fechaAutorizacion": "2026-02-07T15:00:00.000Z",
  "numeroAutorizacion": "0702202601...49 dígitos",
  "mensaje": "Comprobante actualizado a AUTORIZADO"
}
```

- `estadoSri: "NO EXISTE"`: el SRI no lo tiene y no se cambió nada. Puedes reenviarlo con `/reintentar`.
- Un comprobante `AUTORIZADO` se devuelve sin consultar al SRI (sin `estadoSri`).
- `errores` trae los mensajes del SRI, si los hay.
- Si no se pudo consultar al SRI responde 500 y no cambia nada: repite más tarde.

## 5. Descarga el comprobante

```bash
curl "$API_URL/sri/comprobantes/$CLAVE/ride" -H "X-API-Key: $API_KEY" -o factura.pdf
curl "$API_URL/sri/comprobantes/$CLAVE/xml"  -H "X-API-Key: $API_KEY" -o factura.xml
```

El XML está disponible cuando el comprobante queda autorizado.

## Los otros comprobantes

La respuesta, los estados y `referenciaExterna` funcionan igual que en la factura. El objeto `emisor` también es el mismo, pero aquí es obligatorio.

Para modificar una factura, `numDocModificado` sale de los dígitos 25 a 39 de su `claveAcceso` (establecimiento, punto de emisión y secuencial), con guiones: `001001000000123` → `001-001-000000123`.

### Nota de crédito

`POST /sri/emitir/nota-credito`. Devuelve o corrige una factura.

```json
{
  "referenciaExterna": "DEV-88",
  "fechaEmision": "08/02/2026",
  "emisor": {
    "ruc": "1790012345001",
    "razonSocial": "MI EMPRESA S.A.",
    "dirMatriz": "Av. Amazonas N34-451, Quito",
    "establecimiento": "001",
    "puntoEmision": "001",
    "obligadoContabilidad": "SI"
  },
  "comprador": {
    "tipoIdentificacion": "05",
    "identificacion": "1710034065",
    "razonSocial": "Juan Pérez"
  },
  "codDocModificado": "01",
  "numDocModificado": "001-001-000000123",
  "fechaEmisionDocSustento": "07/02/2026",
  "motivo": "Devolución de un servicio",
  "detalles": [
    {
      "codigoPrincipal": "PROD-001",
      "descripcion": "Servicio de soporte",
      "cantidad": 1,
      "precioUnitario": 50,
      "descuento": 0,
      "impuestos": [
        {
          "codigo": "2",
          "codigoPorcentaje": "4",
          "tarifa": 15,
          "baseImponible": 50,
          "valor": 7.5
        }
      ]
    }
  ]
}
```

### Nota de débito

`POST /sri/emitir/nota-debito`. Agrega un cargo a una factura. Lleva `motivos` en lugar de `detalles`, y los `impuestos` se calculan sobre la suma de los motivos.

```json
{
  "referenciaExterna": "MORA-15",
  "fechaEmision": "08/02/2026",
  "emisor": {
    "ruc": "1790012345001",
    "razonSocial": "MI EMPRESA S.A.",
    "dirMatriz": "Av. Amazonas N34-451, Quito",
    "establecimiento": "001",
    "puntoEmision": "001",
    "obligadoContabilidad": "SI"
  },
  "comprador": {
    "tipoIdentificacion": "05",
    "identificacion": "1710034065",
    "razonSocial": "Juan Pérez"
  },
  "codDocModificado": "01",
  "numDocModificado": "001-001-000000123",
  "fechaEmisionDocSustento": "07/02/2026",
  "motivos": [{ "razon": "Interés por mora", "valor": 10 }],
  "impuestos": [
    {
      "codigo": "2",
      "codigoPorcentaje": "4",
      "tarifa": 15,
      "baseImponible": 10,
      "valor": 1.5
    }
  ]
}
```

### Retención

`POST /sri/emitir/retencion`. `emisor` es quien retiene y `sujetoRetenido`, el proveedor. Cada elemento de `impuestos` repite los datos de la factura recibida.

```json
{
  "referenciaExterna": "RET-301",
  "fechaEmision": "08/02/2026",
  "periodoFiscal": "02/2026",
  "emisor": {
    "ruc": "1790012345001",
    "razonSocial": "MI EMPRESA S.A.",
    "dirMatriz": "Av. Amazonas N34-451, Quito",
    "establecimiento": "001",
    "puntoEmision": "001",
    "obligadoContabilidad": "SI"
  },
  "sujetoRetenido": {
    "tipoIdentificacion": "05",
    "identificacion": "1710034065",
    "razonSocial": "Juan Pérez"
  },
  "impuestos": [
    {
      "codigo": "1",
      "codigoRetencion": "303",
      "baseImponible": 100,
      "porcentajeRetener": 10,
      "valorRetenido": 10,
      "codDocSustento": "01",
      "numDocSustento": "001-001-000000456",
      "fechaEmisionDocSustento": "07/02/2026",
      "totalSinImpuestos": 100,
      "importeTotal": 115,
      "impuestosDocSustento": [
        {
          "codImpuestoDocSustento": "2",
          "codigoPorcentaje": "4",
          "baseImponible": 100,
          "tarifa": 15,
          "valorImpuesto": 15
        }
      ]
    }
  ]
}
```

### Guía de remisión

`POST /sri/emitir/guia-remision`. No lleva `fechaEmision` ni valores. `rucTransportista` debe tener 13 dígitos.

```json
{
  "referenciaExterna": "ENVIO-77",
  "fechaIniTransporte": "08/02/2026",
  "fechaFinTransporte": "09/02/2026",
  "emisor": {
    "ruc": "1790012345001",
    "razonSocial": "MI EMPRESA S.A.",
    "dirMatriz": "Av. Amazonas N34-451, Quito",
    "establecimiento": "001",
    "puntoEmision": "001",
    "obligadoContabilidad": "SI"
  },
  "dirPartida": "Bodega central, Quito",
  "tipoIdentificacionTransportista": "04",
  "rucTransportista": "1710034065001",
  "razonSocialTransportista": "Transportes Sierra",
  "placa": "ABC-1234",
  "destinatarios": [
    {
      "tipoIdentificacionDestinatario": "05",
      "identificacionDestinatario": "1710034065",
      "razonSocialDestinatario": "Juan Pérez",
      "dirDestinatario": "Av. Loja 3-21, Cuenca",
      "motivoTraslado": "Venta",
      "codDocSustento": "01",
      "numDocSustento": "001-001-000000123",
      "fechaEmisionDocSustento": "07/02/2026",
      "detalles": [
        {
          "codigoInterno": "PROD-001",
          "descripcion": "Equipo de red",
          "cantidad": 2
        }
      ]
    }
  ]
}
```

Los campos opcionales de cada comprobante están en Swagger (`/api`).

## Códigos más usados

La lista vigente la dan los endpoints de `/catalogos`.

| Campo                      | Valores                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `tipoIdentificacion`       | `04` RUC, `05` cédula, `06` pasaporte, `07` consumidor final (identificación `9999999999999`), `08` identificación del exterior |
| `impuestos[].codigo`       | `2` IVA, `3` ICE, `5` IRBPNR. En retenciones: `1` renta, `2` IVA, `6` ISD                                                       |
| `codigoPorcentaje` del IVA | `0` 0%, `4` 15%, `5` 5%, `6` no objeto, `7` exento                                                                              |
| `formaPago`                | `01` sin sistema financiero, `16` tarjeta de débito, `19` tarjeta de crédito, `20` otros con sistema financiero                 |
| Fechas al emitir           | `dd/mm/aaaa`. Al filtrar comprobantes: `aaaa-mm-dd`                                                                             |

## Endpoints permitidos

Son los únicos que aceptan una API key. Cualquier otro responde 403.

### Emitir

| Método | Endpoint                    | Uso                                                                           |
| ------ | --------------------------- | ----------------------------------------------------------------------------- |
| `POST` | `/sri/emitir/factura`       | Emitir una factura                                                            |
| `POST` | `/sri/emitir/nota-credito`  | Emitir una nota de crédito                                                    |
| `POST` | `/sri/emitir/nota-debito`   | Emitir una nota de débito                                                     |
| `POST` | `/sri/emitir/retencion`     | Emitir un comprobante de retención                                            |
| `POST` | `/sri/emitir/guia-remision` | Emitir una guía de remisión                                                   |
| `POST` | `/sri/preview/factura`      | Ver el XML de una factura sin firmarla ni enviarla. Exige `secuencial`        |
| `POST` | `/sri/validar`              | Validar la estructura de un XML firmado (`multipart/form-data`, campo `file`) |

### Consultar

| Método | Endpoint                              | Uso                                                                      |
| ------ | ------------------------------------- | ------------------------------------------------------------------------ |
| `GET`  | `/sri/comprobantes`                   | Listar los del ambiente de la key                                        |
| `GET`  | `/sri/comprobantes/:claveAcceso`      | Ver un comprobante con su detalle                                        |
| `GET`  | `/sri/comprobantes/:claveAcceso/xml`  | Descargar el XML autorizado                                              |
| `GET`  | `/sri/comprobantes/:claveAcceso/ride` | Descargar el RIDE en PDF                                                 |
| `GET`  | `/sri/verificar/:claveAcceso`         | Comparar el estado en el SRI con el guardado. No modifica el comprobante |
| `GET`  | `/sri/autorizar/:claveAcceso`         | Consultar la autorización en el SRI, con el XML autorizado               |

Filtros de `/sri/comprobantes`: `rucEmisor`, `identificacionComprador`, `tipoComprobante` (`01` factura, `04` nota de crédito, `05` nota de débito, `06` guía, `07` retención), `estado`, `ambiente`, `fechaDesde`, `fechaHasta`, `establecimiento`, `puntoEmision`, `page`, `limit` (hasta 100) y `cursor`.

### Reintentar y anular

| Método  | Endpoint                                             | Uso                                                                                                   |
| ------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `POST`  | `/sri/comprobantes/:claveAcceso/sincronizar`         | Consultar la autorización y guardar el resultado, sin reenviar                                        |
| `POST`  | `/sri/comprobantes/:claveAcceso/reintentar`          | Reenviar **el mismo XML** si está `DEVUELTA`, `RECHAZADO`, `PENDIENTE` o `EN PROCESO`                 |
| `PATCH` | `/sri/comprobantes/:claveAcceso/anular`              | Anular uno que **no** esté autorizado, hasta el día 7 del mes siguiente. No aplica a consumidor final |
| `POST`  | `/sri/comprobantes/:claveAcceso/solicitud-anulacion` | Pedir la anulación de una retención, nota de crédito o nota de débito. Cuerpo: `{ "motivo": "…" }`    |
| `GET`   | `/sri/anulaciones/:solicitudId`                      | Ver el estado de una solicitud                                                                        |
| `POST`  | `/sri/anulaciones/:solicitudId/responder`            | Registrar la respuesta del receptor. Cuerpo: `{ "respuesta": "ACEPTADA" }` o `"RECHAZADA"`            |

Una factura ya autorizada no se anula por la API: se emite una nota de crédito.

### Emisores y catálogos

| Método | Endpoint                          | Uso                                               |
| ------ | --------------------------------- | ------------------------------------------------- |
| `GET`  | `/emisores`                       | Listar los emisores de la cuenta                  |
| `GET`  | `/emisores/:id`                   | Ver un emisor                                     |
| `GET`  | `/catalogos/impuestos`            | Códigos y tarifas de IVA, ICE e IRBPNR            |
| `GET`  | `/catalogos/retenciones`          | Códigos y porcentajes de retención de renta e IVA |
| `GET`  | `/catalogos/formas-pago`          | Formas de pago                                    |
| `GET`  | `/catalogos/tipos-identificacion` | Tipos de identificación                           |
| `GET`  | `/catalogos/documentos-sustento`  | Documentos de sustento                            |
| `GET`  | `/catalogos/motivos-traslado`     | Motivos de traslado para guías                    |

## Errores

Todos tienen la misma forma. En los errores de validación, `error` es una lista:

```json
{
  "success": false,
  "error": ["La fecha debe tener el formato dd/mm/yyyy"]
}
```

| Código | Causa                                                                                 | Qué hacer                                                   |
| ------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `400`  | Datos inválidos, campo desconocido, código fuera de catálogo o emisor sin certificado | Corregir. Repetir igual dará el mismo error                 |
| `401`  | Key inválida, revocada o vencida, o enviada junto con `Authorization`                 | Revisar la key                                              |
| `403`  | Endpoint no permitido, ambiente distinto al de la key o emisor de otra cuenta         | Revisar la ruta, el ambiente y el RUC                       |
| `404`  | El comprobante no existe, o su XML aún no está disponible                             | Revisar la clave de acceso                                  |
| `409`  | Conflicto con `referenciaExterna`                                                     | Ver [Reintenta sin duplicar](#4-reintenta-sin-duplicar)     |
| `422`  | Se omitió `emisor` y la cuenta no tiene un único emisor y punto de emisión activos    | Ver [Sin `emisor`](#sin-emisor-el-configurado-en-la-cuenta) |
| `429`  | Demasiadas peticiones                                                                 | Esperar y repetir                                           |
| `500`  | Error del servidor o del SRI                                                          | Repetir con la misma `referenciaExterna`                    |

Límites por key: 10 facturas por minuto y, en los demás endpoints, 100 peticiones por minuto salvo que el servidor configure otro valor.

## Correo

La API **no envía correos**. El `email` del comprador solo viaja en el comprobante: entrega tú el RIDE y el XML.

## Antes de pasar a producción

- [ ] Probaste cada comprobante que vas a usar con una key `sk_test_`.
- [ ] Todas las emisiones llevan `referenciaExterna`.
- [ ] Tu sistema decide por `success` y `estado`, y guarda `claveAcceso`.
- [ ] Manejas los errores 409 y 429.
- [ ] La key `sk_live_` está solo en el servidor.
