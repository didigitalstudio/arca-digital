// PDF del comprobante: Factura, ND y NC clase A y B, y FCE A.
// Los importes fiscales salen del comprobante autorizado, no de los renglones.
// Qué dato va en cada lugar y por qué norma: docs/PDF.md.

import { PDFDocument, StandardFonts, degrees, rgb, type PDFPage } from 'pdf-lib';
import QRCode from 'qrcode';
import type { ArcaEnvironment } from '../arca/config';
import { buildArcaQrUrl } from '../arca/qr';
import type { Decimal, VoucherInput } from '../arca/types';
import { isCalendarDate, scaledDecimal } from '../arca/validation';
import { assertVoucherDocument, WINANSI, type LineVat, type VoucherDocument } from './document';
import { fceClauses, isClassB, RECEIVER_VAT_LABELS, voucherLegends } from './legends';
import { amountInWords } from './words';

export { assertVoucherDocument, type LineVat, type VoucherDocument } from './document';

export interface VoucherPdfInput {
  voucher: VoucherInput;
  document: VoucherDocument;
  environment: ArcaEnvironment;
  cuit: string;
  /** Sin autorización se genera un borrador, marcado como tal y sin QR. */
  authorization?: { cae: string; /** yyyy-MM-dd */ expiresOn: string };
  /** Códigos de las observaciones de ARCA: definen leyendas obligatorias. */
  arcaCodes?: readonly string[];
  logo?: { bytes: Uint8Array; format: 'png' | 'jpeg' };
}

const NAMES: Record<number, string> = {
  1: 'FACTURA', 2: 'NOTA DE DÉBITO', 3: 'NOTA DE CRÉDITO', 6: 'FACTURA', 7: 'NOTA DE DÉBITO', 8: 'NOTA DE CRÉDITO',
  201: 'FACTURA DE CRÉDITO ELECTRÓNICA MiPyMEs (FCE)',
  202: 'NOTA DE DÉBITO ELECTRÓNICA MiPyMEs (FCE)',
  203: 'NOTA DE CRÉDITO ELECTRÓNICA MiPyMEs (FCE)',
};
const VAT_RATES: Record<number, string> = { 3: '0 %', 4: '10,5 %', 5: '21 %', 6: '27 %', 8: '5 %', 9: '2,5 %' };
const vatLabel = (vat?: LineVat) => (typeof vat === 'number' ? VAT_RATES[vat] : vat === 'exento' ? 'Exento' : vat ? 'No gravado' : '');
const DOCUMENTS: Record<number, string> = { 80: 'CUIT', 86: 'CUIL', 87: 'CDI', 91: 'Documento extranjero', 94: 'Pasaporte', 96: 'DNI' };

/** Lo que la fuente no tiene se reemplaza: una factura autorizada tiene que poder imprimirse. */
const printable = (text: string) =>
  Array.from(text.normalize('NFC').replace(/\s/g, ' '), (char) => (WINANSI.test(char) ? char : '?')).join('');

const cents = (value: Decimal, field: string) => scaledDecimal(value, field);
const grouped = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const format = (value: bigint) => {
  const digits = value.toString().padStart(3, '0');
  return `${grouped(digits.slice(0, -2))},${digits.slice(-2)}`;
};
const decimal = (value: Decimal) => {
  const [whole, fraction] = String(value).split('.');
  return grouped(whole) + (fraction ? `,${fraction}` : '');
};
/** Acepta yyyyMMdd e yyyy-MM-dd. */
const date = (value: string) => value.replaceAll('-', '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$3/$2/$1');
const cuitText = (value: string) => value.replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3');
const voucherNumber = (point: number, number: number) => `${String(point).padStart(5, '0')}-${String(number).padStart(8, '0')}`;
const option = (voucher: VoucherInput, id: string) => voucher.Opcionales?.find((item) => item.Id === id)?.Valor;

export function voucherQrUrl({ voucher, cuit, authorization }: Pick<VoucherPdfInput, 'voucher' | 'cuit'> & { authorization: { cae: string } }) {
  if (voucher.MonCotiz === undefined) {
    throw new Error('Falta la cotización. Si no la informaste al emitir, tomá la que registró ARCA con FECompConsultar.');
  }
  const issued = voucher.CbteFch;
  return buildArcaQrUrl({
    fecha: `${issued.slice(0, 4)}-${issued.slice(4, 6)}-${issued.slice(6)}`,
    cuit, ptoVta: voucher.PtoVta, tipoCmp: voucher.CbteTipo, nroCmp: voucher.CbteNro,
    importe: voucher.ImpTotal, moneda: voucher.MonId, ctz: voucher.MonCotiz,
    // Sin identificar (99), el documento no corresponde y se omite.
    ...(voucher.DocTipo === 99 ? {} : { tipoDocRec: voucher.DocTipo, nroDocRec: voucher.DocNro }),
    tipoCodAut: 'E', codAut: authorization.cae,
  });
}

export async function buildVoucherPdf(input: VoucherPdfInput): Promise<Uint8Array> {
  const { voucher, document, environment, cuit, authorization, arcaCodes } = input;
  const { issuer, receiver } = document;
  const type = voucher.CbteTipo;
  const classB = isClassB(type);
  const fce = type >= 201;
  const note = !(type === 1 || type === 6 || type === 201);
  const currency = voucher.MonId === 'DOL' ? 'USD' : '$';
  assertVoucherDocument(voucher, document, false);
  if (authorization && !(/^[1-9]\d{13}$/.test(authorization.cae) && isCalendarDate(authorization.expiresOn, 'iso'))) {
    throw new Error('El CAE o su vencimiento (yyyy-MM-dd) no son válidos.');
  }

  const pdf = await PDFDocument.create();
  const serial = voucherNumber(voucher.PtoVta, voucher.CbteNro);
  pdf.setTitle(`${NAMES[type]} ${classB ? 'B' : 'A'} ${authorization ? serial : '(borrador)'}`);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  // Un logo ilegible no puede impedir que salga una factura autorizada.
  const logo = input.logo && await (input.logo.format === 'png' ? pdf.embedPng(input.logo.bytes) : pdf.embedJpg(input.logo.bytes)).catch(() => undefined);
  const ink = rgb(0.1, 0.1, 0.12);
  const rule = rgb(0.7, 0.72, 0.75);
  const [left, right, top, bottom] = [40, 555, 800, 50];
  const middle = (left + right) / 2;
  let page!: PDFPage;
  let y = 0;

  const widthOf = (text: string, size: number, strong = false) => (strong ? bold : regular).widthOfTextAtSize(printable(text), size);
  const write = (text: string, x: number, at: number, size = 9, strong = false) =>
    page.drawText(printable(text), { x, y: at, size, font: strong ? bold : regular, color: ink });
  const writeRight = (text: string, x: number, at: number, size = 9, strong = false) => write(text, x - widthOf(text, size, strong), at, size, strong);
  const writeCenter = (text: string, x: number, at: number, size = 9, strong = false) => write(text, x - widthOf(text, size, strong) / 2, at, size, strong);
  const line = (at: number) => page.drawLine({ start: { x: left, y: at }, end: { x: right, y: at }, thickness: 0.7, color: rule });

  function wrap(text: string, width: number, size: number, strong = false): string[] {
    const rows: string[] = [];
    for (const paragraph of text.split(/\r?\n/).filter((part) => part.trim())) {
      let row = '';
      for (const word of paragraph.trim().split(/\s+/)) {
        if (widthOf(row ? `${row} ${word}` : word, size, strong) <= width) {
          row = row ? `${row} ${word}` : word;
          continue;
        }
        if (row) rows.push(row);
        row = '';
        // Una palabra más ancha que la columna se parte.
        for (const char of word) {
          if (widthOf(row + char, size, strong) > width) { rows.push(row); row = ''; }
          row += char;
        }
      }
      rows.push(row);
    }
    return rows;
  }

  // ── Encabezado: emisor a la izquierda, letra al centro, comprobante a la derecha ──
  const logoSize = logo?.scaleToFit(80, 60);
  const issuerX = left + 8 + (logoSize ? logoSize.width + 8 : 0);
  // La cabecera se repite en cada hoja: sin saltos de línea, su alto queda acotado por los largos que controla `document.ts`.
  const flat = (text: string, width: number, size: number, strong = false) => wrap(text.replace(/\s+/g, ' '), width, size, strong);
  const rightX = middle + 36;
  type HeaderText = [text: string | undefined, size: number, strong?: boolean];
  const issuerTexts: HeaderText[] = [[issuer.tradeName, 12, true], [issuer.legalName, 10, true],
    [issuer.address, 8.5], [issuer.vatCondition, 8.5], [issuer.contact, 8.5]];
  const voucherTexts: HeaderText[] = [[NAMES[type], 12, true], [authorization ? `Nº ${serial}` : 'Nº (sin asignar)', 11, true],
    [document.headerLegend, 9, true],
    [issuer.issuePlace ? `Lugar y fecha de emisión: ${issuer.issuePlace}, ${date(voucher.CbteFch)}` : `Fecha de emisión: ${date(voucher.CbteFch)}`, 8.5],
    [`CUIT: ${cuitText(cuit)}`, 8.5], [`Ingresos Brutos: ${issuer.grossIncome}`, 8.5], [`INICIO DE ACTIVIDADES: ${date(issuer.activityStart)}`, 8.5]];
  const layout = (texts: HeaderText[], width: number, scale: number) => texts.flatMap(([text, base, strong = false]) =>
    (text ? flat(text, width, base * scale, strong) : []).map((row) => ({ text: row, size: base * scale, strong })));
  const heightOf = (rows: { size: number }[]) => rows.reduce((total, row) => total + row.size + 3.5, 0);
  // Si la cabecera ocupa demasiado, se achica la letra: tiene que quedar lugar para el contenido.
  let scale = 1;
  let [issuerRows, voucherRows] = [layout(issuerTexts, middle - 34 - issuerX, scale), layout(voucherTexts, right - 6 - rightX, scale)];
  while (scale > 0.6 && Math.max(heightOf(issuerRows), heightOf(voucherRows)) > 220) {
    scale -= 0.1;
    [issuerRows, voucherRows] = [layout(issuerTexts, middle - 34 - issuerX, scale), layout(voucherTexts, right - 6 - rightX, scale)];
  }
  // El recuadro mide al menos 3 cm de alto (RG 1415, Anexo II, B).
  const boxHeight = Math.max(95, heightOf(issuerRows) + 16, heightOf(voucherRows) + 16);

  function header(): void {
    page = pdf.addPage([595.28, 841.89]);
    const marks = [...(authorization ? [] : ['BORRADOR']), ...(environment === 'homologacion' ? ['PRUEBA'] : [])];
    if (marks.length) {
      page.drawText(`${marks.join(' - ')} - SIN VALIDEZ FISCAL`, {
        x: 90, y: 200, size: 32, font: bold, rotate: degrees(50), color: rgb(0.75, 0.1, 0.1), opacity: 0.16,
      });
    }
    writeCenter('ORIGINAL', middle, top + 6, 9, true);
    page.drawRectangle({ x: left, y: top - boxHeight, width: right - left, height: boxHeight, borderColor: rule, borderWidth: 1 });
    page.drawLine({ start: { x: middle, y: top - 52 }, end: { x: middle, y: top - boxHeight }, thickness: 1, color: rule });
    page.drawRectangle({ x: middle - 26, y: top - 52, width: 52, height: 52, color: rgb(1, 1, 1), borderColor: ink, borderWidth: 1.2 });
    writeCenter(classB ? 'B' : 'A', middle, top - 32, 28, true);
    writeCenter(`Código Nº ${String(type).padStart(2, '0')}`, middle, top - 46, 6.8, true);
    if (logo && logoSize) page.drawImage(logo, { x: left + 6, y: top - 8 - logoSize.height, ...logoSize });
    for (const [rows, x] of [[issuerRows, issuerX], [voucherRows, rightX]] as const) {
      let at = top - 6;
      for (const row of rows) {
        at -= row.size + 3.5;
        write(row.text, x, at, row.size, row.strong);
      }
    }
    y = top - boxHeight - 18;
  }
  const ensure = (height: number) => { if (y - height < bottom) header(); };
  function paragraph(text: string, size = 9, strong = false): void {
    for (const row of wrap(text, right - left, size, strong)) {
      ensure(size + 4);
      write(row, left, y, size, strong);
      y -= size + 4;
    }
  }

  header();

  // ── Receptor y operación ──
  paragraph(`Señor(es): ${receiver.name?.trim() || 'Consumidor final'}`, 10, true);
  if (DOCUMENTS[voucher.DocTipo]) {
    paragraph(`${DOCUMENTS[voucher.DocTipo]}: ${[80, 86, 87].includes(voucher.DocTipo) ? cuitText(voucher.DocNro) : voucher.DocNro}`);
  }
  paragraph(`Condición frente al IVA: ${RECEIVER_VAT_LABELS[voucher.CondicionIVAReceptorId] ?? 'Sin informar'}`);
  if (receiver.address) paragraph(`Domicilio: ${receiver.address}`);
  paragraph(`Condición de venta: ${document.saleCondition}`);
  if (voucher.FchServDesde && voucher.FchServHasta) paragraph(`Período facturado: ${date(voucher.FchServDesde)} al ${date(voucher.FchServHasta)}`);
  if (voucher.FchVtoPago) paragraph(`Vencimiento para el pago: ${date(voucher.FchVtoPago)}`);
  if (document.remitos?.length) paragraph(`Remitos: ${document.remitos.join(' - ')}`);
  const references = [...(document.references ?? []), ...(voucher.Opcionales ?? []).filter((item) => item.Id === '23').map((item) => item.Valor)];
  if (references.length) paragraph(`Referencias: ${[...new Set(references)].join(' - ')}`);
  for (const item of voucher.CbtesAsoc ?? []) {
    const name = NAMES[item.Tipo] ? `${NAMES[item.Tipo]} ${isClassB(item.Tipo) ? 'B' : 'A'}` : `Comprobante tipo ${item.Tipo}`;
    paragraph(`Comprobante asociado: ${name} ${voucherNumber(item.PtoVta, item.Nro)}${item.CbteFch ? ` del ${date(item.CbteFch)}` : ''}`);
  }

  // ── Renglones ──
  const columns = classB ? { quantity: 350, price: 450 } : { quantity: 310, price: 400, vat: 460 };
  const descriptionWidth = columns.quantity - 70 - left;
  function tableHeader(): void {
    page.drawRectangle({ x: left, y: y - 5, width: right - left, height: 16, color: rgb(0.93, 0.94, 0.95) });
    write('Detalle', left + 4, y, 8.5, true);
    writeRight('Cantidad', columns.quantity, y, 8.5, true);
    writeRight('Precio unit.', columns.price, y, 8.5, true);
    if (columns.vat) writeRight('IVA', columns.vat, y, 8.5, true);
    writeRight(classB ? 'Importe' : 'Subtotal', right - 4, y, 8.5, true);
    y -= 18;
  }
  y -= 6;
  ensure(40);
  tableHeader();
  for (const item of document.lines) {
    const description = wrap(item.description, descriptionWidth, 8.5);
    if (item.discount && cents(item.discount, 'lines.discount') > 0n) {
      description.push(...wrap(`Bonificación: ${currency} ${format(cents(item.discount, 'lines.discount'))}`, descriptionWidth, 8.5));
    }
    const cells: [string[], number][] = [
      [wrap(`${decimal(item.quantity)}${item.unit ? ` ${item.unit}` : ''}`, 62, 8.5), columns.quantity],
      [wrap(decimal(item.unitPrice), 84, 8.5), columns.price],
      ...(columns.vat ? [[wrap(vatLabel(item.vat), 54, 8.5), columns.vat] as [string[], number]] : []),
      [wrap(format(cents(item.amount, 'lines.amount')), 88, 8.5), right - 4],
    ];
    const height = Math.max(description.length, ...cells.map(([rows]) => rows.length));
    for (let index = 0; index < height; index++) {
      if (y - 12 < bottom) { header(); tableHeader(); }
      if (description[index]) write(description[index], left + 4, y, 8.5);
      for (const [rows, x] of cells) if (rows[index]) writeRight(rows[index], x, y, 8.5);
      y -= 12;
    }
    y -= 3;
  }
  ensure(10);
  line(y + 6);
  y -= 8;

  // ── Totales, siempre del comprobante informado a ARCA ──
  const amount = (value: Decimal) => `${currency} ${format(cents(value, 'importe'))}`;
  const positive = (value: Decimal) => cents(value, 'importe') > 0n;
  const taxes = (voucher.Tributos ?? []).map((item, index): [string, string] => {
    const norm = document.tributeNorms?.[index];
    return [`${item.Desc || `Tributo ${item.Id}`}${norm ? ` (${norm})` : ''}`, amount(item.Importe)];
  });
  const totals: [string, string][] = classB ? taxes : [
    ['Importe neto gravado', amount(voucher.ImpNeto)],
    ...(positive(voucher.ImpOpEx) ? [['Importe exento', amount(voucher.ImpOpEx)] as [string, string]] : []),
    ...(positive(voucher.ImpTotConc) ? [['Importe no gravado', amount(voucher.ImpTotConc)] as [string, string]] : []),
    ...(voucher.Iva ?? []).map((item): [string, string] => [`IVA ${VAT_RATES[item.Id] ?? `(código ${item.Id})`}`, amount(item.Importe)]),
    ...taxes,
  ];
  for (const [label, value] of totals) {
    wrap(label, 140, 9).forEach((row, index) => {
      ensure(13);
      write(row, 320, y);
      if (index === 0) writeRight(value, right - 4, y);
      y -= 13;
    });
  }
  y -= 4;
  ensure(20);
  write('IMPORTE TOTAL', 320, y, 11, true);
  writeRight(amount(voucher.ImpTotal), right - 4, y, 11, true);
  y -= 20;
  if (voucher.MonId === 'DOL') {
    // Centavos × cotización con seis decimales, redondeado al centavo.
    const pesos = (cents(voucher.ImpTotal, 'ImpTotal') * scaledDecimal(voucher.MonCotiz, 'MonCotiz', 13, 6) + 500_000n) / 1_000_000n;
    paragraph(`Moneda: dólar estadounidense. Tipo de cambio de emisión: $ ${decimal(voucher.MonCotiz)}. Equivalente a esa cotización: $ ${format(pesos)}.`);
    if (!note) paragraph(`Cancelación en ${voucher.CanMisMonExt === 'S' ? 'dólares estadounidenses' : 'pesos argentinos'}.`);
  }

  // ── Observaciones, pago y leyendas ──
  if (document.notes) paragraph(`${note ? 'Motivo' : 'Observaciones'}: ${document.notes}`);
  if (type === 201) {
    paragraph(`Importe a pagar: ${amountInWords(cents(voucher.ImpTotal, 'ImpTotal'), voucher.MonId)}`, 9, true);
    paragraph(`CBU del emisor: ${option(voucher, '2101')}${option(voucher, '2102') ? ` - Alias: ${option(voucher, '2102')}` : ''}`);
    paragraph(`Opción de transferencia: ${option(voucher, '27') === 'ADC' ? 'Agente de Depósito Colectivo (ADC)' : 'Sistema de Circulación Abierta (SCA)'}`);
  } else if (fce) {
    paragraph(option(voucher, '22') === 'S' ? 'Anulación: S. El comprador rechazó el comprobante asociado.' : 'Anulación: N.');
  }
  if (document.paymentDetails?.length && !note) paragraph(`Datos para el pago: ${document.paymentDetails.join(' - ')}`);
  for (const legend of [...voucherLegends({ voucherType: type, receiverVatId: voucher.CondicionIVAReceptorId, arcaCodes }), ...(document.legends ?? [])]) {
    paragraph(legend, 8.5);
  }

  if (type === 201) for (const clause of fceClauses(voucher.CbteFch)) paragraph(clause, 7);

  // ── Pie de la última hoja: QR, transparencia fiscal y CAE ──
  if (y < bottom + 115) header();
  const base = bottom + 100;
  line(base + 8);
  if (authorization) {
    const { modules } = QRCode.create(voucherQrUrl({ voucher, cuit, authorization }), { errorCorrectionLevel: 'M' });
    const cell = 100 / (modules.size + 8); // cuatro módulos de margen por lado
    for (let row = 0; row < modules.size; row++) {
      for (let column = 0; column < modules.size; column++) {
        if (modules.get(row, column)) {
          page.drawRectangle({ x: left + (column + 4) * cell, y: base - (row + 5) * cell, width: cell, height: cell, color: rgb(0, 0, 0) });
        }
      }
    }
    write('Comprobante Autorizado', 358, base - 20, 11, true);
    write(`CAE Nº: ${authorization.cae}`, 358, base - 42, 12, true);
    write(`Fecha de Vto. de CAE: ${date(authorization.expiresOn)}`, 358, base - 60, 12, true);
  } else {
    write('Borrador sin CAE: no válido como comprobante.', 330, base - 20, 9, true);
  }
  if (classB) {
    const x = left + (authorization ? 108 : 0);
    page.drawRectangle({ x, y: base - 62, width: 200, height: 62, borderColor: rule, borderWidth: 0.8 });
    write('Régimen de Transparencia Fiscal al', x + 6, base - 12, 8, true);
    write('Consumidor (Ley 27.743)', x + 6, base - 22, 8, true);
    const fit = (text: string, at: number) => {
      let size = 8;
      while (size > 5 && widthOf(text, size) > 188) size -= 0.25;
      write(text, x + 6, at, size);
    };
    fit(`IVA Contenido: ${amount(voucher.ImpIVA)}`, base - 38);
    if (document.otherNationalTaxes !== undefined) fit(`Otros Impuestos Nacionales Indirectos: ${amount(document.otherNationalTaxes)}`, base - 52);
  }

  const pages = pdf.getPages();
  pages.forEach((current, index) => {
    page = current;
    writeRight(`Hoja ${index + 1} de ${pages.length}`, right, 30, 8);
  });
  return pdf.save();
}
