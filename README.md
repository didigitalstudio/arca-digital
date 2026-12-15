# arca-digital

Guía completa y módulo TypeScript para sumar **factura electrónica argentina** (ARCA, ex AFIP) a un ERP, un SaaS o cualquier sistema propio. Se conecta directo a los web services oficiales, sin intermediarios ni costo por comprobante.

Reúne lo que hizo falta para llevar a producción una integración real: los trámites, las claves, el protocolo, las reglas fiscales, los errores y los problemas que no figuran en los manuales.

## Qué trae

| Parte | Para qué |
| --- | --- |
| [Guía de implementación](docs/GUIA.md) | Todo el proceso, de los datos que hay que pedir hasta la primera factura real |
| [Protocolo](docs/PROTOCOLO.md) | Los pedidos XML uno por uno, para implementarlo en **cualquier lenguaje** |
| [Comprobante en PDF](docs/PDF.md) | Qué datos, leyendas y QR lleva cada tipo de comprobante, y qué norma lo pide |
| [Errores](docs/ERRORES.md) | Qué significa cada error y qué hacer |
| [Checklists](docs/CHECKLISTS.md) | Relevamiento, homologación, salida a producción y mantenimiento |
| [`src/arca`](src/arca) | Cliente de WSAA, WSFEv1, WSFECRED y padrón, emisión segura y QR |
| [`src/pdf`](src/pdf) | Generador del PDF, con leyendas, transparencia fiscal y código QR |
| [`sql/001_arca.sql`](sql/001_arca.sql) | Tablas de PostgreSQL para tickets, solicitudes y comprobantes |
| [`scripts`](scripts) y [`examples`](examples) | Generar el certificado, probar la conexión y emitir en homologación |

## Qué cubre el módulo

| Cubre | Queda afuera (la guía indica por dónde seguir) |
| --- | --- |
| Factura, nota de débito y nota de crédito **A** y **B** | Comprobantes **C** (emisor monotributista o exento) y M |
| Factura de crédito electrónica MiPyME (FCE) **A** y sus notas | FCE B y C |
| Pesos y dólares | Otras monedas, factura de exportación (WSFEX) |
| Consulta de CUIT y DNI en el padrón, con condición de IVA sugerida | Detalle de renglones ante ARCA (WSMTXCA) |
| Consulta de obligación de FCE (WSFECRED) | Aceptación o rechazo de FCE recibidas |
| Numeración, idempotencia y recuperación del CAE ante cortes | CAEA |
| PDF con código QR, leyendas y cláusulas de los tipos que emite | Envío por mail y pantallas |

También hay reglas que el módulo no controla porque dependen de tu sistema: el saldo de una factura al hacer una nota, el estado de una FCE y las percepciones.

Si el emisor es **monotributista**, necesitás comprobantes C: hay que extender los tipos y la validación ([qué cambia](docs/GUIA.md#comprobantes-c)).

## Lenguajes y entornos

- **TypeScript o JavaScript:** usás el código de este repositorio. Requiere Node 22.12 o posterior. Sirve en Next.js, Express, Fastify, NestJS y funciones serverless con Node. El código va siempre en el **servidor**, nunca en el navegador.
- **Cloudflare Workers:** la firma, el XML y los clientes usan APIs web estándar. Reemplazá `fetch.ts` por el `fetch` nativo y activá `nodejs_compat` para el almacén de tickets y la emisión.
- **PHP, Python, C#, Java, Ruby, Go u otro:** seguí [Protocolo](docs/PROTOCOLO.md), que muestra cada paso con OpenSSL y XML. La guía, las checklists y el esquema SQL sirven igual. También hay [librerías para otros lenguajes](docs/GUIA.md#librerías-para-otros-lenguajes).
- **Base de datos:** el SQL es de PostgreSQL (Neon, Supabase, RDS o propio). El código recibe una función `query`, así que funciona con `pg`, Drizzle, Prisma u otro acceso.

## Empezar

```bash
git clone https://github.com/didigitalstudio/arca-digital.git
cd arca-digital
npm ci
npm test                # no se conecta a ARCA
npm run arca:estado     # prueba la conexión, sin certificado
```

Si `arca:estado` informa `producción con fetch común FALLA`, tu equipo necesita la conexión especial que ya trae `fetch.ts`. [Por qué pasa](docs/GUIA.md#1-probá-la-conexión-el-primer-día).

### Emitir la primera factura de prueba

1. Generá la clave y el pedido de certificado, con el CUIT de la persona que va a entrar a ARCA:

   ```bash
   scripts/generar-csr.sh homologacion CUIT_DE_LA_PERSONA "Mi Empresa" MiSistema
   ```

2. Entrá a ARCA con la clave fiscal de esa persona, abrí **WSASS**, subí el `.csr` y guardá el certificado como `credenciales/homologacion.crt`. Autorizalo para el servicio `wsfe`. [Paso a paso](docs/GUIA.md#homologación-wsass).
3. Copiá `.env.example` como `.env` y completalo. `ARCA_TICKET_KEY` se genera con `openssl rand -base64 32`.
4. Corré `npm run ejemplo:emitir`. Devuelve el número y el CAE, sin validez fiscal. Si queda `uncertain`, repetí el comando con el id que muestra.
5. Corré `npm run ejemplo:pdf -- ID` para generar el PDF.

## Usarlo en tu proyecto

Copiá `src/arca`, `src/pdf` y `src/cuit.ts`, aplicá `sql/001_arca.sql` e instalá las dependencias:

```bash
npm install pkijs@3.4.3 asn1js@3.1.0 pdf-lib@1.17.1 qrcode@1.5.4
npm install -D @types/qrcode@1.5.6
```

```ts
import { createArcaClient } from './arca';
import { createEmitter } from './arca/emission';
import { arcaFetch } from './arca/fetch';
import { createPostgresTicketStore, type Query } from './arca/ticket-store';
import { assertVoucherDocument } from './pdf/document';

// pool: tu conexión de `pg`. certificatePem y privateKeyPem: los PEM, desde tus secretos.
const query: Query = (text, params) => pool.query(text, params).then((r) => r.rows);
const environment = 'produccion';
const cuit = process.env.ARCA_CUIT!;

const client = createArcaClient(
  { environment, cuit, certificatePem, privateKeyPem },
  { ticketStore: createPostgresTicketStore(query, process.env.ARCA_TICKET_KEY!), fetch: arcaFetch },
);

// Datos del cliente a partir del CUIT
const persona = await client.padron.getPersona(cuitDelCliente);

// Emisión: el id lo genera tu sistema y evita duplicados
const emitter = createEmitter({ client, query, check: assertVoucherDocument });
const resultado = await emitter.emit({ id, voucher, document });
```

| Estado | Significa | Qué hacer |
| --- | --- | --- |
| `authorized` | Tiene CAE | [Generar el PDF](docs/PDF.md#usar-el-generador) |
| `rejected` | ARCA lo rechazó | Corregir y emitir con un `id` nuevo |
| `cancelled` | No se envió | Reintentar con el mismo `id` |
| `uncertain` | No se sabe si ARCA lo autorizó | Llamar a `reconcile(id)`. **No emitir otro.** Si sigue sin aparecer, [`resend` o `release`](docs/GUIA.md#emitir-sin-duplicar-ni-perder-comprobantes) |
| `requested` | Está en curso | Esperar. Si quedó colgado, `reconcile(id)` |
| `released` | Una persona lo dio por perdido | Emitir con un `id` nuevo |

## Seguridad

- La clave privada permite facturar en nombre de la empresa. Va como secreto del servidor, nunca en el repositorio, el navegador, un mail o un chat.
- El ticket de acceso también es una credencial: se guarda cifrado.
- Usá claves y certificados distintos para homologación y producción, y para cada cliente.
- `.gitignore` ya excluye `.env`, `credenciales/` y los archivos de certificados.

## Alcance y responsabilidad

Las pruebas automáticas simulan las respuestas de ARCA. La conexión con los dos ambientes está verificada, pero **este módulo, en su versión actual, no emitió comprobantes reales en homologación**: hacelo con cada tipo que vayas a usar antes de salir a producción.

La información está contrastada con el manual WSFEv1 v4.8 (01/12/2026) y revisada en diciembre de 2026. Las normas, los montos y los códigos cambian: verificá la [documentación oficial](https://www.arca.gob.ar/ws/documentacion/) y validá el criterio fiscal con un contador antes de emitir. Este proyecto no está afiliado a ARCA.

## Licencia

[MIT](LICENSE): podés usarlo, modificarlo y distribuirlo, también en proyectos comerciales, si conservás el aviso de copyright. Se entrega sin garantías.
