# El comprobante en PDF

Al facturar por web service, ARCA autoriza los datos y tu sistema arma el PDF. Esta página lista qué tiene que llevar, dónde va cada dato y qué norma lo pide. El generador de referencia está en [`src/pdf/voucher-pdf.ts`](../src/pdf/voucher-pdf.ts).

> Revisado en diciembre de 2026. El contador tiene que aprobar el modelo antes de la primera factura real.

## Dónde va cada dato

Ubicación según la [RG 1415 actualizada](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-1415-2003-81316/actualizacion), Anexo II, y los modelos de la [RG 4291](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-4291-2018-313088/actualizacion), artículo 15:

```
┌──────────────────────────────┬───┬──────────────────────────────┐
│ Logo · Nombre de fantasía    │ A │ FACTURA                      │
│ Razón social                 │Cód│ Nº 00003-00000124            │
│ Domicilio comercial          │ 01│ Lugar y fecha de emisión     │
│ Condición frente al IVA      └─┬─┘ CUIT · Ingresos Brutos       │
│                                │   Inicio de actividades        │
├────────────────────────────────┴────────────────────────────────┤
│ Receptor: nombre, CUIT o DNI, condición de IVA, domicilio        │
│ Condición de venta · Período · Vencimiento · Referencias         │
├─────────────────────────────────────────────────────────────────┤
│ Detalle · Cantidad · Precio unitario · IVA (solo A) · Importe    │
├─────────────────────────────────────────────────────────────────┤
│                              Neto · IVA por alícuota · Tributos  │
│                              IMPORTE TOTAL                       │
│ Observaciones · Datos de pago · Leyendas                         │
├─────────────────────────────────────────────────────────────────┤
│ [QR]  Transparencia fiscal (solo B)       CAE Nº                 │
│                                           Fecha de Vto. de CAE   │
└─────────────────────────────────────────────────────────────────┘
```

## Qué lleva

**Emisor**
- [ ] Razón social (y nombre de fantasía, si tiene)
- [ ] Domicilio comercial
- [ ] CUIT
- [ ] Número de Ingresos Brutos, o la condición de no contribuyente
- [ ] Condición frente al IVA
- [ ] Fecha de inicio de actividades, del local o del punto de venta

**Comprobante**
- [ ] Letra destacada en el centro y código del tipo
- [ ] Punto de venta y número
- [ ] Fecha de emisión
- [ ] CAE y su vencimiento
- [ ] Código QR

**Receptor**

| Receptor | Nombre | Domicilio | Documento |
| --- | --- | --- | --- |
| Clase A | Sí | Sí | CUIT |
| Exento, no alcanzado o no categorizado (B) | Sí | Sí | CUIT |
| Consumidor final por menos de $10.000.000 | Opcional | Opcional | Opcional. Si pide el CUIT para deducir Ganancias, va siempre |
| Consumidor final desde $10.000.000 | Confirmalo con el contador | Confirmalo con el contador | CUIT, CUIL, CDI, DNI o documento extranjero |

- [ ] Condición frente al IVA, en todos los casos

El monto es el de la [RG 5866/2026](https://www.argentina.gob.ar/normativa/nacional/norma-427092/texto) y cambia por resolución. En el código es `CONSUMER_ID_THRESHOLD`.

**Operación**
- [ ] Descripción, cantidad, precio unitario, bonificación y total
- [ ] Condición de venta
- [ ] Remitos vinculados, si hay
- [ ] Tipo de cambio, si es en moneda extranjera
- [ ] Todo concepto que modifique el total

## Qué cambia según el caso

| Caso | Qué agregar o cambiar |
| --- | --- |
| **Clase A** | Precios **sin** IVA. IVA discriminado por alícuota, con su monto. Percepciones y otros tributos por separado |
| **Clase A a monotributista** | Leyenda sobre el crédito fiscal (abajo) |
| **Clase B** | Precios **con** IVA incluido, y el bloque de transparencia fiscal |
| **Clase A con habilitación especial** | Leyenda en la cabecera, por ejemplo «PAGO EN CBU INFORMADA» (`headerLegend`). El tipo de comprobante no la indica: depende de cómo ARCA habilitó al emisor. Los tipos 51, 52 y 53 quedan fuera del módulo |
| **Consumidor final** | Leyenda «A CONSUMIDOR FINAL» |
| **Servicios** | Período facturado y vencimiento para el pago |
| **Nota de crédito o débito** | Comprobante asociado: tipo, número y fecha. Conviene agregar el motivo |
| **FCE MiPyME** | Nombre completo, lugar de emisión, vencimiento, CBU, modalidad SCA o ADC, importe en **números y letras**, remitos, norma de cada percepción y [cláusulas](#factura-de-crédito-electrónica-fce) |
| **Nota de FCE** | Marca de anulación: S o N |
| **Moneda extranjera** | Moneda, tipo de cambio de emisión, equivalente en pesos a esa cotización y en qué moneda se cancela |
| **Clase C** | Sin discriminar IVA en ningún caso. El generador no la incluye |
| **Homologación o borrador** | Marca de agua «Sin validez fiscal» en todas las hojas |

## Leyendas

### Factura A a un monotributista

> El crédito fiscal discriminado en el presente comprobante, sólo podrá ser computado a efectos del Régimen de Sostenimiento e Inclusión Fiscal para Pequeños Contribuyentes de la Ley Nº 27.618

La exige la RG 1415, artículo 15, inciso a), con el texto de la [RG 5003/2021](https://biblioteca.afip.gob.ar/dcp/REAG01005003_2021_05_31), artículo 20.

ARCA avisa con el código `10217` si el receptor está activo en Monotributo, aunque en tu ficha figure otra cosa. En ese caso la leyenda va igual. El manual WSFEv1 v4.8 redacta ese aviso con otras palabras («Procedimiento permanente de transición al Régimen General»). Es el texto de la respuesta del servicio; el que pide la resolución para el comprobante es el de arriba. **Confirmalo con el contador.**

### Factura A cuyo IVA no se puede computar

Si ARCA autoriza una A con la observación `10063`, el receptor no está activo en IVA ni en Monotributo. El impuesto no es computable y **el código tiene que figurar en el comprobante** ([RG 4291](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-4291-2018-313088/actualizacion), artículos 12 y 14, inciso c). Es la excepción a la regla de no imprimir avisos de ARCA. El texto del generador es propio:

> Código 10063: el impuesto discriminado en este comprobante no puede computarse como crédito fiscal (RG 4291, art. 12).

### Factura de crédito electrónica (FCE)

El artículo 5 de la [Ley 27.440](https://www.argentina.gob.ar/normativa/nacional/ley-27440-310084/texto) pide que la factura exprese tres consecuencias: que se considera aceptada si vence el plazo sin rechazo, que constituye título ejecutivo y que la aceptación implica conformidad para transferir la información a terceros. El generador las imprime con `fceClauses`, solo en la factura (201).

El plazo es de 21 días corridos desde el 01/11/2025 hasta el 31/10/2027 (resoluciones 219/2025 y [424/2026](https://www.argentina.gob.ar/normativa/nacional/norma-431777/texto)) y de 15 fuera de ese período. Está en `fceAcceptanceDays`: revisalo si sale una prórroga.

### Transparencia fiscal (clase B)

Va en el espacio inferior izquierdo:

> **Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)**
> IVA Contenido: $ …
> Otros Impuestos Nacionales Indirectos: $ …

La exige la [RG 5614/2024](https://www.argentina.gob.ar/normativa/nacional/norma-407183/texto). El IVA contenido se informa a consumidores finales, exentos y no alcanzados. Los otros impuestos nacionales, a consumidores finales. El generador obliga a indicar ese segundo importe aunque sea `'0'`: un dato que falta no es un cero.

### Provinciales

Algunas provincias adhirieron al régimen de transparencia y piden informar también Ingresos Brutos. Depende de la jurisdicción, la actividad y la fecha. El contador define el texto, y se pasa en `document.legends`.

### Otras

Según la actividad o el régimen puede haber más: agentes de percepción, zona franca, bienes de capital, seguros, honorarios. Pedí al contador la lista completa y ejemplos reales.

## Código QR

Es obligatorio (RG 4892). Contiene una dirección de ARCA con los datos del comprobante en JSON y Base64. El formato está en [Protocolo](PROTOCOLO.md#5-código-qr-rg-4892).

- Los datos salen del comprobante **autorizado**, no del formulario.
- Dejá un margen blanco alrededor y un tamaño cómodo. El generador usa unos 3,5 cm.
- Probalo con un teléfono, sobre el PDF y sobre una hoja impresa.
- En homologación verificá el contenido del código. La consulta contra ARCA es para producción.

## Usar el generador

```bash
npm install pdf-lib@1.17.1 qrcode@1.5.4
```

[`examples/generar-pdf.ts`](../examples/generar-pdf.ts) es un ejemplo completo: lee un comprobante autorizado de la base y genera el archivo.

```bash
npm run ejemplo:pdf -- ID_DE_LA_SOLICITUD
```

Lo que ARCA no recibe (emisor, receptor, renglones y condiciones) va en `document`. Su estructura es `VoucherDocument`, en [`src/pdf/document.ts`](../src/pdf/document.ts).

**Controlalo antes de pedir el CAE.** Después, el comprobante ya no se puede corregir. Pasale `assertVoucherDocument` a la emisión:

```ts
const emitter = createEmitter({ client, query, check: assertVoucherDocument });
```

El control exige:

- los datos obligatorios de cada tipo y receptor;
- que cantidad × precio − bonificación dé el importe de cada renglón, con un centavo de tolerancia;
- que los renglones sumen lo informado a ARCA y, en clase A, que coincidan por alícuota;
- que la fuente del PDF tenga todos los caracteres. Emojis y símbolos como Ω no están: hay que reemplazarlos, o incorporar otra fuente.

En clase A los precios van sin IVA. En clase B van con IVA incluido.

Para ver un ejemplo de cada comprobante, corré `npm run muestras` y abrí la carpeta `.muestras`. Salen marcados «Sin validez fiscal».

## Reglas para no equivocarse

1. **El PDF se genera una vez, se guarda y se entrega siempre el mismo archivo.** Si cambia el domicilio del cliente, las facturas viejas no cambian.
2. **Los importes salen del comprobante autorizado.** No se recalculan al imprimir.
3. **Sin CAE no hay factura:** se muestra como borrador, sin QR.
4. **Los avisos de ARCA y los mensajes internos no se imprimen**, salvo el código `10063` en una clase A. Otros pueden definir una leyenda, pero quedan en el sistema.
5. **Los archivos son privados.** Se descargan con sesión iniciada o con un enlace que vence.
