import { mkdir, writeFile } from 'node:fs/promises';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream, PDFRef } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import type { VoucherInput } from '../arca/types';
import { fceAcceptanceDays, MONOTRIBUTO_LEGEND, NO_CREDIT_LEGEND, voucherLegends } from './legends';
import { amountInWords } from './words';
import { assertVoucherDocument, buildVoucherPdf, voucherQrUrl, type VoucherDocument, type VoucherPdfInput } from './voucher-pdf';

const authorization = { cae: '70123456789012', expiresOn: '2026-12-25' };
const a: VoucherInput = {
  PtoVta: 3, CbteTipo: 1, CbteNro: 124, Concepto: 1, DocTipo: 80, DocNro: '30999999995', CbteFch: '20261215',
  ImpTotal: '1331.00', ImpTotConc: 0, ImpNeto: '1100.00', ImpOpEx: 0, ImpTrib: 0, ImpIVA: '231.00',
  Iva: [{ Id: 5, BaseImp: '1100.00', Importe: '231.00' }], MonId: 'PES', MonCotiz: 1, CondicionIVAReceptorId: 1,
};
const document: VoucherDocument = {
  issuer: {
    legalName: 'Empresa de Ejemplo S.R.L.', tradeName: 'Ejemplo', address: 'Calle Falsa 123, Ciudad (1000)',
    vatCondition: 'IVA RESPONSABLE INSCRIPTO', issuePlace: 'Ciudad', grossIncome: '000-000000-0', activityStart: '2020-01-01', contact: 'ventas@ejemplo.test',
  },
  receiver: { name: 'Cliente de Prueba S.A.', address: 'Avenida Siempreviva 742, Ciudad' },
  lines: [
    { description: 'Producto de muestra', quantity: '2', unit: 'u', unitPrice: '500.00', vat: 5, amount: '1000.00' },
    { description: 'Servicio de entrega con un nombre largo que ocupa más de un renglón en la columna de detalle', quantity: '1', unitPrice: '100.00', vat: 5, amount: '100.00' },
  ],
  saleCondition: 'Cuenta corriente, 30 días',
};
const b: VoucherInput = { ...a, CbteTipo: 6, DocTipo: 99, DocNro: '0', CondicionIVAReceptorId: 5 };
const documentB: VoucherDocument = {
  ...document, receiver: {}, saleCondition: 'Contado', otherNationalTaxes: '0',
  lines: [{ description: 'Producto de muestra', quantity: '1', unitPrice: '1331.00', amount: '1331.00' }],
};
const fce: VoucherInput = {
  ...a, CbteTipo: 201, MonId: 'DOL', MonCotiz: '1500.50', CanMisMonExt: 'N', FchVtoPago: '20270114',
  Opcionales: [{ Id: '2101', Valor: '0000000000000000000000' }, { Id: '27', Valor: 'SCA' }, { Id: '23', Valor: 'OC 4500' }],
};
const credit: VoucherInput = { ...a, CbteTipo: 3, CbtesAsoc: [{ Tipo: 1, PtoVta: 3, Nro: 124, CbteFch: '20261215' }] };
// Homologación: las muestras salen con la marca «sin validez fiscal».
const base = { environment: 'homologacion' as const, cuit: '30000000007', authorization };

const credit203: VoucherInput = {
  ...a, CbteTipo: 203, CbtesAsoc: [{ Tipo: 201, PtoVta: 3, Nro: 124, Cuit: '30000000007', CbteFch: '20261215' }], Opcionales: [{ Id: '22', Valor: 'N' }],
};

/** Texto visible de cada hoja: pdf-lib lo escribe como cadenas hexadecimales en WinAnsi. */
async function visibleText(input: VoucherPdfInput): Promise<string[]> {
  const pdf = await PDFDocument.load(await buildVoucherPdf(input));
  return pdf.getPages().map((page) => {
    const contents = page.node.Contents()!;
    const streams = contents instanceof PDFArray ? contents.asArray().map((item) => pdf.context.lookup(item as PDFRef)) : [contents];
    const source = streams.map((stream) => Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString('latin1')).join('\n');
    return [...source.matchAll(/<([0-9A-F]+)> Tj/g)].map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1')).join('\n');
  });
}

const pages = async (input: VoucherPdfInput, name?: string) => {
  const bytes = await buildVoucherPdf(input);
  // MUESTRAS=1 npm test deja los PDF en .muestras/ para revisarlos a ojo.
  if (process.env.MUESTRAS && name) {
    await mkdir('.muestras', { recursive: true });
    await writeFile(`.muestras/${name}.pdf`, bytes);
  }
  return (await PDFDocument.load(bytes)).getPageCount();
};

describe('PDF del comprobante', () => {
  it('genera A, B, FCE y nota de crédito en una hoja', async () => {
    await expect(pages({ ...base, voucher: a, document }, 'factura-a')).resolves.toBe(1);
    await expect(pages({ ...base, voucher: b, document: documentB }, 'factura-b')).resolves.toBe(1);
    await expect(pages({ ...base, voucher: fce, document: { ...document, paymentDetails: ['Banco de Ejemplo'] } }, 'fce-dolares')).resolves.toBe(1);
    await expect(pages({ ...base, voucher: credit, document: { ...document, notes: 'Devolución' } }, 'nota-credito')).resolves.toBe(1);
    await expect(pages({ ...base, voucher: { ...a, CondicionIVAReceptorId: 6 }, document }, 'a-monotributo')).resolves.toBe(1);
    await expect(pages({ ...base, voucher: { ...credit, CbteTipo: 2 } as VoucherInput, document }, 'nota-debito')).resolves.toBe(1);
    await expect(pages({ ...base, voucher: { ...b, CbteTipo: 8, CbtesAsoc: [{ Tipo: 6, PtoVta: 3, Nro: 1 }] } as VoucherInput, document: documentB }, 'nota-credito-b')).resolves.toBe(1);
    await expect(pages({ ...base, voucher: credit203, document }, 'fce-nota-credito')).resolves.toBe(1);
  });

  it('reparte muchos renglones en varias hojas y tolera caracteres sin soporte', async () => {
    const lines = Array.from({ length: 110 }, (_, i) => ({ description: `Ítem ${i + 1} 🚚`, quantity: '1', unitPrice: '10.00', vat: 5 as const, amount: '10.00' }));
    await expect(pages({ ...base, voucher: a, document: { ...document, lines } }, 'varias-hojas')).resolves.toBeGreaterThan(1);
  });

  it('la FCE lleva importe en letras, lugar, CBU, modalidad y cláusulas', async () => {
    const [page] = await visibleText({ ...base, voucher: fce, document: { ...document, remitos: ['R 0001-00000009'] } });
    for (const expected of ['Código Nº 201', 'Ciudad, 15/12/2026', 'DÓLARES ESTADOUNIDENSES MIL TRESCIENTOS TREINTA Y UNO CON 00/100', 'CBU del emisor',
      'Circulación Abierta', 'veintiún (21)', 'artículo 523', 'Remitos: R 0001-00000009', 'Cancelación en pesos argentinos', 'CAE Nº: 70123456789012']) {
      expect(page.replaceAll('\n', ' ')).toContain(expected);
    }
  });

  it('las notas muestran el asociado y la B, la transparencia fiscal', async () => {
    const note = (voucher: VoucherInput, doc = document) => visibleText({ ...base, voucher, document: doc }).then((all) => all.join('\n'));
    await expect(note(credit)).resolves.toContain('Comprobante asociado: FACTURA A 00003-00000124 del 15/12/2026');
    await expect(note({ ...credit, CbteTipo: 2 } as VoucherInput)).resolves.toContain('NOTA DE DÉBITO');
    const rejected = await note(credit203);
    expect(rejected).toContain('Anulación: N.');
    expect(rejected).not.toContain('artículo 523');
    const classB = await note({ ...b, CbteTipo: 8, CbtesAsoc: [{ Tipo: 6, PtoVta: 3, Nro: 1 }] } as VoucherInput, documentB);
    for (const expected of ['FACTURA B 00003-00000001', 'IVA Contenido: $ 231,00', 'Otros Impuestos Nacionales Indirectos: $ 0,00']) expect(classB).toContain(expected);
    expect(classB).not.toContain('Importe neto gravado');
  });

  it('no pierde tributos ni el total cuando el detalle ocupa varias hojas', async () => {
    const Tributos = Array.from({ length: 40 }, (_, i) => ({ Id: 7, Desc: `Percepción ${i + 1} con una descripción larga de la jurisdicción que la dispone`, BaseImp: 100, Alic: 1, Importe: 1 }));
    const text = (await visibleText({ ...base, voucher: { ...a, ImpTrib: 40, ImpTotal: '1371.00', Tributos }, document })).join('\n');
    for (let i = 1; i <= 40; i++) expect(text).toContain(`Percepción ${i} `);
    expect(text).toContain('IMPORTE TOTAL');
    expect(text).toContain('$ 1.371,00');
  });

  it('una cabecera con saltos de línea no desplaza el contenido', async () => {
    const issuer = { ...document.issuer, address: `Calle 1${'\n'.repeat(70)}Ciudad` };
    await expect(pages({ ...base, voucher: a, document: { ...document, issuer } })).resolves.toBe(1);
    const [page] = await visibleText({ ...base, voucher: a, document: { ...document, issuer } });
    expect(page).toContain('Calle 1 Ciudad');
  });

  it('con logo y los textos más largos que admite, el contenido entra en la hoja', async () => {
    const wide = (length: number) => 'W'.repeat(length);
    const issuer = { ...document.issuer, legalName: wide(150), tradeName: wide(80), address: wide(200), contact: wide(150), vatCondition: wide(80) };
    // PNG válido de 2 × 1.
    const logo = { format: 'png' as const, bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64') };
    const pdf = await PDFDocument.load(await buildVoucherPdf({ ...base, voucher: a, logo, document: { ...document, issuer } }));
    expect(pdf.getPageCount()).toBeLessThanOrEqual(2);
    const heights = pdf.getPages().flatMap((page) => {
      const contents = page.node.Contents()!;
      const streams = contents instanceof PDFArray ? contents.asArray().map((item) => pdf.context.lookup(item as PDFRef)) : [contents];
      const source = streams.map((stream) => Buffer.from(decodePDFRawStream(stream as PDFRawStream).decode()).toString('latin1')).join('\n');
      return [...source.matchAll(/ ([-\d.]+) Tm/g)].map(([, height]) => Number(height));
    });
    expect(heights.length).toBeGreaterThan(20);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(30);
  });

  it('imprime la bonificación y la leyenda de cabecera, e ignora un logo ilegible', async () => {
    const lines = [{ ...document.lines[0], unitPrice: '550.00', discount: '100.00' }, document.lines[1]];
    const [page] = await visibleText({ ...base, voucher: a, document: { ...document, lines, headerLegend: 'PAGO EN CBU INFORMADA' }, logo: { bytes: new Uint8Array([1, 2]), format: 'png' } });
    expect(page).toContain('Bonificación: $ 100,00');
    expect(page).toContain('PAGO EN CBU INFORMADA');
  });

  it('en producción no lleva marca de agua', async () => {
    await expect(visibleText({ ...base, voucher: a, document })).resolves.toEqual([expect.stringContaining('SIN VALIDEZ FISCAL')]);
    await expect(visibleText({ ...base, environment: 'produccion', voucher: a, document })).resolves.toEqual([expect.not.stringContaining('SIN VALIDEZ FISCAL')]);
  });

  it('genera un borrador sin autorización', async () => {
    await expect(pages({ ...base, authorization: undefined, voucher: b, document: documentB }, 'borrador')).resolves.toBe(1);
  });

  it('no imprime renglones que no suman lo autorizado ni comprobantes incompletos', async () => {
    const lines = [{ ...document.lines[0], amount: '999.99', discount: '0.01' }];
    await expect(buildVoucherPdf({ ...base, voucher: a, document: { ...document, lines } })).rejects.toThrow('Los renglones suman 999,99');
    await expect(buildVoucherPdf({ ...base, voucher: a, document: { ...document, issuer: { ...document.issuer, grossIncome: '' } } })).rejects.toThrow('Ingresos Brutos');
    await expect(buildVoucherPdf({ ...base, voucher: a, document: { ...document, receiver: { name: 'X' } } })).rejects.toThrow('domicilio del receptor');
    const check = (voucher: VoucherInput, changes: object) => () => assertVoucherDocument(voucher, { ...document, ...changes });
    expect(check(a, { lines: [{ ...document.lines[0], unitPrice: '499.00' }, document.lines[1]] })).toThrow('renglón 1');
    expect(check(a, { lines: document.lines.map((line) => ({ ...line, vat: 4 })) })).toThrow('IVA de los renglones');
    expect(check(fce, { issuer: { ...document.issuer, issuePlace: undefined } })).toThrow('lugar de emisión');
    expect(check(b, { lines: documentB.lines })).toThrow('otros impuestos nacionales');
    expect(check({ ...b, DocTipo: 80, DocNro: '30999999995', CondicionIVAReceptorId: 4 } as VoucherInput, { lines: documentB.lines, receiver: { name: 'X' } })).toThrow('domicilio del receptor');
    expect(() => assertVoucherDocument(a, undefined)).toThrow('razón social');
    expect(check({ ...b, DocTipo: 96, DocNro: '12345678', CondicionIVAReceptorId: 7 } as VoucherInput, { lines: documentB.lines })).toThrow('CUIT');
    expect(check(a, { notes: 'Resistencia 10 Ω' })).toThrow('Ω');
    // Diferencias que ARCA admite y tributos que no son percepciones.
    expect(check({ ...a, Iva: [{ Id: 5, BaseImp: '1099.99', Importe: '231.00' }] }, {})).not.toThrow();
    const withTax = (Id: number) => ({ ...fce, ImpTrib: 5, ImpTotal: '1336.00', Tributos: [{ Id, Desc: 'x', BaseImp: 100, Alic: 5, Importe: 5 }] }) as VoucherInput;
    expect(check(withTax(4), {})).not.toThrow();
    expect(check(withTax(7), {})).toThrow('norma de «x»');
  });

  it('el QR lleva los datos autorizados y omite el documento sin identificar', () => {
    const decode = (voucher: VoucherInput) =>
      JSON.parse(Buffer.from(new URL(voucherQrUrl({ voucher, cuit: base.cuit, authorization })).searchParams.get('p')!, 'base64').toString());
    expect(decode(fce)).toEqual({
      ver: 1, fecha: '2026-12-15', cuit: 30000000007, ptoVta: 3, tipoCmp: 201, nroCmp: 124, importe: 1331, moneda: 'DOL', ctz: 1500.5,
      tipoDocRec: 80, nroDocRec: 30999999995, tipoCodAut: 'E', codAut: 70123456789012,
    });
    expect(decode(b)).not.toHaveProperty('tipoDocRec');
    // Nunca se asume cotización 1 para un comprobante en dólares.
    expect(() => decode({ ...a, MonId: 'DOL', MonCotiz: undefined, CanMisMonExt: 'S' } as unknown as VoucherInput)).toThrow('Falta la cotización');
  });
});

describe('leyendas', () => {
  it('agrega la de monotributo en A, por la ficha o por el aviso de ARCA, y nunca en B', () => {
    expect(voucherLegends({ voucherType: 1, receiverVatId: 1 })).toEqual([]);
    expect(voucherLegends({ voucherType: 1, receiverVatId: 6 })).toEqual([MONOTRIBUTO_LEGEND]);
    expect(voucherLegends({ voucherType: 203, receiverVatId: 1, arcaCodes: ['10217'] })).toEqual([MONOTRIBUTO_LEGEND]);
    expect(voucherLegends({ voucherType: 6, receiverVatId: 5, arcaCodes: ['10217'] })).toEqual([]);
    expect(voucherLegends({ voucherType: 1, receiverVatId: 6, arcaCodes: ['10063', '10217'] })).toEqual([NO_CREDIT_LEGEND]);
    expect([fceAcceptanceDays('20251031').days, fceAcceptanceDays('20261215').days, fceAcceptanceDays('20271101').days]).toEqual([15, 21, 15]);
  });

  it('escribe importes en letras', () => {
    expect(amountInWords(0n, 'PES')).toBe('PESOS CERO CON 00/100');
    expect(amountInWords(10_000n, 'PES')).toBe('PESOS CIEN CON 00/100');
    expect(amountInWords(2_100_150n, 'PES')).toBe('PESOS VEINTIÚN MIL UNO CON 50/100');
    expect(amountInWords(123_456_789_012n, 'DOL')).toBe('DÓLARES ESTADOUNIDENSES MIL DOSCIENTOS TREINTA Y CUATRO MILLONES QUINIENTOS SESENTA Y SIETE MIL OCHOCIENTOS NOVENTA CON 12/100');
    expect(amountInWords(100_000_000n, 'PES')).toBe('PESOS UN MILLÓN CON 00/100');
  });
});
