# Protocolo

Los pedidos a ARCA, uno por uno, para implementarlos en cualquier lenguaje. Todos son SOAP: un `POST` con XML.

## Direcciones

| Servicio | Homologación | Producción |
| --- | --- | --- |
| WSAA | `https://wsaahomo.afip.gov.ar/ws/services/LoginCms` | `https://wsaa.afip.gov.ar/ws/services/LoginCms` |
| WSFEv1 | `https://wswhomo.afip.gov.ar/wsfev1/service.asmx` | `https://servicios1.afip.gov.ar/wsfev1/service.asmx` |
| WSFECRED | `https://fwshomo.afip.gov.ar/wsfecred/FECredService` | `https://serviciosjava.afip.gob.ar/wsfecred/FECredService` |
| Padrón | `https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5` | `https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5` |

Agregando `?WSDL` se obtiene la definición de cada servicio. Los encabezados son `Content-Type: text/xml; charset=UTF-8` y `SOAPAction`: en WSFEv1 es `http://ar.gov.afip.dif.FEV1/` + operación; en WSAA y el padrón va vacío (`""`).

## 0. Probar sin credenciales

```bash
curl -s https://wswhomo.afip.gov.ar/wsfev1/service.asmx \
  -H 'Content-Type: text/xml; charset=UTF-8' \
  -H 'SOAPAction: "http://ar.gov.afip.dif.FEV1/FEDummy"' \
  -d '<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><FEDummy xmlns="http://ar.gov.afip.dif.FEV1/"/></soap:Body></soap:Envelope>'
```

Tiene que responder `OK` en `AppServer`, `DbServer` y `AuthServer`. Repetilo contra producción **desde tu lenguaje y tu servidor**: ahí aparece el [problema de cifrado](GUIA.md#1-probá-la-conexión-el-primer-día).

## 1. Autenticarse (WSAA)

### Armar el pedido de ticket (TRA)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<loginTicketRequest version="1.0">
  <header>
    <uniqueId>1797340000</uniqueId>
    <generationTime>2026-12-15T11:50:00Z</generationTime>
    <expirationTime>2026-12-15T12:10:00Z</expirationTime>
  </header>
  <service>wsfe</service>
</loginTicketRequest>
```

`uniqueId` es un entero de 32 bits sin signo que identifica el pedido junto con `generationTime`: los segundos de la hora actual sirven. Conviene generar el pedido con diez minutos de margen hacia cada lado. `service` es `wsfe`, `wsfecred` o `ws_sr_constancia_inscripcion`.

### Firmarlo

Es un CMS (PKCS#7) que incluye el contenido, firmado con SHA-256 y codificado en Base64:

```bash
umask 077   # el archivo firmado sirve para pedir un ticket: que no lo lea otro usuario
openssl cms -sign -in tra.xml -signer certificado.crt -inkey clave.key \
  -nodetach -binary -md sha256 -outform DER | openssl base64 -A > tra.cms
```

Para una primera versión en otro lenguaje alcanza con su librería de CMS/PKCS#7, o con este comando.

### Enviarlo

```xml
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <loginCms xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov">
      <in0>CONTENIDO_DE_TRA.CMS</in0>
    </loginCms>
  </soap:Body>
</soap:Envelope>
```

```bash
{ printf '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><loginCms xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov"><in0>'
  cat tra.cms
  printf '</in0></loginCms></soap:Body></soap:Envelope>'; } |
curl -s https://wsaahomo.afip.gov.ar/ws/services/LoginCms \
  -H 'Content-Type: text/xml; charset=UTF-8' -H 'SOAPAction: ""' --data-binary @-
```

`loginCmsReturn` trae otro XML **como texto escapado**, con `token`, `sign` y `expirationTime`.

### Guardarlo

- Reutilizalo hasta unos minutos antes de `expirationTime`. WSAA no entrega otro mientras siga vigente.
- Clave de caché: ambiente + servicio + huella del certificado. El ticket es del certificado, aunque represente a varios CUIT.
- Cifrado y compartido entre todos los procesos, con un bloqueo para que lo renueve uno solo.

## 2. Autorizar un comprobante (WSFEv1)

Todas las operaciones, salvo `FEDummy`, llevan:

```xml
<Auth><Token>…</Token><Sign>…</Sign><Cuit>30000000007</Cuit></Auth>
```

### Último número

```xml
<FECompUltimoAutorizado xmlns="http://ar.gov.afip.dif.FEV1/">
  <Auth>…</Auth>
  <PtoVta>3</PtoVta>
  <CbteTipo>1</CbteTipo>
</FECompUltimoAutorizado>
```

El siguiente es `CbteNro + 1`. Una serie sin uso devuelve `0`.

### Pedir el CAE

Factura A de $100 más IVA 21 %, productos, en pesos:

```xml
<FECAESolicitar xmlns="http://ar.gov.afip.dif.FEV1/">
  <Auth>…</Auth>
  <FeCAEReq>
    <FeCabReq><CantReg>1</CantReg><PtoVta>3</PtoVta><CbteTipo>1</CbteTipo></FeCabReq>
    <FeDetReq>
      <FECAEDetRequest>
        <Concepto>1</Concepto>
        <DocTipo>80</DocTipo>
        <DocNro>30999999995</DocNro>
        <CbteDesde>124</CbteDesde>
        <CbteHasta>124</CbteHasta>
        <CbteFch>20261215</CbteFch>
        <ImpTotal>121.00</ImpTotal>
        <ImpTotConc>0</ImpTotConc>
        <ImpNeto>100.00</ImpNeto>
        <ImpOpEx>0</ImpOpEx>
        <ImpTrib>0</ImpTrib>
        <ImpIVA>21.00</ImpIVA>
        <MonId>PES</MonId>
        <MonCotiz>1</MonCotiz>
        <CondicionIVAReceptorId>1</CondicionIVAReceptorId>
        <Iva>
          <AlicIva><Id>5</Id><BaseImp>100.00</BaseImp><Importe>21.00</Importe></AlicIva>
        </Iva>
      </FECAEDetRequest>
    </FeDetReq>
  </FeCAEReq>
</FECAESolicitar>
```

**El orden de los elementos importa.** Después de `ImpIVA` van, si corresponden: `FchServDesde`, `FchServHasta`, `FchVtoPago`, `MonId`, `MonCotiz`, `CanMisMonExt`, `CondicionIVAReceptorId`, `CbtesAsoc`, `Tributos`, `Iva`, `Opcionales`. Después siguen `Compradores`, `PeriodoAsoc` y `Actividades`, que este módulo no usa. Si el manual y el WSDL difieren, vale el WSDL.

| Caso | Qué cambia |
| --- | --- |
| Servicios | `Concepto` 2 o 3, con `FchServDesde`, `FchServHasta` y `FchVtoPago` |
| Consumidor final sin identificar | `DocTipo` 99, `DocNro` 0, `CondicionIVAReceptorId` 5. Desde $10.000.000 hay que identificarlo |
| Persona con DNI | `DocTipo` 96 |
| Nota de crédito o débito | `<CbtesAsoc><CbteAsoc><Tipo>1</Tipo><PtoVta>3</PtoVta><Nro>124</Nro><Cuit>…</Cuit><CbteFch>20261215</CbteFch></CbteAsoc></CbtesAsoc>` |
| Dólares | `MonId` DOL, `MonCotiz` con la cotización y `CanMisMonExt` S o N |
| Percepción | `<Tributos><Tributo><Id>7</Id><Desc>…</Desc><BaseImp>…</BaseImp><Alic>…</Alic><Importe>…</Importe></Tributo></Tributos>` |
| FCE | `FchVtoPago` y `<Opcionales><Opcional><Id>2101</Id><Valor>CBU</Valor></Opcional><Opcional><Id>27</Id><Valor>SCA</Valor></Opcional></Opcionales>` |

### Leer la respuesta

| `Resultado` | Significa |
| --- | --- |
| `A`, con `CAE` y `CAEFchVto` | Autorizado. Puede traer `Observaciones`, que no lo invalidan |
| `R` | Rechazado. El motivo está en `Errors` o en `Observaciones` |
| Cualquier otra cosa, timeout o corte | **Incierto:** consultar antes de seguir |

Antes de guardar, controlá que la respuesta tenga el mismo CUIT, punto de venta, tipo, número y receptor que enviaste.

### Consultar un comprobante

```xml
<FECompConsultar xmlns="http://ar.gov.afip.dif.FEV1/">
  <Auth>…</Auth>
  <FeCompConsReq><CbteTipo>1</CbteTipo><CbteNro>124</CbteNro><PtoVta>3</PtoVta></FeCompConsReq>
</FECompConsultar>
```

El CAE viene en `CodAutorizacion` y su vencimiento en `FchVto`. El error `602` indica que no existe. Los importes pueden venir en notación científica (`1.21E2`): comparalos como decimales exactos, no como texto ni con punto flotante.

Según el manual, la respuesta **no incluye** `CondicionIVAReceptorId`, `CanMisMonExt` ni el CUIT y la fecha de los asociados. Que falten no significa que el comprobante sea otro.

### Consultas útiles

| Operación | Para qué |
| --- | --- |
| `FEParamGetPtosVenta` | Puntos de venta habilitados |
| `FEParamGetCotizacion` | Cotización oficial (`MonId`, `FchCotiz`) |
| `FEParamGetCondicionIvaReceptor` | Condiciones de IVA por clase |
| `FEParamGetTiposTributos`, `FEParamGetTiposIva`, `FEParamGetTiposOpcional` | Tablas de códigos |

## 3. Obligación de FCE (WSFECRED)

El elemento de la operación lleva prefijo y los internos van **sin** namespace:

```xml
<ws:consultarMontoObligadoRecepcionRequest xmlns:ws="http://ar.gob.afip.wsfecred/FECredService/">
  <authRequest><token>…</token><sign>…</sign><cuitRepresentada>30000000007</cuitRepresentada></authRequest>
  <cuitConsultada>30999999995</cuitConsultada>
  <fechaEmision>2026-12-15</fechaEmision>
</ws:consultarMontoObligadoRecepcionRequest>
```

`SOAPAction`: `http://ar.gob.afip.wsfecred/FECredService/consultarMontoObligadoRecepcion`. Devuelve `obligado` (S o N) y `montoDesde`, en pesos. Si facturás en dólares, compará el equivalente.

## 4. Padrón

```xml
<ws:getPersona_v2 xmlns:ws="http://a5.soap.ws.server.puc.sr/">
  <token>…</token>
  <sign>…</sign>
  <cuitRepresentada>30000000007</cuitRepresentada>
  <idPersona>30999999995</idPersona>
</ws:getPersona_v2>
```

Los datos vienen en `personaReturn`: `datosGenerales`, `datosRegimenGeneral`, `datosMonotributo` y, si hay un problema con el CUIT, `errorConstancia`. Un CUIT inexistente llega como error SOAP, no como respuesta vacía.

## 5. Código QR (RG 4892)

```json
{"ver":1,"fecha":"2026-12-15","cuit":30000000007,"ptoVta":3,"tipoCmp":1,"nroCmp":124,"importe":121.00,"moneda":"PES","ctz":1,"tipoDocRec":80,"nroDocRec":30999999995,"tipoCodAut":"E","codAut":70123456789012}
```

Ese JSON en Base64 va como parámetro `p` y la dirección completa es el contenido del QR:

```
https://www.arca.gob.ar/fe/qr/?p=BASE64
```

`tipoCodAut` es `E` para CAE y `A` para CAEA. El Base64 se codifica como parámetro de URL, porque puede contener `+`, `/` y `=`.

## Cuidados

- Escapá `&`, `<`, `>` y comillas en los textos: razones sociales y referencias suelen tenerlos.
- Decimales con punto y dos posiciones. `MonCotiz` admite seis.
- Nunca registres en los logs `Token`, `Sign`, la clave ni el CBU.
- Usá un timeout de 15 a 30 segundos, y **ningún reintento automático en `FECAESolicitar`**.
