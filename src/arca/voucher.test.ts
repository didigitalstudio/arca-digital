import { describe, expect, it, vi } from 'vitest';
import { ArcaValidationError, buildArcaQrUrl, createArcaClient, validateVoucher, type VoucherInput } from './index';

vi.mock('./cms', () => ({
  prepareSigner: vi.fn(async () => ({ fingerprint: 'sintetico', assertValidAt() {}, sign: async () => 'CMS' })),
}));

const issuer = '30000000007';
const receptor = '30999999995';
const cbu = '0000000000000000000000';
const now = new Date('2026-12-02T15:00:00Z');
const soapNs = 'http://schemas.xmlsoap.org/soap/envelope/';
const wsfeNs = 'http://ar.gov.afip.dif.FEV1/';

const base = {
  PtoVta: 11, CbteNro: 1, Concepto: 1 as const, DocTipo: 80 as const, DocNro: receptor, CbteFch: '20261202',
  ImpTotal: '121.00', ImpTotConc: 0, ImpNeto: 100, ImpOpEx: 0, ImpTrib: 0, ImpIVA: 21,
  Iva: [{ Id: 5, BaseImp: 100, Importe: 21 }], MonId: 'PES' as const, MonCotiz: 1, CondicionIVAReceptorId: 1,
};
const facturaA: VoucherInput = { ...base, CbteTipo: 1 };
const fce: VoucherInput = {
  ...base, CbteTipo: 201, FchVtoPago: '20261217', MonId: 'DOL', MonCotiz: '1534.000000', CanMisMonExt: 'S',
  Opcionales: [{ Id: '2101', Valor: cbu }, { Id: '27', Valor: 'SCA' }, { Id: '23', Valor: 'OC 4500012345' }],
};
const facturaB: VoucherInput = {
  ...base, CbteTipo: 6, DocTipo: 99, DocNro: '0', CondicionIVAReceptorId: 5,
};

function client(body: string, operation: string, fetcher?: ReturnType<typeof vi.fn>) {
  const f = fetcher ?? vi.fn(async () => new Response(
    `<?xml version="1.0"?><s:Envelope xmlns:s="${soapNs}"><s:Body><f:${operation}Response xmlns:f="${wsfeNs}" xmlns="${wsfeNs}">` +
    `<f:${operation}Result>${body}</f:${operation}Result></f:${operation}Response></s:Body></s:Envelope>`));
  return {
    fetcher: f,
    client: createArcaClient({ environment: 'homologacion', cuit: issuer, certificatePem: 'c', privateKeyPem: 'k' }, {
      fetch: f as unknown as typeof fetch, now: () => now,
      ticketStore: {
        async get() { return { token: 't', sign: 's', generationTime: now.toISOString(), expirationTime: '2026-12-03T00:00:00Z' }; },
        async put() { throw new Error('no debería pedir TA nuevo'); },
      },
    }),
  };
}

const fails = (input: VoucherInput, pattern: RegExp, context = {}) =>
  expect(() => validateVoucher(input, issuer, context)).toThrowError(pattern);

describe('Factura B (baja prioridad)', () => {
  it('acepta consumidor final sin identificar con IVA discriminado', () => {
    expect(() => validateVoucher(facturaB, issuer, { presentationDate: '20261202' })).not.toThrow();
  });
  it('exige documento 0 para DocTipo 99 y DNI de 7-8 dígitos para 96', () => {
    fails({ ...facturaB, DocNro: '123' }, /documento 0/);
    fails({ ...facturaB, DocTipo: 96, DocNro: '123' }, /DNI/);
    expect(() => validateVoucher({ ...facturaB, DocTipo: 96, DocNro: '30123456' }, issuer)).not.toThrow();
  });
  it('separa condiciones de IVA por clase', () => {
    fails({ ...facturaB, CondicionIVAReceptorId: 1 }, /clase B/);
    fails({ ...facturaA, CondicionIVAReceptorId: 5 }, /clase A/);
  });
  it('la clase A sigue exigiendo CUIT', () => {
    fails({ ...facturaA, DocTipo: 99, DocNro: '0' }, /requiere CUIT/);
  });
  it('la NC B (8) se asocia a una factura B y no a una A', () => {
    const nc = { ...facturaB, CbteTipo: 8 as const, CbtesAsoc: [{ Tipo: 6, PtoVta: 11, Nro: 3 }] };
    expect(() => validateVoucher(nc, issuer)).not.toThrow();
    fails({ ...nc, CbtesAsoc: [{ Tipo: 1, PtoVta: 11, Nro: 3 }] }, /asociado incompatible/);
  });
});

describe('FCE A (201/202/203)', () => {
  it('FCE en USD con cobro en USD y referencia comercial es válida', () => {
    expect(() => validateVoucher(fce, issuer, { presentationDate: '20261202' })).not.toThrow();
  });
  it('rechaza CBU de largo incorrecto, falta de SCA/ADC y falta de vencimiento', () => {
    fails({ ...fce, Opcionales: [{ Id: '2101', Valor: '123' }, { Id: '27', Valor: 'SCA' }] }, /CBU de 22/);
    fails({ ...fce, Opcionales: [{ Id: '2101', Valor: cbu }] }, /opción de transferencia/);
    fails({ ...fce, FchVtoPago: undefined } as unknown as VoucherInput, /vencimiento/);
    fails({ ...fce, FchVtoPago: '20261201' }, /igual o posterior a la emisión/);
  });
  it('rechaza referencias comerciales repetidas o de más de 50 caracteres', () => {
    const ok = [{ Id: '2101' as const, Valor: cbu }, { Id: '27' as const, Valor: 'ADC' as const }];
    fails({ ...fce, Opcionales: [...ok, { Id: '23', Valor: 'OC1' }, { Id: '23', Valor: 'OC1' }] }, /repetida/);
    fails({ ...fce, Opcionales: [...ok, { Id: '23', Valor: 'x'.repeat(51) }] }, /entre 1 y 50/);
  });
  it('NC FCE de anulación con importe 0 es válida; sin marca S/N no', () => {
    const nc: VoucherInput = {
      ...fce, CbteTipo: 203, ImpTotal: 0, ImpNeto: 0, ImpIVA: 0, Iva: undefined, CbtesAsoc: [{ Tipo: 201, PtoVta: 5, Nro: 10, Cuit: issuer, CbteFch: '20261120' }],
      Opcionales: [{ Id: '22', Valor: 'S' }],
    };
    expect(() => validateVoucher(nc, issuer, { associatedFceRejected: true })).not.toThrow();
    fails(nc, /marca de anulación debe coincidir/, { associatedFceRejected: false });
    fails({ ...nc, Opcionales: [] }, /marca de anulación/);
    fails({ ...nc, CbtesAsoc: [{ Tipo: 201, PtoVta: 5, Nro: 10, Cuit: receptor, CbteFch: '20261120' }] }, /emisor/);
  });
});

describe('Tributos (apagado por configuración, soportado por el motor)', () => {
  it('serializa la percepción de IIBB (Id 7) y exige que ImpTrib coincida', async () => {
    const withTax: VoucherInput = {
      ...facturaA, ImpTotal: '123.00', ImpTrib: 2,
      Tributos: [{ Id: 7, Desc: 'Perc. IIBB', BaseImp: 100, Alic: 2, Importe: 2 }],
    };
    const { client: c, fetcher } = client('', 'FECAESolicitar');
    await expect(c.wsfe.FECAESolicitar(withTax, {})).rejects.toBeDefined(); // respuesta vacía → incierto, pero ya enviado
    expect(String(fetcher.mock.calls[0][1].body)).toContain('<Tributos><Tributo><Id>7</Id><Desc>Perc. IIBB</Desc><BaseImp>100</BaseImp><Alic>2</Alic><Importe>2</Importe></Tributo></Tributos>');
    fails({ ...withTax, ImpTrib: 3 }, /ImpTotal|ImpTrib/);
  });
});

describe('consultas', () => {
  it('FEParamGetTiposTributos devuelve el catálogo', async () => {
    const { client: c } = client('<ResultGet><TributoTipo><Id>7</Id><Desc>Percepción de Ingresos Brutos</Desc><FchDesde>20100917</FchDesde><FchHasta>NULL</FchHasta></TributoTipo></ResultGet>', 'FEParamGetTiposTributos');
    const r = await c.wsfe.FEParamGetTiposTributos();
    expect(r.tributes).toEqual([{ id: 7, description: 'Percepción de Ingresos Brutos', validFrom: '20100917', validTo: 'NULL' }]);
  });
  it('un error de ARCA se informa como ArcaServiceError', async () => {
    const { client: c } = client('<Errors><Err><Code>600</Code><Msg>No autorizado</Msg></Err></Errors>', 'FEParamGetTiposTributos');
    await expect(c.wsfe.FEParamGetTiposTributos()).rejects.toMatchObject({ errors: [{ code: '600' }] });
  });
});

describe('QR RG 4892', () => {
  it('codifica JSON v1 verificable (decodificado coincide con el comprobante)', () => {
    const url = buildArcaQrUrl({
      fecha: '2026-12-02', cuit: issuer, ptoVta: 11, tipoCmp: 201, nroCmp: 1, importe: '8835906.40',
      moneda: 'DOL', ctz: '1534', tipoDocRec: 80, nroDocRec: receptor, tipoCodAut: 'E', codAut: '70123456789012',
    });
    expect(url.startsWith('https://www.arca.gob.ar/fe/qr/?p=')).toBe(true);
    const json = Buffer.from(decodeURIComponent(url.split('?p=')[1]), 'base64').toString();
    expect(JSON.parse(json)).toMatchObject({
      ver: 1, fecha: '2026-12-02', cuit: 30000000007, ptoVta: 11, tipoCmp: 201, nroCmp: 1, importe: 8835906.4,
      moneda: 'DOL', ctz: 1534, tipoDocRec: 80, nroDocRec: 30999999995, tipoCodAut: 'E', codAut: 70123456789012,
    });
  });
  it('rechaza una cotización 1 distinta para PES y códigos de autorización inválidos', () => {
    const input = { fecha: '2026-12-02', cuit: issuer, ptoVta: 11, tipoCmp: 1, nroCmp: 1, importe: '1', moneda: 'PES', ctz: '1', tipoCodAut: 'E' as const, codAut: '70123456789012' };
    expect(() => buildArcaQrUrl({ ...input, ctz: '2' })).toThrow(ArcaValidationError);
    expect(() => buildArcaQrUrl({ ...input, codAut: '123' })).toThrow(ArcaValidationError);
  });
});
