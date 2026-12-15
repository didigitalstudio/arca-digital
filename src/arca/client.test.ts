import { describe, expect, it, vi } from 'vitest';
import {
  ArcaEmissionUncertainError, ArcaProtocolError, ArcaServiceError, ArcaSoapError, ArcaValidationError,
  createArcaClient, buildArcaQrUrl, validateVoucher, type VoucherInput,
} from './index';
import { ARCA_ENDPOINTS } from './config';
import { child, parseXml, requiredChild } from './xml';

vi.mock('./cms', () => ({
  prepareSigner: vi.fn(async () => ({ fingerprint: 'certificado-sintetico', assertValidAt() {}, sign: async () => 'CMS-sintetico' })),
}));

const issuer = '30000000000';
const receptor = '30000000001';
const cae = '10000000000000';
const cbu = '0000000000000000000000';
const soapNs = 'http://schemas.xmlsoap.org/soap/envelope/';
const wsfeNs = 'http://ar.gov.afip.dif.FEV1/';
const fecredNs = 'http://ar.gob.afip.wsfecred/FECredService/';
const now = new Date('2027-01-05T12:00:00Z');

const invoice: VoucherInput = {
  PtoVta: 8, CbteTipo: 201, CbteNro: 19, DocTipo: 80, DocNro: receptor, Concepto: 1, CbteFch: '20270105',
  ImpTotal: '121.00', ImpTotConc: 0, ImpNeto: 100, ImpOpEx: 0, ImpTrib: 0, ImpIVA: 21,
  Iva: [{ Id: 5, BaseImp: 100, Importe: 21 }],
  FchVtoPago: '20270205', MonId: 'DOL', MonCotiz: '1234.500001', CanMisMonExt: 'N', CondicionIVAReceptorId: 1,
  Opcionales: [{ Id: '2101', Valor: cbu }, { Id: '27', Valor: 'SCA' }, { Id: '23', Valor: "OC <A> & \"B\" 'C'" }],
};

const note: VoucherInput = {
  ...invoice, CbteTipo: 203, CbteNro: 5,
  CbtesAsoc: [{ Tipo: 201, PtoVta: 4, Nro: 11, Cuit: issuer, CbteFch: '20270103' }],
  Opcionales: [{ Id: '22', Valor: 'S' }],
};

const ordinary: VoucherInput = { ...invoice, CbteTipo: 1, MonId: 'PES', MonCotiz: 1, CanMisMonExt: undefined, FchVtoPago: undefined, Opcionales: [] };

const envelope = (body: string) => `<?xml version="1.0"?><s:Envelope xmlns:s="${soapNs}"><s:Body>${body}</s:Body></s:Envelope>`;
const feResponse = (operation: string, body: string) => new Response(envelope(
  `<f:${operation}Response xmlns:f="${wsfeNs}" xmlns="${wsfeNs}"><f:${operation}Result>${body}</f:${operation}Result></f:${operation}Response>`,
));
const credResponse = (body: string) => new Response(envelope(
  `<f:consultarMontoObligadoRecepcionResponse xmlns:f="${fecredNs}"><consultarMontoObligadoRecepcionReturn>` +
  body + '</consultarMontoObligadoRecepcionReturn></f:consultarMontoObligadoRecepcionResponse>',
));
const serviceError = (code: number) => `<Errors><Err><Code>${code}</Code><Msg>Error sintético</Msg></Err></Errors>`;
const events = '<Events><Evt><Code>10</Code><Msg>Evento sintético</Msg></Evt></Events>';
const observations = '<Observaciones><Obs><Code>23</Code><Msg>Observaci&#243;n &amp; prueba</Msg></Obs></Observaciones>';

function authResponse(input: VoucherInput, status = 'A', code = cae, reprocess = 'N') {
  const { PtoVta, CbteTipo, CbteNro } = input;
  return feResponse('FECAESolicitar',
    `<FeCabResp><Cuit>${issuer}</Cuit><PtoVta>${PtoVta}</PtoVta><CbteTipo>${CbteTipo}</CbteTipo>` +
    `<CantReg>1</CantReg><Resultado>${status}</Resultado><Reproceso>${reprocess}</Reproceso></FeCabResp>` +
    '<FeDetResp><FECAEDetResponse><Concepto>1</Concepto><DocTipo>80</DocTipo>' +
    `<DocNro>${receptor}</DocNro><CbteDesde>${CbteNro}</CbteDesde><CbteHasta>${CbteNro}</CbteHasta>` +
    `<CbteFch>20270105</CbteFch><Resultado>${status}</Resultado>${observations}<CAE>${code}</CAE>` +
    `<CAEFchVto>${code ? '20270115' : ''}</CAEFchVto></FECAEDetResponse></FeDetResp>` + events,
  );
}

function clients(fetcher: typeof fetch, environment: 'homologacion' | 'produccion' = 'homologacion', timeoutMs = 1000) {
  return createArcaClient(
    { environment, cuit: issuer, certificatePem: 'cert-sintetico', privateKeyPem: 'clave-sintetica', timeoutMs },
    {
      fetch: fetcher, now: () => now,
      ticketStore: {
        async get(key) {
          return { token: key.split(':')[2] + '<&', sign: 'sign<>', generationTime: now.toISOString(), expirationTime: '2027-01-06T00:00:00Z' };
        },
        async put() { throw new Error('El fixture debe reutilizar el TA vigente'); },
      },
    },
  );
}

describe('WSFEv1', () => {
  it('envía exactamente una FCE 201 USD con cobro en ARS y conserva CAE, eventos y observaciones', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => authResponse(invoice));
    const result = await clients(fetcher).wsfe.FECAESolicitar(invoice, { receiverVatIds: [1, 6] });
    expect(result).toMatchObject({
      status: 'authorized', cae, caeExpiresOn: '20270115',
      observations: [{ code: '23', message: 'Observación & prueba' }],
      events: [{ code: '10', message: 'Evento sintético' }],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe(ARCA_ENDPOINTS.homologacion.wsfe);
    expect(new Headers(request?.headers).get('SOAPAction')).toBe(`"${wsfeNs}FECAESolicitar"`);
    const xml = String(request?.body);
    expect(xml).toContain('<FeCabReq><CantReg>1</CantReg><PtoVta>8</PtoVta><CbteTipo>201</CbteTipo></FeCabReq>');
    expect(xml).toContain('<CbteDesde>19</CbteDesde><CbteHasta>19</CbteHasta>');
    expect(xml).toContain('<MonId>DOL</MonId><MonCotiz>1234.500001</MonCotiz><CanMisMonExt>N</CanMisMonExt><CondicionIVAReceptorId>1</CondicionIVAReceptorId>');
    expect(xml).toContain('<FchVtoPago>20270205</FchVtoPago>');
    expect(xml).toContain(`<Id>2101</Id><Valor>${cbu}</Valor>`);
    expect(xml).toContain('<Id>27</Id><Valor>SCA</Valor>');
    expect(xml).toContain('<Id>23</Id><Valor>OC &lt;A&gt; &amp; &quot;B&quot; &apos;C&apos;</Valor>');
    expect(xml).toContain('<Token>wsfe&lt;&amp;</Token>');
    expect(parseXml(xml).namespace).toBe(soapNs);
  });

  it('envía una NC 203 de anulación con la fecha y el CUIT de la FCE de otro punto de venta', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => authResponse(note));
    await expect(clients(fetcher, 'produccion').wsfe.FECAESolicitar(note, { associatedFceRejected: true }))
      .resolves.toMatchObject({ status: 'authorized', CbteTipo: 203 });
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe(ARCA_ENDPOINTS.produccion.wsfe);
    const xml = String(request?.body);
    expect(xml).toContain(`<CbteAsoc><Tipo>201</Tipo><PtoVta>4</PtoVta><Nro>11</Nro><Cuit>${issuer}</Cuit><CbteFch>20270103</CbteFch></CbteAsoc>`);
    expect(xml).toContain('<Id>22</Id><Valor>S</Valor>');
    expect(xml).not.toContain('<Id>2101</Id>');
  });

  it('omite CanMisMonExt en pesos', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => authResponse(ordinary));
    await clients(fetcher).wsfe.FECAESolicitar(ordinary);
    expect(fetcher.mock.calls[0][1]?.body).toContain('<MonId>PES</MonId><MonCotiz>1</MonCotiz><CondicionIVAReceptorId>');
  });

  it('devuelve rechazo explícito con CAE vacío y retiene las observaciones', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => authResponse(invoice, 'R', ''));
    const result = await clients(fetcher).wsfe.FECAESolicitar(invoice);
    expect(result).toMatchObject({
      status: 'rejected', observations: [{ code: '23', message: 'Observación & prueba' }],
    });
    expect(result).not.toHaveProperty('cae');
  });

  it.each([
    { name: 'CAE faltante en A', body: () => authResponse(invoice, 'A', '') },
    { name: 'aprobación reprocesada', body: () => authResponse(invoice, 'A', cae, 'S') },
    { name: 'número distinto', body: () => authResponse({ ...invoice, CbteNro: 20 }) },
    { name: 'respuesta truncada', body: () => new Response('<s:Envelope') },
  ])('marca como incierto sin reenvío un $name', async ({ body }) => {
    const fetcher = vi.fn<typeof fetch>(async () => body());
    await expect(clients(fetcher).wsfe.FECAESolicitar(invoice)).rejects.toMatchObject({
      name: 'ArcaEmissionUncertainError', cause: expect.any(ArcaProtocolError),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    '<FeDetResp><FECAEDetResponse xmlns="urn:unexpected"><Resultado>R</Resultado></FECAEDetResponse></FeDetResp>',
    '<FeDetResp/>',
    '<FeDetResp><FECAEDetResponse><Concepto>1</Concepto><DocTipo>80</DocTipo><DocNro>30999999999</DocNro>' +
      '<CbteDesde>19</CbteDesde><CbteHasta>19</CbteHasta><Resultado>R</Resultado></FECAEDetResponse></FeDetResp>',
    '<FeDetResp><FECAEDetResponse><Concepto>1</Concepto><DocTipo>80</DocTipo><DocNro>' + receptor + '</DocNro>' +
      '<CbteDesde>19</CbteDesde><CbteHasta>19</CbteHasta><Resultado>R</Resultado>' +
      '<Observaciones><Obs><Code>10016</Code><Msg>Número o fecha fuera de secuencia</Msg></Obs></Observaciones>' +
      '</FECAEDetResponse></FeDetResp>',
  ])('exige conciliar un rechazo que no confirma el destino del envío (%#)', async (details) => {
    const fetcher = vi.fn<typeof fetch>(async () => feResponse('FECAESolicitar',
      `<FeCabResp><Cuit>${issuer}</Cuit><PtoVta>8</PtoVta><CbteTipo>201</CbteTipo><CantReg>1</CantReg>` +
      '<Resultado>R</Resultado><Reproceso>N</Reproceso></FeCabResp>' + details,
    ));
    await expect(clients(fetcher).wsfe.FECAESolicitar(invoice)).rejects.toBeInstanceOf(ArcaEmissionUncertainError);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('preserva el código 10016 aunque ARCA solo devuelva Errors, para revisar el comprobante ocupado', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => feResponse('FECAESolicitar', serviceError(10016)));
    await expect(clients(fetcher).wsfe.FECAESolicitar(invoice)).rejects.toMatchObject({
      name: 'ArcaEmissionUncertainError', cause: { name: 'ArcaSeriesConflictError', code: '10016' },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('omite credenciales de un fault y de los mensajes de negocio recibidos', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => new Response(envelope(
        '<s:Fault><faultcode>s:Server</faultcode><faultstring>Auth: wsfe&lt;&amp; / sign&lt;&gt;</faultstring></s:Fault>',
      ), { status: 500 }))
      .mockImplementationOnce(async () => feResponse('FECompUltimoAutorizado',
        '<Errors><Err><Code>601</Code><Msg>Firma sign&lt;&gt;</Msg></Err></Errors>'));
    const { wsfe } = clients(fetcher);
    await expect(wsfe.FECompUltimoAutorizado(8, 201)).rejects.toMatchObject({
      faultMessage: 'Auth: [omitido] / [omitido]',
    });
    await expect(wsfe.FECompUltimoAutorizado(8, 201)).rejects.toMatchObject({
      errors: [{ code: '601', message: 'Firma [omitido]' }],
    });
  });

  it('el timeout cancela la espera y exige conciliar esa serie sin segundo envío', async () => {
    let signal: AbortSignal | null | undefined;
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      signal = init?.signal;
      return new Promise<Response>(() => {});
    });
    const { wsfe } = clients(fetcher, 'homologacion', 15);
    const pending = wsfe.FECAESolicitar(invoice);
    await expect(pending).rejects.toBeInstanceOf(ArcaEmissionUncertainError);
    await expect(pending).rejects.toMatchObject({
      reference: { ptoVta: 8, cbteTipo: 201, cbteNro: 19 },
      cause: { name: 'ArcaTransportError', kind: 'timeout' },
    });
    expect(signal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('mantiene el timeout durante la lectura del cuerpo', async () => {
    const cancel = vi.fn();
    const fetcher = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('<xml>')); },
      cancel,
    })));
    await expect(clients(fetcher, 'homologacion', 15).wsfe.FEDummy()).rejects.toMatchObject({ kind: 'timeout' });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('distingue SOAP Fault HTTP 500 y un error HTTP sin SOAP', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => new Response(envelope(
        '<s:Fault><faultcode>s:Server</faultcode><faultstring>Mensaje &lt;ficticio&gt;</faultstring></s:Fault>',
      ), { status: 500 }))
      .mockImplementationOnce(async () => new Response('Servidor no disponible', { status: 502 }));
    const { wsfe } = clients(fetcher);
    const pending = wsfe.FECompUltimoAutorizado(8, 201);
    await expect(pending).rejects.toBeInstanceOf(ArcaSoapError);
    await expect(pending).rejects.toMatchObject({ code: 's:Server', faultMessage: 'Mensaje <ficticio>' });
    await expect(wsfe.FEDummy()).rejects.toMatchObject({ kind: 'http', httpStatus: 502 });
  });

  it('recupera comprobante y datos que la integración debe comparar con el envío congelado', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => feResponse('FECompConsultar',
      `<ResultGet><Concepto>1</Concepto><DocTipo>80</DocTipo><DocNro>${receptor}</DocNro>` +
      '<CbteDesde>19</CbteDesde><CbteHasta>19</CbteHasta><CbteFch>20270105</CbteFch>' +
      '<ImpTotal>121.00</ImpTotal><ImpTotConc>0</ImpTotConc><ImpNeto>100</ImpNeto><ImpOpEx>0</ImpOpEx>' +
      '<ImpTrib>0</ImpTrib><ImpIVA>21</ImpIVA><FchVtoPago>20270205</FchVtoPago><MonId>DOL</MonId>' +
      '<MonCotiz>1234.500001</MonCotiz><CanMisMonExt>N</CanMisMonExt><CondicionIVAReceptorId>1</CondicionIVAReceptorId>' +
      '<Iva><AlicIva><Id>5</Id><BaseImp>100</BaseImp><Importe>21</Importe></AlicIva></Iva>' +
      '<Opcionales><Opcional><Id>27</Id><Valor>SCA</Valor></Opcional></Opcionales>' +
      `<Resultado>A</Resultado><CodAutorizacion>${cae}</CodAutorizacion><EmisionTipo>CAE</EmisionTipo>` +
      `<FchVto>20270115</FchVto>${observations}<PtoVta>8</PtoVta><CbteTipo>201</CbteTipo></ResultGet>${events}`,
    ));
    await expect(clients(fetcher).wsfe.FECompConsultar(invoice)).resolves.toMatchObject({
      status: 'found',
      voucher: {
        CodAutorizacion: cae, FchVto: '20270115', DocNro: receptor, ImpTotal: '121.00', MonId: 'DOL',
        MonCotiz: '1234.500001', Iva: [{ Id: 5, BaseImp: '100', Importe: '21' }], Opcionales: [{ Id: '27', Valor: 'SCA' }],
        CondicionIVAReceptorId: 1, CanMisMonExt: 'N', CbteDesde: 19, CbteHasta: 19,
      },
      observations: [{ code: '23' }], events: [{ code: '10' }],
    });
    expect(fetcher.mock.calls[0][1]?.body).toContain('<FeCompConsReq><CbteTipo>201</CbteTipo><CbteNro>19</CbteNro><PtoVta>8</PtoVta></FeCompConsReq>');
  });

  it('sólo reconoce un 602 aislado como comprobante inexistente y preserva los otros errores', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => feResponse('FECompConsultar', '<ResultGet />' + serviceError(602)))
      .mockImplementationOnce(async () => feResponse('FECompConsultar',
        '<Errors><Err><Code>602</Code></Err><Err><Code>601</Code><Msg>Error sintético</Msg></Err></Errors>' + events));
    const { wsfe } = clients(fetcher);
    await expect(wsfe.FECompConsultar(invoice)).resolves.toMatchObject({ status: 'not-found', errors: [{ code: '602' }] });
    const pending = wsfe.FECompConsultar(invoice);
    await expect(pending).rejects.toBeInstanceOf(ArcaServiceError);
    await expect(pending).rejects.toMatchObject({ errors: [{ code: '602' }, { code: '601' }], events: [{ code: '10' }] });
  });

  it('no toma un diagnóstico mal formado como una respuesta sin errores', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => feResponse('FECompUltimoAutorizado',
      '<PtoVta>8</PtoVta><CbteTipo>201</CbteTipo><CbteNro>0</CbteNro>' +
      '<Errors><Unknown><Code>601</Code></Unknown></Errors>',
    ));
    await expect(clients(fetcher).wsfe.FECompUltimoAutorizado(8, 201)).rejects.toBeInstanceOf(ArcaProtocolError);
  });

  it.each([
    { from: 18, to: 19, authorization: cae },
    { from: 19, to: 19, authorization: '' },
  ])('no devuelve una autorización recuperable con un rango ajeno o CAE vacío (%#)', async ({ from, to, authorization }) => {
    const fetcher = vi.fn<typeof fetch>(async () => feResponse('FECompConsultar',
      `<ResultGet><Concepto>1</Concepto><DocTipo>80</DocTipo><DocNro>${receptor}</DocNro>` +
      `<CbteDesde>${from}</CbteDesde><CbteHasta>${to}</CbteHasta><CbteFch>20270105</CbteFch>` +
      '<ImpTotal>121.00</ImpTotal><ImpTotConc>0</ImpTotConc><ImpNeto>100</ImpNeto><ImpOpEx>0</ImpOpEx>' +
      '<ImpTrib>0</ImpTrib><ImpIVA>21</ImpIVA><MonId>DOL</MonId><Resultado>A</Resultado>' +
      `<CodAutorizacion>${authorization}</CodAutorizacion><EmisionTipo>CAE</EmisionTipo>` +
      '<FchVto>20270115</FchVto><PtoVta>8</PtoVta><CbteTipo>201</CbteTipo></ResultGet>',
    ));
    await expect(clients(fetcher).wsfe.FECompConsultar(invoice)).rejects.toBeInstanceOf(ArcaProtocolError);
  });

  it('consulta estado, puntos de venta, último número, cotización con fecha e IVA receptor', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => feResponse('FEDummy', '<AppServer>OK</AppServer><DbServer>OK</DbServer><AuthServer>OK</AuthServer>'))
      .mockImplementationOnce(async () => feResponse('FEParamGetPtosVenta', '<ResultGet>' +
        '<PtoVenta><Nro>8</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>N</Bloqueado><FchBaja>NULL</FchBaja></PtoVenta>' +
        '<PtoVenta><Nro>9</Nro><EmisionTipo>CAE</EmisionTipo><Bloqueado>S</Bloqueado><FchBaja>20261201</FchBaja></PtoVenta></ResultGet>'))
      .mockImplementationOnce(async () => feResponse('FECompUltimoAutorizado', '<PtoVta>8</PtoVta><CbteTipo>201</CbteTipo><CbteNro>0</CbteNro>'))
      .mockImplementationOnce(async () => feResponse('FEParamGetCotizacion',
        '<ResultGet><MonId>DOL</MonId><MonCotiz>1234.001</MonCotiz><FchCotiz>20270104</FchCotiz></ResultGet>'))
      .mockImplementationOnce(async () => feResponse('FEParamGetCondicionIvaReceptor',
        '<ResultGet><CondicionIvaReceptor><Id>1</Id><Desc>Responsable Inscripto</Desc><Cmp_Clase>A</Cmp_Clase></CondicionIvaReceptor></ResultGet>'));
    const { wsfe } = clients(fetcher);
    expect(await wsfe.FEDummy()).toEqual({ appServer: 'OK', dbServer: 'OK', authServer: 'OK' });
    expect(String(fetcher.mock.calls[0][1]?.body)).not.toContain('<Auth>');
    expect(await wsfe.FEParamGetPtosVenta()).toMatchObject({
      points: [{ number: 8, blocked: false, deactivatedOn: undefined }, { number: 9, blocked: true, deactivatedOn: '20261201' }],
    });
    expect(await wsfe.FECompUltimoAutorizado(8, 201)).toMatchObject({ CbteNro: 0 });
    expect(await wsfe.FEParamGetCotizacion('DOL', '20270105')).toMatchObject({
      currency: 'DOL', rate: '1234.001', quotedOn: '20270104',
    });
    expect(fetcher.mock.calls[3][1]?.body).toContain('<MonId>DOL</MonId><FchCotiz>20270105</FchCotiz>');
    expect(await wsfe.FEParamGetCondicionIvaReceptor('A')).toMatchObject({
      conditions: [{ id: 1, description: 'Responsable Inscripto', voucherClasses: 'A' }],
    });
    expect(fetcher.mock.calls[4][1]?.body).toContain('<ClaseCmp>A</ClaseCmp>');
  });
});

describe('validación local', () => {
  it.each([
    ['PtoVta', { ...invoice, PtoVta: 99999 }],
    ['DocNro', { ...invoice, DocNro: issuer }],
    ['CbteFch', { ...invoice, CbteFch: '20270107' }],
    ['CbteFch', { ...ordinary, CbteFch: '20261230' }],
    ['FchServDesde', { ...ordinary, FchVtoPago: '20270205' }],
    ['FchVtoPago', { ...ordinary, FchVtoPago: undefined, FchServDesde: '20270101', FchServHasta: '20270104' }],
    ['Iva.Id', { ...invoice, Iva: [{ Id: 5, BaseImp: 50, Importe: 10.5 }, { Id: 5, BaseImp: 50, Importe: 10.5 }] }],
    ['Iva', { ...invoice, ImpTotal: 100, ImpIVA: 0, Iva: [] }],
    ['Iva.BaseImp', { ...invoice, Iva: [{ Id: 5, BaseImp: 0, Importe: 21 }] }],
    ['Iva.BaseImp', { ...invoice, Iva: [{ Id: 5, BaseImp: 50, Importe: 21 }] }],
    ['CbtesAsoc.PtoVta', { ...note, CbtesAsoc: [{ ...note.CbtesAsoc[0], PtoVta: 99999 }] }],
    ['CbtesAsoc.Nro', { ...note, CbtesAsoc: [{ ...note.CbtesAsoc[0], Nro: 99999999 }] }],
    ['CbtesAsoc', { ...ordinary, CbteTipo: 3, CbtesAsoc: [
      { Tipo: 1, PtoVta: 4, Nro: 11, Cuit: issuer }, { Tipo: 1, PtoVta: 4, Nro: 11, Cuit: receptor },
    ] }],
    ['Tributos.Desc', { ...invoice, ImpTotal: 122, ImpTrib: 1, Tributos: [{ Id: 1, BaseImp: 100, Alic: 1, Importe: 1 }] }],
    ['CbtesAsoc.Tipo', { ...ordinary, CbteTipo: 3, CbtesAsoc: [{ Tipo: 201, PtoVta: 4, Nro: 11 }] }],
    ['MonCotiz', { ...invoice, MonCotiz: undefined }],
    ['CanMisMonExt', { ...ordinary, CanMisMonExt: 'S' }],
    ['Opcionales.27', { ...invoice, Opcionales: [{ Id: '2101', Valor: cbu }] }],
    ['Opcionales.2101', { ...invoice, Opcionales: [{ Id: '2101', Valor: '123' }, { Id: '27', Valor: 'SCA' }] }],
    ['Opcionales.23', { ...invoice, Opcionales: [...invoice.Opcionales, { Id: '23', Valor: 'REF' }, { Id: '23', Valor: ' REF ' }] }],
    ['Opcionales.22', { ...note, Opcionales: [{ Id: '22', Valor: 'N' }, { Id: '22', Valor: 'S' }] }],
    ['Opcionales.22', { ...note, Opcionales: [] }],
    ['CbtesAsoc', { ...note, CbtesAsoc: [] }],
    ['CbtesAsoc', { ...note, CbtesAsoc: [{ ...note.CbtesAsoc[0], Tipo: 203 }] }],
    ['CbtesAsoc.Cuit', { ...note, CbtesAsoc: [{ ...note.CbtesAsoc[0], Cuit: receptor }] }],
    ['CbtesAsoc.CbteFch', { ...note, CbtesAsoc: [{ ...note.CbtesAsoc[0], CbteFch: '20270106' }] }],
    ['FchVtoPago', { ...invoice, FchVtoPago: '20270230' }],
    ['FchVtoPago', { ...note, Opcionales: [{ Id: '22', Valor: 'N' }] }],
    ['CondicionIVAReceptorId', { ...invoice, CondicionIVAReceptorId: 0 }],
    ['ImpTotal', { ...invoice, ImpTotal: '121.01' }],
    ['ImpIVA', { ...invoice, Iva: [{ Id: 5, BaseImp: 100, Importe: 20 }] }],
    ['Iva.Importe', { ...invoice, ImpIVA: 1, ImpTotal: 101, Iva: [{ Id: 5, BaseImp: 100, Importe: 1 }] }],
  ])('rechaza %s inválido sin hacer un POST', async (field, input) => {
    const fetcher = vi.fn<typeof fetch>();
    const pending = clients(fetcher).wsfe.FECAESolicitar(input as VoucherInput);
    await expect(pending).rejects.toBeInstanceOf(ArcaValidationError);
    await expect(pending).rejects.toMatchObject({ field });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('verifica catálogo de IVA, fecha de presentación y estado del asociado cuando se suministran', () => {
    expect(() => validateVoucher(invoice, issuer, { receiverVatIds: [6] })).toThrow(/CondicionIVAReceptorId/);
    expect(() => validateVoucher({ ...invoice, FchVtoPago: '20270105' }, issuer, { presentationDate: '20270106' })).toThrow(/FchVtoPago/);
    expect(() => validateVoucher(note, issuer, { associatedFceRejected: false })).toThrow(/Opcionales.22/);
    expect(() => validateVoucher({ ...note, FchVtoPago: undefined, Opcionales: [{ Id: '22', Valor: 'N' }] },
      issuer, { associatedFceRejected: false })).not.toThrow();
  });

  it('aplica las ventanas de emisión y permite la tolerancia de un centavo en la base de IVA', () => {
    const day = { presentationDate: '20270105' };
    expect(() => validateVoucher({ ...ordinary, CbteFch: '20261231' }, issuer, day)).not.toThrow();
    expect(() => validateVoucher({ ...invoice, CbteFch: '20270106' }, issuer, day)).not.toThrow();
    expect(() => validateVoucher({ ...invoice, CbteFch: '20270201' }, issuer, { presentationDate: '20270131' }))
      .toThrow(/CbteFch/);
    expect(() => validateVoucher({ ...invoice, Iva: [{ Id: 5, BaseImp: '99.99', Importe: 21 }] }, issuer)).not.toThrow();
  });

  it('valida períodos de servicio y admite ND/NC A ordinarias y ND FCE con su original', () => {
    const service: VoucherInput = {
      ...invoice, Concepto: 2, FchServDesde: '20261220', FchServHasta: '20270101',
    };
    expect(() => validateVoucher(service, issuer)).not.toThrow();
    expect(() => validateVoucher({ ...service, FchServHasta: '20261219' }, issuer)).toThrow(/FchServHasta/);
    const regularAssociation = { Tipo: 1, PtoVta: 4, Nro: 11 };
    for (const type of [2, 3] as const) {
      expect(() => validateVoucher({ ...ordinary, CbteTipo: type, CbtesAsoc: [regularAssociation] }, issuer)).not.toThrow();
    }
    expect(() => validateVoucher({
      ...note, CbteTipo: 202, CbtesAsoc: [{ ...note.CbtesAsoc[0], Tipo: 203 }],
    }, issuer)).not.toThrow();
  });
});

describe('WSFECred', () => {
  it('consulta obligación y monto con TA propio, namespace y fecha xs:date', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => credResponse(
      '<obligado>S</obligado><montoDesde>1234567.89</montoDesde>' +
      '<arrayObservacion><codigoDescripcion><codigo>3</codigo><descripcion>Observación sintética</descripcion></codigoDescripcion></arrayObservacion>',
    ));
    const input = { cuitConsultada: receptor, fechaEmision: '2027-01-05' };
    await expect(clients(fetcher).wsfecred.consultarMontoObligadoRecepcion(input)).resolves.toMatchObject({
      obligado: true, montoDesde: '1234567.89', observations: [{ code: '3', message: 'Observación sintética' }],
    });
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe(ARCA_ENDPOINTS.homologacion.wsfecred);
    expect(new Headers(request?.headers).get('SOAPAction')).toBe(`"${fecredNs}consultarMontoObligadoRecepcion"`);
    const operation = requiredChild(requiredChild(parseXml(String(request?.body)), 'Body'), 'consultarMontoObligadoRecepcionRequest');
    expect(operation.namespace).toBe(fecredNs);
    expect(requiredChild(operation, 'authRequest').namespace).toBe('');
    expect(requiredChild(requiredChild(operation, 'authRequest'), 'token').text).toBe('wsfecred<&');
    expect(child(operation, 'cuitConsultada')?.text).toBe(receptor);
    expect(child(operation, 'fechaEmision')?.text).toBe('2027-01-05');
  });

  it('distingue al receptor no obligado de un error funcional o de formato', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => credResponse('<obligado>N</obligado>'))
      .mockImplementationOnce(async () => credResponse(
        '<arrayErrores><codigoDescripcion><codigo>1</codigo><descripcion>Error sintético</descripcion></codigoDescripcion></arrayErrores>' +
        '<arrayErroresFormato><codigoDescripcionString><codigo>XSD</codigo><descripcion>Error de formato</descripcion></codigoDescripcionString></arrayErroresFormato>',
      ));
    const { wsfecred } = clients(fetcher);
    const input = { cuitConsultada: receptor, fechaEmision: '2027-01-05' };
    await expect(wsfecred.consultarMontoObligadoRecepcion(input)).resolves.toMatchObject({ obligado: false, montoDesde: undefined });
    await expect(wsfecred.consultarMontoObligadoRecepcion(input)).rejects.toMatchObject({
      name: 'ArcaServiceError', errors: [{ code: '1' }, { code: 'XSD' }],
    });
  });
});

describe('XML y QR', () => {
  it.each([
    '<!DOCTYPE a [<!ENTITY x "prueba">]><a>&x;</a>',
    '<a>&toString;</a>',
    '<a>&#xD800;</a>',
    '<a><b></a>',
    '<a x="1" x="2" />',
  ])('rechaza XML inválido o DTD', (xml) => {
    expect(() => parseXml(xml)).toThrow(ArcaProtocolError);
  });

  it('genera URL de ARCA con JSON v1 en Base64 y preserva valores numéricos largos', () => {
    const input = {
      fecha: '2027-01-05', cuit: issuer, ptoVta: 8, tipoCmp: 201, nroCmp: 19, importe: '121.00',
      moneda: 'DOL', ctz: '1234.500001', tipoDocRec: 80, nroDocRec: receptor, tipoCodAut: 'E', codAut: cae,
    } as const;
    const qr = new URL(buildArcaQrUrl(input));
    expect(() => buildArcaQrUrl({ ...input, moneda: ['DOL'] as unknown as string })).toThrow(/moneda/);
    expect(qr.origin + qr.pathname).toBe('https://www.arca.gob.ar/fe/qr/');
    const decoded = (url: URL) => Buffer.from(url.searchParams.get('p')!, 'base64').toString('utf8');
    expect(JSON.parse(decoded(qr))).toEqual({
      ...input, ver: 1, cuit: Number(issuer), nroDocRec: Number(receptor), importe: 121, ctz: 1234.500001, codAut: Number(cae),
    });
    expect(decoded(new URL(buildArcaQrUrl({ ...input, nroDocRec: '99999999999999999999', ctz: '9999999999999.999999' }))))
      .toContain('"ctz":9999999999999.999999,"tipoDocRec":80,"nroDocRec":99999999999999999999');
    expect(decoded(new URL(buildArcaQrUrl({ ...input, tipoDocRec: undefined, nroDocRec: undefined }))))
      .not.toContain('nroDocRec');
  });
});
