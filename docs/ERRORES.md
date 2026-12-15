# Errores

Códigos contrastados con el manual WSFEv1 v4.8. El texto original de ARCA prevalece: mostralo siempre junto al propio. La tabla para usar en código está en [`src/arca/messages.ts`](../src/arca/messages.ts).

## Conexión

| Síntoma | Causa | Solución |
| --- | --- | --- |
| Error de red solo en producción, o `dh key too small` | El servidor de WSFE ofrece una clave corta y OpenSSL 3 la rechaza | [Excluir DHE](GUIA.md#1-probá-la-conexión-el-primer-día) en esa conexión |
| Timeout antes de enviar | ARCA lento o caído | Reintentar |
| Timeout después de enviar | No se sabe si autorizó | [Consultar el número](GUIA.md#emitir-sin-duplicar-ni-perder-comprobantes). No reemitir |

## Autenticación (WSAA)

Según la [especificación de WSAA](https://www.arca.gob.ar/ws/WSAA/Especificacion_Tecnica_WSAA_1.2.2.pdf), si el error no es `wsaa.*` ni `wsn.unavailable` **no hay que pedir otro ticket hasta corregir la causa**.

| Código | Significa | Qué hacer |
| --- | --- | --- |
| `coe.notAuthorized` | El certificado no tiene permiso para ese servicio | Crear la relación o la autorización en ARCA |
| `coe.alreadyAuthenticated` | Ya hay un ticket vigente para ese certificado y servicio | Usar el guardado. Si se perdió, esperar su vencimiento (hasta 12 h) |
| `cms.bad`, `cms.bad.base64` | El mensaje firmado o su Base64 no son válidos | Revisar cómo se arma y se codifica |
| `cms.cert.notFound` | El mensaje no incluye el certificado | Firmar con el certificado incluido |
| `cms.sign.invalid` | Firma inválida o algoritmo no soportado | Comprobar que la clave sea la del certificado |
| `cms.cert.expired` | Certificado vencido | Generar uno nuevo |
| `cms.cert.invalid` | El certificado todavía no está vigente | Revisar la fecha del servidor |
| `cms.cert.untrusted` | La autoridad que lo emitió no es de confianza | Suele ser un certificado de un ambiente usado en el otro |
| `xml.bad`, `xml.source.invalid`, `xml.destination.invalid`, `xml.version.notSupported` | El pedido de ticket está mal armado | Compararlo con el [ejemplo](PROTOCOLO.md#armar-el-pedido-de-ticket-tra) |
| `xml.generationTime.invalid` | Hora de generación fuera de rango | Sincronizar el reloj |
| `xml.expirationTime.expired` | El pedido ya venció | Sincronizar el reloj |
| `xml.expirationTime.invalid` | El pedido dura más de 24 horas | Acortar la vigencia |
| `wsn.notFound` | El servicio no existe | Revisar el nombre |
| `wsn.unavailable`, `wsaa.unavailable`, `wsaa.internalError` | Problema en ARCA | Reintentar más tarde |

## Generales de WSFEv1

| Código | Significa | Qué hacer |
| --- | --- | --- |
| 500, 501, 502 | Error interno de ARCA | Reintentar más tarde. Si fue al pedir el CAE, consultar primero |
| 600 | Ticket inválido o sin permiso | Revisar que la relación tenga a **la empresa** como representado |
| 601 | El CUIT no está en el ticket | Igual que 600 |
| 602 | Sin datos | Normal al consultar un número no usado o puntos de venta en homologación |

## Comprobante

| Código | Significa |
| --- | --- |
| 10000 | El emisor no está habilitado. El mensaje trae el motivo |
| 10005 | Punto de venta inexistente o que no es de web services |
| 10013 | Los comprobantes A exigen CUIT del receptor |
| 10015 | Documento del receptor faltante o inválido |
| 10016 | Número no consecutivo, o fecha fuera de ventana o anterior a la última |
| 10018, 10070 | El detalle de IVA falta o no concuerda. Con IVA cero, solo va la alícuota 0 % |
| 10029 | No cierra la suma de tributos |
| 10036, 10049 | Vencimiento de pago o fechas de servicio |
| 10040 | El tipo del comprobante asociado no corresponde |
| 10041 | *Aviso.* El comprobante asociado no figura en ARCA |
| 10048 | El total no es la suma de los importes |
| 10051, 10061 | IVA o base que no corresponden a la alícuota o al neto |
| 10069 | Emisor y receptor son el mismo |

## Receptor

| Código | Significa |
| --- | --- |
| 10017 | *Aviso.* El CUIT no figura activo en el padrón |
| 10063 | *Aviso.* El receptor de una A no está activo en IVA ni en Monotributo. [El código va impreso](PDF.md#factura-a-cuyo-iva-no-se-puede-computar) |
| 10217 | *Aviso.* Receptor monotributista en una A: [lleva leyenda](PDF.md#factura-a-a-un-monotributista) |
| 10234 | *Aviso.* Falta la habilitación del emisor para emitir A. ARCA indica anular con una nota de crédito |
| 10238 | CUIT inexistente |
| 10247 | CUIT inactivo o inválido. Solo admite notas de crédito |
| 10242, 10243 | Condición de IVA inválida, o que no corresponde a la clase |
| 10245 | *Aviso.* Falta la condición de IVA del receptor |
| 10246 | Falta la condición de IVA del receptor |

## Moneda y FCE

| Código | Significa |
| --- | --- |
| 10119 | Cotización fuera de rango |
| 10240 | La cotización supera en más de 1 a la oficial |
| 10241 | En pesos, `CanMisMonExt` se omite o va en `N` |
| 10153, 10158 | La nota FCE necesita el comprobante asociado y su fecha |
| 10154 | Marca de anulación que no coincide con el estado de la FCE |
| 10169 | Opcionales de FCE en un comprobante que no es FCE |
| 10174 | CBU no registrado en ARCA o de otro titular |
| 10188 | *Aviso.* Por las categorías de las partes debería emitirse una FCE |
| 10192 | Por las categorías y el monto hay que emitir una FCE |

## Error u observación

Un código puede venir en `Errors` o en `Observaciones`. Lo que define el resultado es `Resultado`: con `A` y CAE, el comprobante es válido aunque tenga observaciones. Guardalas y mostralas en la pantalla interna. En el PDF solo va el `10063` en una clase A. En las tablas, *Aviso* marca los códigos que llegan como observación.
