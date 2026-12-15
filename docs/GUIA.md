# Guía de implementación

De cero a la primera factura real. Para el detalle técnico de cada pedido, ver [Protocolo](PROTOCOLO.md).

1. [Cómo funciona](#cómo-funciona)
2. [Directo o con un proveedor](#directo-o-con-un-proveedor)
3. [Qué pedir antes de empezar](#qué-pedir-antes-de-empezar)
4. [Claves, certificados y permisos](#claves-certificados-y-permisos)
5. [Punto de venta](#punto-de-venta)
6. [Configuración del servidor](#configuración-del-servidor)
7. [Orden de trabajo recomendado](#orden-de-trabajo-recomendado)
8. [Emitir sin duplicar ni perder comprobantes](#emitir-sin-duplicar-ni-perder-comprobantes)
9. [Reglas fiscales que afectan al código](#reglas-fiscales-que-afectan-al-código)
10. [Datos del cliente por CUIT o DNI](#datos-del-cliente-por-cuit-o-dni)
11. [PDF, QR y mail](#pdf-qr-y-mail)
12. [Salida a producción](#salida-a-producción)
13. [Contingencia y mantenimiento](#contingencia-y-mantenimiento)
14. [Lo que aprendimos](#lo-que-aprendimos)
15. [Fuentes](#fuentes)

## Cómo funciona

```
tu sistema ──(1) pedido firmado con el certificado──▶ WSAA    devuelve un ticket (~12 h)
           ──(2) ticket + datos del comprobante─────▶ WSFEv1  devuelve el CAE
           ──(3) PDF con CAE y código QR────────────▶ cliente
```

| Término | Qué es |
| --- | --- |
| **WSAA** | Servicio de autenticación. Recibe un pedido firmado y entrega un ticket de acceso |
| **TA** | Ticket de acceso: `token` y `sign`. Dura unas 12 horas y sirve para **un** servicio |
| **WSFEv1** (`wsfe`) | Autoriza facturas y notas. Es el principal |
| **WSFECRED** (`wsfecred`) | Dice si el receptor está obligado a recibir factura de crédito MiPyME |
| **Padrón** (`ws_sr_constancia_inscripcion`) | Datos y condición fiscal de un CUIT |
| **CAE** | Código de 14 dígitos que autoriza un comprobante. Sin CAE no hay factura |
| **Homologación** | Ambiente de pruebas de ARCA. Sin validez fiscal |
| **Serie** | CUIT + punto de venta + tipo de comprobante. Cada serie tiene su numeración |
| **Computador fiscal** | Así llama ARCA al certificado cuando se le dan permisos |

WSFEv1 recibe totales, no renglones. El detalle de lo vendido queda en tu sistema y en el PDF.

## Directo o con un proveedor

| | Directo (este repositorio) | [Afip SDK](https://afipsdk.com) |
| --- | --- | --- |
| Costo por comprobante | Ninguno | Según plan |
| Dónde está la clave privada | Solo en tu servidor | En los web services, el certificado y la clave se envían a su plataforma para autenticar |
| Dependencia | ARCA | ARCA y el proveedor |
| Trabajo inicial | Mayor | Menor |
| Lenguajes | Node/TypeScript, o el protocolo | Node, PHP, Python, Ruby, .NET, Java y API REST |
| Trámites en ARCA | A mano | Ofrece automatizar certificados, permisos y puntos de venta con la clave fiscal |
| PDF y mail | Los armás vos | Incluidos en su producto Factura SDK |

**Recomendación:** directo para un ERP o un SaaS propio que factura de forma permanente. Un proveedor conviene si hay que salir muy rápido, el volumen es chico o nadie va a mantener la integración. Evaluá con cada cliente si acepta que un tercero reciba la clave.

Sobre Afip SDK, consultado el 15/12/2026:

- Tiene un plan gratuito de web services para 1 CUIT y 1.000 pedidos por mes. El siguiente cuesta USD 25 por mes. [Precios vigentes](https://afipsdk.com/pricing).
- Permite desarrollar sin certificado propio, con un CUIT de prueba.
- Su documentación es útil aunque no uses el servicio: [certificado paso a paso](https://afipsdk.com/blog/como-obtener-certificado-para-web-services-arca/), [catálogo de web services](https://afipsdk.com/docs/web-services/catalogo/), [automatizaciones](https://afipsdk.com/docs/automations/introduction/) y [Factura SDK](https://afipsdk.com/docs/facturasdk/).
- Código: [github.com/AfipSDK](https://github.com/AfipSDK).

### Librerías para otros lenguajes

Son puntos de partida. No las auditamos en detalle: revisá licencia, mantenimiento y qué versión del manual soportan.

| Lenguaje | Librería | Licencia |
| --- | --- | --- |
| Python | [PyAfipWs](https://github.com/PyAr/pyafipws) | LGPL-3.0 |
| Python / Django | [django-afip](https://github.com/WhyNotHugo/django-afip) | ISC |
| Node | [@arcasdk/core](https://github.com/ralcorta/arcasdk) | ISC |
| Node | [facturajs](https://github.com/emilioastarita/facturajs) | MIT |
| PHP, Python, Ruby, .NET, Java, Node | [Afip SDK](https://github.com/AfipSDK) (usa su plataforma) | Según el paquete |

## Qué pedir antes de empezar

La lista para copiar y enviar está en [Checklists](CHECKLISTS.md#1-relevamiento). Lo que define el desarrollo:

- **Condición de IVA del emisor.** Responsable inscripto emite A y B. Monotributista o exento emite C, y [este módulo hay que extenderlo](#comprobantes-c).
- **A quién le vende.** Empresas (A), consumidores finales (B), grandes empresas (FCE), exterior (otro servicio).
- **Productos, servicios o ambos.** Cambia las fechas obligatorias.
- **Moneda.** Si factura en dólares, con qué cotización y en qué moneda cobra.
- **Percepciones.** Si es agente de percepción de IVA o Ingresos Brutos, es un módulo aparte con padrones provinciales.
- **Cómo factura hoy.** El punto de venta actual no se comparte con el sistema nuevo.
- **Quién tiene la clave fiscal** de la empresa y puede hacer los trámites. Suele ser lo que más demora: pedilo el primer día.

Los criterios impositivos los define el contador, por escrito.

## Claves, certificados y permisos

Son tres elementos:

| Elemento | Quién lo genera | Dónde va |
| --- | --- | --- |
| **Clave privada** (`.key`) | Vos, con OpenSSL | Secreto del servidor. No se comparte |
| **Pedido de certificado** (`.csr`) | Vos, con OpenSSL | Se sube a ARCA |
| **Certificado** (`.crt`) | ARCA, a partir del CSR | Secreto del servidor, junto a la clave |

```bash
scripts/generar-csr.sh homologacion CUIT_DE_LA_PERSONA    "Mi Empresa" MiSistema
scripts/generar-csr.sh produccion   CUIT_DE_LA_EMPRESA    "Mi Empresa" MiSistema
```

El script ejecuta lo que pide ARCA: clave RSA de 2048 bits y un CSR cuyo `serialNumber` es `CUIT` + espacio + 11 dígitos. El CSR **no** es el certificado: confundirlos es un error común.

Para comprobar que la clave y el certificado son pareja (las dos líneas tienen que ser iguales):

```bash
openssl x509 -in credenciales/produccion.crt -noout -pubkey | openssl sha256
openssl pkey -in credenciales/produccion.key -pubout | openssl sha256
openssl x509 -in credenciales/produccion.crt -noout -enddate   # vencimiento
```

### Homologación (WSASS)

1. Una **persona física** entra a ARCA con su clave fiscal. El CSR lleva el CUIT de esa persona, aunque la empresa sea otra.
2. En **Administrador de Relaciones** adhiere el servicio **WSASS – Autogestión Certificados Homologación**.
3. En WSASS, **Nuevo Certificado**: alias y contenido del CSR. Copia el certificado que aparece en pantalla.
4. **Crear autorización a servicio**, una por cada uno: `wsfe`, `wsfecred` y `ws_sr_constancia_inscripcion`. En CUIT representado va el CUIT con el que se va a probar.

### Producción

Con la clave fiscal de la empresa (o de quien la administra):

1. **Administración de Certificados Digitales** → elegir la empresa → **Agregar alias** → subir el CSR → descargar el certificado. Si el servicio no aparece, se adhiere desde Administrador de Relaciones.
2. **Administrador de Relaciones** → **elegir la empresa como representado** → **Nueva Relación** → ARCA → Web Services → servicio → representante: el **computador fiscal** (el alias creado).
3. Repetir el paso 2 para `wsfe`, `wsfecred` y `ws_sr_constancia_inscripcion`.

> El error más común es crear la relación a nombre de la persona y no de la empresa. Se ve como `600` con un mensaje sobre la lista de relaciones. Si falta asociar un servicio, WSAA responde `coe.notAuthorized`.

Un permiso recién creado puede demorar unos minutos en funcionar.

### Un certificado por cliente o uno para todos

| | Un certificado por cliente | Un certificado tuyo, con delegación |
| --- | --- | --- |
| Trámite | Cada cliente genera el suyo | Cada cliente delega el web service a tu CUIT y vos lo aceptás |
| Si se filtra la clave | Afecta a un cliente | Afecta a todos |
| Si el cliente se va | Revoca su certificado | Revoca la delegación |
| Conviene | Sistemas a medida | SaaS con muchos emisores |

Para sistemas a medida, recomendamos **uno por cliente**. Con delegación, el ticket es del certificado: se comparte entre los CUIT que representa. Si un cliente delega después de emitido el ticket, puede hacer falta esperar el siguiente.

## Punto de venta

Se crea en ARCA, en **Administración de puntos de venta y domicilios**.

- El tipo tiene que ser de **web services**: para responsables inscriptos, «RECE para aplicativo y web services». Monotributo y exentos tienen su propia opción de web services. Con otro tipo, ARCA responde `10005`.
- Uno de **Comprobantes en línea no sirve**, y al revés tampoco.
- Conviene que lo use **solo este sistema**. Si otro programa emite en la misma serie, los números se cruzan.
- El mismo punto de venta sirve para A, B, FCE y sus notas. La numeración es independiente por tipo. **La FCE no necesita otro punto de venta.**
- En nuestras pruebas, `FEParamGetPtosVenta` respondió `602` (sin datos) en homologación aunque se podía emitir. En producción, `602` indica que no hay puntos de venta para web services.
- El campo `FchBaja` puede venir como el texto `NULL`: significa que está activo.

## Configuración del servidor

| Variable | Contenido |
| --- | --- |
| `ARCA_ENV` | `homologacion` o `produccion` |
| `ARCA_CUIT` | CUIT que factura |
| Certificado y clave | Contenido PEM completo, con saltos de línea. Un par por ambiente |
| `ARCA_TICKET_KEY` | 32 bytes en Base64 (`openssl rand -base64 32`). Cifra los tickets |

- Si el panel del hosting no acepta saltos de línea, guardá el PEM en Base64 y decodificalo al iniciar.
- En la mayoría de los hostings, una variable nueva exige volver a desplegar.
- El reloj del servidor tiene que estar en hora: el pedido de ticket vence en minutos.
- El servidor puede estar en UTC, pero la **fecha del comprobante es la de Argentina**. Después de las 21 h, en UTC ya es mañana.
- Usá bases de datos separadas para pruebas y producción. Si comparten base, cada registro lleva su `environment` y los reportes, la caja y los libros de IVA excluyen homologación.

## Orden de trabajo recomendado

### 1. Probá la conexión el primer día

```bash
npm run arca:estado
```

Corrélo en tu equipo **y desde el hosting definitivo**. El servidor de facturación de producción (`servicios1.afip.gov.ar`) negocia una clave criptográfica corta que Node con OpenSSL 3 rechaza:

```
ERR_SSL_DH_KEY_TOO_SMALL — dh key too small
```

Con `fetch` se ve apenas como un «error de red». **Homologación no tiene este problema**, así que aparece recién el día de la salida. `src/arca/fetch.ts` lo resuelve: para ese único servidor excluye los cifrados DHE, y mantiene la validación del certificado y el nivel de seguridad.

En otros lenguajes con OpenSSL 3 puede pasar lo mismo. Excluí DHE de los cifrados en esa conexión (`DEFAULT:!DHE`). Bajar el nivel global con `SECLEVEL=0` también funciona, pero debilita todas las conexiones: evitalo.

### 2. Iniciá los trámites

Certificado, relaciones y punto de venta de producción pueden hacerse en paralelo al desarrollo.

### 3. Desarrollá por capas

1. Base de datos, tickets y prueba de conexión, con un mensaje por servicio.
2. Consulta al padrón y ficha del cliente.
3. Emisión de una factura simple y recuperación ante cortes.
4. Notas de crédito y débito, siempre desde la factura original.
5. FCE, dólares y percepciones, si corresponden.
6. PDF con QR, mail, permisos y reportes.

### 4. Probá cada tipo que se vaya a usar

En homologación, con la persona que va a facturar. La lista está en [Checklists](CHECKLISTS.md#2-homologación).

## Emitir sin duplicar ni perder comprobantes

Es la parte más delicada. Si se corta la conexión después de enviar, **no sabés si ARCA autorizó la factura**. Pedir otro CAE puede facturar dos veces. `src/arca/emission.ts` resuelve este flujo:

1. **Reservar la serie.** Un índice único permite una sola solicitud en curso por punto de venta y tipo.
2. **Controlar antes de enviar.** Ticket vigente, último número autorizado y fecha no anterior a la del último comprobante.
3. **Congelar y marcar.** Se guarda exactamente lo que se va a enviar, con su número y la hora, **antes** de llamar a ARCA.
4. **Enviar.** `FECAESolicitar` nunca se reintenta en forma automática.
5. **Guardar.** Con CAE, la solicitud y el comprobante se graban en una misma operación.
6. **Ante la duda, consultar.** `reconcile` busca el número en ARCA con `FECompConsultar`:

| Lo que devuelve ARCA | Resultado |
| --- | --- |
| El mismo comprobante | Se recupera su CAE |
| Claramente otro (receptor, total, fecha o moneda) | La solicitud se descarta y la serie se libera |
| Uno parecido, hubo conflicto de numeración o los datos no alcanzan para distinguirlo | Lo revisa una persona con `resolve` |
| Nada | Sigue en espera. A los diez minutos, una persona puede repetirlo con `resend`. A las 24 horas, darlo por perdido con `release` |

- **`resend`** repite el mismo comprobante con el **mismo número**. ARCA autoriza cada número una sola vez: si el primer envío había llegado, rechaza el segundo y `reconcile` recupera el CAE. Por eso no duplica.
- **Si ARCA rechaza el reenvío, la solicitud no se cierra.** El rechazo es del segundo envío; el primero quedó sin respuesta y pudo obtener el CAE.
- **`release`** cierra la solicitud en estado `released`. Para facturar de nuevo hace falta otro `id`. Si el CAE llegara después, se guarda igual y queda marcado para revisión. Antes de usarlo, revisá el comprobante en ARCA.
- **`resolve`** pide el CAE que informa ARCA y rechaza la confirmación si algún importe, fecha o comprobante asociado difiere. Las tres acciones guardan quién decidió y cuándo, en la columna `decisions`.

Programá `reconcile` cada pocos minutos para las solicitudes en `requested` o `uncertain`, y mostrá las que tienen `needs_review`.

> **El punto de venta tiene que ser exclusivo del sistema.** ARCA no devuelve ninguna referencia propia del envío. Si otro programa usa la misma serie y factura lo mismo al mismo cliente el mismo día, no hay forma de distinguir los dos comprobantes.

Además:

- Un comprobante autorizado **no se edita ni se borra**. Se corrige con una nota. La base lo impide con triggers, que no frenan al dueño de las tablas: conectá la aplicación con un rol sin `TRUNCATE` ni permisos para modificar el esquema.
- Las tablas guardan datos fiscales y el CBU sin cifrar. Limitá quién las lee, y también sus copias de seguridad y los logs de errores.
- El `id` de la solicitud se genera al abrir el formulario, no al apretar el botón. Así, un doble clic no duplica.
- Avisá si ya existe un comprobante reciente del mismo cliente por el mismo importe.
- Controlá el saldo acreditable antes de emitir una nota de crédito, y reservalo mientras está en curso.

## Reglas fiscales que afectan al código

> Resumen técnico para desarrollar. El criterio lo define el contador.

### Tipos de comprobante

La letra depende de la **condición de IVA** de las dos partes, no de si el cliente es empresa o persona. Un responsable inscripto emite A a responsables inscriptos y monotributistas, y B al resto. Además, ARCA tiene que haber [habilitado al emisor para la clase A](https://arca.gob.ar/facturacion/regimen-general/comprobantes.asp), a veces con una leyenda especial.

| | Factura | Nota de débito | Nota de crédito | Receptor |
| --- | --- | --- | --- | --- |
| **A** | 1 | 2 | 3 | Responsable inscripto o monotributista |
| **B** | 6 | 7 | 8 | Consumidor final, exento, no categorizado |
| **C** | 11 | 12 | 13 | Cualquiera, si el emisor es monotributista o exento |
| **FCE A** | 201 | 202 | 203 | Empresa obligada o adherida al régimen |

### Condición de IVA del receptor

Es obligatoria (RG 5616). Se informa en `CondicionIVAReceptorId`:

| Clase | Códigos |
| --- | --- |
| A | 1 responsable inscripto, 6 monotributo, 13 monotributista social, 16 monotributo trabajador independiente promovido |
| B | 4 exento, 5 consumidor final, 7 no categorizado, 8 proveedor del exterior, 9 cliente del exterior, 10 liberado Ley 19.640, 15 no alcanzado |

Los valores vigentes salen de `FEParamGetCondicionIvaReceptor`.

### Importes

- `ImpTotal = ImpNeto + ImpIVA + ImpTrib + ImpOpEx + ImpTotConc` (no gravado). Tiene que cerrar al centavo.
- Calculá en **centavos enteros**, nunca con decimales de punto flotante.
- El IVA se calcula sobre la suma de cada alícuota, no renglón por renglón.
- Códigos de alícuota: 3 = 0 %, 4 = 10,5 %, 5 = 21 %, 6 = 27 %, 8 = 5 %, 9 = 2,5 %.
- En la B también se informa el IVA a ARCA, aunque al cliente se le muestre el precio final.

### Fechas

| | Hacia atrás | Hacia adelante |
| --- | --- | --- |
| Productos (concepto 1) | 5 días | 5 días, sin pasar de mes |
| Servicios (2) o ambos (3) | 10 días | 10 días |
| Factura FCE | 5 días | 1 día, sin pasar de mes |
| Notas de FCE | 5 días, nunca antes que la factura asociada | — |

Son los plazos para **pedir la autorización**, no los plazos fiscales para emitir. Nunca anterior al último comprobante de la serie. Con servicios son obligatorios el período (`FchServDesde`, `FchServHasta`) y el vencimiento de pago.

### Factura de crédito electrónica (FCE MiPyME)

- Es obligatoria según las categorías de las dos partes y **desde** un monto, inclusive, que se actualiza. **No lo escribas fijo en el código:** consultá `consultarMontoObligadoRecepcion` con la fecha de emisión, también en comprobantes B. Si corresponde una FCE de una clase que tu sistema no emite, frená la factura común.
- Los remitos que se facturan tienen que estar identificados.

| Dato | Factura (201) | Notas (202, 203) |
| --- | --- | --- |
| `FchVtoPago` | Obligatorio, igual o posterior a la emisión y al día del pedido | Solo si es de anulación |
| `2101` CBU registrado en ARCA | Obligatorio | No va |
| `27` modalidad `SCA` o `ADC` | Obligatorio | No va |
| `2102` alias | Opcional | No va |
| `23` referencia comercial, hasta 50 caracteres | Opcional, varias sin repetir | Opcional |
| `22` anulación | No va | Obligatorio: `S` solo si el comprador rechazó la FCE, `N` en los demás casos |
| Comprobante asociado | Opcional (remitos) | Obligatorio, con CUIT del emisor y fecha |

Antes de emitir una nota de FCE, tu sistema tiene que controlar el estado de la factura, la moneda y el saldo: el módulo no consulta esos datos.

### Notas de crédito y débito

- Se emiten al **mismo receptor** y asociadas a la factura que corrigen ([RG 4540](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-4540-2019-326036/texto)), dentro de los 15 días corridos desde el hecho que las motiva.
- ARCA también admite asociar un período en vez de un comprobante (`PeriodoAsoc`). El módulo no lo incluye.

### Moneda extranjera

- Pesos es `PES` con cotización 1. Dólar es `DOL`. `ARS` y `USD` no son códigos válidos.
- La cotización sale de `FEParamGetCotizacion`. Fuera del rango admitido, ARCA rechaza. ARCA permite omitirla si se cobra en la misma moneda; el módulo la exige porque la necesitan el PDF y el QR.
- `CanMisMonExt` indica si se cobra en la misma moneda extranjera (`S`) o en pesos (`N`).
- Guardá también los importes en pesos: los usan los libros de IVA.

### Comprobantes C

El módulo no los emite. Para sumarlos hay que agregar los tipos 11, 12 y 13 a `types.ts` y `validation.ts`, con estas diferencias:

- No se informa IVA: sin el detalle `Iva` y con `ImpIVA`, `ImpTotConc` y `ImpOpEx` en cero.
- `ImpNeto` es el subtotal, y `ImpTotal = ImpNeto + ImpTrib`.
- Las condiciones de IVA admitidas son otras: consultalas con `ClaseCmp = C`.
- `validation.ts` trata como A todo lo que no es B y exige detalle de IVA con neto gravado: hay que separar la clase C en los dos puntos.
- Cambian también los comprobantes asociados de 12 y 13, y el PDF, que no discrimina IVA.
- La FCE C usa los tipos 211, 212 y 213, con sus propias reglas.

## Datos del cliente por CUIT o DNI

`client.padron.getPersona(cuit)` devuelve nombre, domicilio, estado y condición de IVA sugerida. El padrón informa impuestos, no la condición: 30 activo es responsable inscripto, 32 es exento y 20 es monotributo. Solo cuentan los impuestos que el padrón informa como activos. Si hay más de uno o ninguno, no se sugiere y la elige la persona. `isEstate` avisa que es una sucesión.

- **DNI:** el servicio solo acepta CUIT. `cuitCandidates(dni)` en `src/cuit.ts` arma los posibles (prefijos 20, 27, 23 y 24 con su dígito verificador) y se consultan en orden. Es una aproximación: puede no encontrar a la persona. Mostrá el nombre, pedí confirmación y, si falla, pedí el CUIT.
- Quien tiene CUIL y no CUIT llega con un aviso de error y, por lo general, con su nombre. Se le factura como consumidor final, con DNI.
- Guardá la respuesta unas 24 horas para no repetir consultas.
- **Homologación devuelve datos ficticios.** No los guardes en fichas reales.
- El padrón completa el formulario, pero la persona tiene que poder corregirlo.

## PDF, QR y mail

ARCA no entrega el PDF: lo arma tu sistema. [Comprobante en PDF](PDF.md) detalla los datos obligatorios, las leyendas, qué cambia en cada tipo y cómo usar el generador incluido. Lo esencial:

- Se genera con los datos congelados al emitir, no con la ficha actual del cliente. Se guarda, y siempre se devuelve el mismo archivo.
- Lleva CAE, vencimiento del CAE y código QR.
- En B va el bloque de transparencia fiscal. En A a un monotributista, la leyenda sobre el crédito fiscal.
- **Las observaciones y los mensajes de ARCA son internos**, salvo el código `10063` en una clase A. Se muestran en la pantalla del comprobante.

Para el mail, usá un dominio verificado (SPF y DKIM), guardá un registro de envíos y desactivá el envío automático en la primera prueba de producción.

## Salida a producción

1. Cargar el certificado y la clave de producción como secretos.
2. Cambiar `ARCA_ENV` a `produccion` y volver a desplegar.
3. Probar la conexión desde la aplicación: WSFE, puntos de venta, WSFECRED y padrón, cada uno con su resultado.
4. Confirmar que el punto de venta figure, sin bloqueo ni baja.
5. Emitir una factura real de importe bajo a un cliente conocido.
6. Verificar el QR, el PDF y la factura en **Mis Comprobantes**.
7. Si la prueba no corresponde a una venta, anularla con una nota de crédito.

Lista completa en [Checklists](CHECKLISTS.md#3-salida-a-producción).

## Contingencia y mantenimiento

- **Si ARCA no responde antes de enviar:** el borrador queda guardado y se reintenta.
- **Si el envío quedó sin respuesta, no factures esa operación por otro medio.** Puede estar autorizada: quedaría documentada dos veces. Primero hay que conocer el resultado.
- **Si la caída se prolonga:** para quien emite con CAE por web service, el [régimen de contingencia](https://www.arca.gob.ar/fe/emision-autorizacion/contingencias.asp) fija **CAEA como primera opción**, y Comprobantes en línea cuando no se puede obtener CAEA. El módulo no incluye CAEA. Definí el procedimiento con el contador antes de salir a producción.
- **Vencimiento del certificado:** figura en el propio archivo (`openssl x509 -noout -enddate`). Alertá con 30 días de anticipación. Renovarlo es generar otro CSR, subirlo al mismo alias y cambiar los secretos.
- **Cambio de `ARCA_TICKET_KEY`:** pasá la anterior como tercer argumento de `createPostgresTicketStore` durante un día. Sin ella no se puede leer el ticket vigente, y ARCA no entrega otro hasta que venza.
- **Si se filtra la clave:** revocar el certificado en ARCA, generar otro par y revisar los comprobantes emitidos.
- **Manual de ARCA:** revisar las novedades de versión. Cambian los códigos y las obligaciones.

## Lo que aprendimos

1. **La conexión a producción falla en Node aunque homologación funcione.** Se prueba el primer día, sin credenciales.
2. **No ocultar el error real.** Una prueba de conexión que dice «sin verificación» hace perder horas. Mostrá el servicio, la operación y el código.
3. **WSAA no entrega otro ticket mientras haya uno vigente** (`coe.alreadyAuthenticated`). Si pedís uno desde un script suelto en producción, el sistema puede quedar hasta 12 horas sin acceso. El ticket se guarda cifrado, compartido y con bloqueo de renovación.
4. **Cada servicio tiene su ticket y su permiso.** Que funcione `wsfe` no implica que funcione el padrón.
5. **La relación se crea a nombre de la empresa**, no de la persona.
6. **Un timeout no es un rechazo.** Se consulta; no se vuelve a emitir.
7. **Un mensaje interno no va en el comprobante del cliente.**
8. **Los códigos se contrastan con el manual vigente**, no con listas de internet ni con la memoria de nadie.
9. **El monto de la FCE se consulta**, nunca se fija en el código.
10. **Homologación no valida todo.** Deja pasar cosas que producción rechaza, y su padrón trae datos que no son reales.
11. **Un rechazo también puede dejar dudas.** Si ARCA rechaza el segundo envío, el primero pudo haberse autorizado.
12. **La consulta de ARCA no devuelve todo lo enviado.** Que falte un campo no prueba que el comprobante sea otro, y que todo coincida no siempre prueba que sea el tuyo.

## Fuentes

- [Documentación de web services](https://www.arca.gob.ar/ws/documentacion/) y [de factura electrónica](https://www.arca.gob.ar/ws/documentacion/ws-factura-electronica.asp)
- [Manual WSFEv1](https://www.arca.gob.ar/ws/documentacion/manuales/manual-desarrollador-ARCA-COMPG.pdf)
- [Manual WSAA](https://www.arca.gob.ar/ws/WSAA/WSAAmanualDev.pdf)
- [Manual WSFECRED](https://servicioscf.afip.gob.ar/facturadecreditoelectronica/documentos/Manual_Desarrollador_WSFECRED_v2.0.3.pdf)
- [Manual del padrón (constancia de inscripción)](https://www.afip.gob.ar/ws/WSCI/manual_ws_sr_ws_constancia_inscripcion.pdf)
- [Certificados](https://www.arca.gob.ar/ws/documentacion/certificados.asp) y [WSASS](https://www.arca.gob.ar/ws/WSASS/html/conceptos.html)
- [Especificación del código QR](https://www.arca.gob.ar/fe/qr/documentos/QRespecificaciones.pdf)
- [Tipos de punto de venta](https://www.arca.gob.ar/facturacion/documentos/puntos-de-venta.pdf)
