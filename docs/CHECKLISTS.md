# Checklists

Copiá cada lista al proyecto y completala.

## 1. Relevamiento

### Para la empresa

- [ ] Razón social, CUIT, domicilio comercial, Ingresos Brutos e inicio de actividades
- [ ] Condición de IVA y constancia de inscripción
- [ ] Quién tiene la clave fiscal y puede administrar relaciones
- [ ] Con qué sistema y punto de venta factura hoy
- [ ] Qué comprobantes emite, con ejemplos en PDF de cada uno
- [ ] Vende productos, servicios o ambos
- [ ] Factura en dólares: qué cotización usa y en qué moneda cobra
- [ ] Tiene clientes grandes que exigen FCE. CBU registrado en ARCA, alias y modalidad (SCA o ADC)
- [ ] Datos bancarios que van en el PDF, logo y textos fijos
- [ ] Referencias que exigen los clientes: orden de compra, remito, recepción
- [ ] Mail de cada cliente para facturas, remitente y dominio
- [ ] Quién puede crear, emitir, hacer notas de crédito y resolver problemas
- [ ] Qué hacen si ARCA no funciona
- [ ] Quién renueva el certificado

### Para el contador

- [ ] Alícuotas y tratamiento de conceptos exentos y no gravados
- [ ] La empresa es agente de percepción: impuestos, jurisdicciones y padrones
- [ ] Criterio de cotización en dólares
- [ ] Criterio para anticipos y sus notas de crédito
- [ ] Leyendas obligatorias, incluida la de receptores monotributistas
- [ ] Cómo habilitó ARCA al emisor para la clase A: común o con leyenda (por ejemplo, «PAGO EN CBU INFORMADA»)
- [ ] Otros impuestos nacionales indirectos incluidos en el precio, para la clase B
- [ ] Transparencia fiscal e Ingresos Brutos en comprobantes B, según provincia
- [ ] Desde qué monto se identifica al consumidor final
- [ ] Formato de los reportes de IVA
- [ ] Procedimiento de contingencia

## 2. Homologación

### Preparación

- [ ] `npm run arca:estado` sin fallas en el equipo **y en el hosting definitivo**
- [ ] Clave y CSR generados, clave guardada en un gestor de secretos
- [ ] Certificado creado en WSASS
- [ ] Autorizados `wsfe`, `wsfecred` y `ws_sr_constancia_inscripcion`
- [ ] Tickets guardados y cifrados: el segundo pedido no vuelve a llamar a WSAA

### Comprobantes (solo los que se van a usar)

- [ ] Factura A, con una y con varias alícuotas
- [ ] Factura B a consumidor final, y a una persona con DNI
- [ ] Nota de crédito total y parcial
- [ ] Nota de débito
- [ ] Servicios con período y vencimiento
- [ ] Dólares cobrados en dólares y en pesos
- [ ] FCE, su nota de crédito y una anulación por rechazo
- [ ] Percepciones

### Casos difíciles

- [ ] Doble clic en emitir: un solo comprobante
- [ ] Dos personas emiten a la vez en la misma serie
- [ ] Se corta la conexión después de enviar: se recupera el mismo CAE
- [ ] Se reinicia el servidor durante una emisión
- [ ] El envío no llega a ARCA: `resend` lo repite con el mismo número
- [ ] Fecha anterior al último comprobante: avisa sin enviar
- [ ] Emisión después de las 21 h: la fecha es la de Argentina
- [ ] Nota de crédito por más que el saldo: no la permite
- [ ] CUIT inexistente, inactivo y DNI sin CUIT

### PDF

- [ ] Todos los datos de la [lista de contenido](PDF.md#qué-lleva)
- [ ] Lo que corresponde a cada [caso](PDF.md#qué-cambia-según-el-caso): A, B, notas, FCE, servicios y dólares
- [ ] Leyenda en la A a un monotributista y transparencia fiscal en la B
- [ ] El QR se lee y su contenido coincide con el comprobante
- [ ] Marca de agua «Sin validez fiscal»
- [ ] Nombres largos y varias páginas
- [ ] Sin mensajes ni observaciones internas, salvo el código 10063 en una A
- [ ] FCE: importe en letras, lugar de emisión, CBU, modalidad y cláusulas
- [ ] Lo revisaron la empresa y el contador

## 3. Salida a producción

- [ ] Clave y CSR **nuevos** para producción
- [ ] Certificado creado a nombre de la empresa
- [ ] Tres relaciones creadas con la **empresa como representado**
- [ ] Punto de venta nuevo, de web services y exclusivo del sistema
- [ ] CBU registrado en ARCA, si emite FCE
- [ ] Secretos cargados y ambiente en `produccion`, con despliegue nuevo
- [ ] Comprobantes de prueba fuera de reportes, caja y libros
- [ ] Copia de seguridad de la base
- [ ] La aplicación usa un rol de base sin permisos para modificar el esquema ni vaciar tablas
- [ ] Mail automático desactivado para la primera prueba
- [ ] Prueba de conexión correcta en cada servicio
- [ ] El punto de venta figura, sin bloqueo ni baja
- [ ] Primera factura real, de importe bajo
- [ ] QR, PDF y Mis Comprobantes verificados
- [ ] Conciliación automática programada
- [ ] Mail automático activado, si corresponde
- [ ] La empresa sabe qué hacer ante un comprobante pendiente

## 4. Mantenimiento

- [ ] Alerta 30 días antes del vencimiento del certificado
- [ ] Alerta de solicitudes en `uncertain` o con `needs_review`
- [ ] Revisión periódica de la versión del manual de ARCA
- [ ] Control mensual: comprobantes del sistema contra Mis Comprobantes
- [ ] Prueba de restauración de la copia de seguridad
- [ ] Al terminar el contrato: entregar los datos, revocar el certificado y borrar las claves
