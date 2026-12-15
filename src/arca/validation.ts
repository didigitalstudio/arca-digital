import { ArcaValidationError } from './errors';
import type { ArcaVoucherType, Decimal, VoucherInput } from './types';

const voucherTypes = [1, 2, 3, 6, 7, 8, 201, 202, 203];
const classBTypes = [6, 7, 8];
const ordinaryNoteAssociatedTypes = [1, 2, 3, 4, 5, 34, 39, 60, 63, 88, 991];
const classBNoteAssociatedTypes = [6, 7, 8, 9, 10, 35, 40, 61, 64, 88, 991];
/** Condiciones de IVA del receptor admitidas por clase (FEParamGetCondicionIvaReceptor). */
export const RECEIVER_VAT_BY_CLASS = {
  A: [1, 6, 13, 16],
  B: [4, 5, 7, 8, 9, 10, 15],
} as const;
const fceInvoiceAssociatedTypes = [91, 990, 991, 993, 994, 995];
const fceSupportingTypes = [88, 91, 988, 990, 991, 993, 994, 995, 996, 997];

/** Desde este importe, en pesos, se identifica al consumidor final (RG 5866/2026). Revisalo: cambia por resolución. */
export const CONSUMER_ID_THRESHOLD = 10_000_000;
/** FEParamGetTiposIva, en décimas de punto: 210 = 21 %. */
const VAT_RATES: Record<number, bigint> = { 3: 0n, 4: 105n, 5: 210n, 6: 270n, 8: 50n, 9: 25n };

export function assertValid(condition: unknown, field: string, message: string): asserts condition {
  if (!condition) throw new ArcaValidationError(field, message);
}

export function isCalendarDate(value: string, format: 'compact' | 'iso'): boolean {
  if (typeof value !== 'string') return false;
  const iso = format === 'compact' ? value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : value;
  if (!(format === 'compact' ? /^\d{8}$/ : /^\d{4}-\d{2}-\d{2}$/).test(value) ||
      iso.startsWith('0000')) return false;
  const timestamp = Date.parse(iso);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === iso;
}

export function validateCuit(value: string, field: string): void {
  assertValid(typeof value === 'string' && /^[1-9]\d{10}$/.test(value), field, 'debe tener 11 dígitos');
}

export function validateInteger(value: number, max: number, field: string): void {
  assertValid(Number.isInteger(value) && value >= 1 && value <= max, field, `debe ser un entero entre 1 y ${max}`);
}

export function validateSeries(point: number, type: ArcaVoucherType): void {
  validateInteger(point, 99998, 'PtoVta');
  assertValid(voucherTypes.includes(type), 'CbteTipo', 'tipo de comprobante fuera del alcance');
}

export function scaledDecimal(value: Decimal, field: string, digits = 13, scale = 2): bigint {
  assertValid(typeof value === 'number' || typeof value === 'string', field, 'debe ser un decimal');
  const [whole, fraction = '', extra] = String(value).split('.');
  assertValid(
    /^\d+$/.test(whole) && whole.length <= digits &&
      extra === undefined && /^\d*$/.test(fraction) && fraction.length <= scale &&
      !String(value).endsWith('.'),
    field, `debe ser un decimal no negativo de hasta ${digits} enteros y ${scale} decimales`,
  );
  return BigInt(whole + fraction.padEnd(scale, '0'));
}

export interface VoucherValidationContext {
  /** The catalogs returned by FEParamGetCondicionIvaReceptor for ClaseCmp A. */
  receiverVatIds?: readonly number[];
  /** Local ARCA presentation day (Argentina), yyyyMMdd. */
  presentationDate?: string;
  /** Applies to the main document linked to an FCE debit or credit note. */
  associatedFceRejected?: boolean;
}

export function validateVoucher(input: VoucherInput, issuerCuit: string, context: VoucherValidationContext = {}): void {
  const { CbteTipo: type, CbteFch: issueDate, FchVtoPago: dueDate, Concepto: concept } = input;
  const note = type === 2 || type === 3 || type === 7 || type === 8 || type === 202 || type === 203;
  const fce = type >= 201;
  const fceNote = fce && note;
  validateSeries(input.PtoVta, type);
  validateInteger(input.CbteNro, 99999999, 'CbteNro');
  const classB = classBTypes.includes(type);
  validateReceiver(input, issuerCuit, classB);
  validateInteger(input.CondicionIVAReceptorId, 99, 'CondicionIVAReceptorId');
  assertValid((classB ? RECEIVER_VAT_BY_CLASS.B : RECEIVER_VAT_BY_CLASS.A).some((id) => id === input.CondicionIVAReceptorId),
    'CondicionIVAReceptorId', `la condición de IVA del receptor no corresponde a un comprobante clase ${classB ? 'B' : 'A'}`);
  if (context.receiverVatIds) {
    assertValid(context.receiverVatIds.includes(input.CondicionIVAReceptorId),
      'CondicionIVAReceptorId', `el código debe estar habilitado para clase ${classB ? 'B' : 'A'}`);
  }

  assertValid([1, 2, 3].includes(concept), 'Concepto', 'debe ser 1, 2 o 3');
  assertValid(isCalendarDate(issueDate, 'compact'), 'CbteFch', 'fecha inválida (yyyyMMdd)');
  const annulment = validateOptionals(input);
  validateDates(input, annulment, context.presentationDate);
  validateAmounts(input);

  assertValid(input.MonId === 'PES' || input.MonId === 'DOL', 'MonId', 'debe ser PES o DOL');
  if (input.MonId === 'PES') {
    assertValid(input.CanMisMonExt === undefined || input.CanMisMonExt === 'N', 'CanMisMonExt', 'para PES debe omitirse o ser N');
    assertValid(scaledDecimal(input.MonCotiz, 'MonCotiz', 4, 6) === 1_000_000n, 'MonCotiz', 'para PES debe ser 1');
  } else {
    assertValid(input.CanMisMonExt === 'S' || input.CanMisMonExt === 'N', 'CanMisMonExt', 'para DOL debe indicar S o N');
    assertValid(input.MonCotiz !== undefined && scaledDecimal(input.MonCotiz, 'MonCotiz', 4, 6) > 0n,
      'MonCotiz', 'debe indicar una cotización positiva para DOL');
  }
  if (input.DocTipo === 99) {
    const cents = scaledDecimal(input.ImpTotal, 'ImpTotal') * scaledDecimal(input.MonCotiz, 'MonCotiz', 4, 6) / 1_000_000n;
    assertValid(cents < BigInt(CONSUMER_ID_THRESHOLD) * 100n, 'DocTipo',
      `desde $ ${CONSUMER_ID_THRESHOLD.toLocaleString('es-AR')} hay que identificar al consumidor final`);
  }

  const associated = input.CbtesAsoc ?? [];
  assertValid(!note || associated.length > 0, 'CbtesAsoc', 'las notas requieren un comprobante asociado');
  const associatedTypes = fce ? fceInvoiceAssociatedTypes : note ? (classB ? classBNoteAssociatedTypes : ordinaryNoteAssociatedTypes) : [88, 991];
  const keys = new Set<string>();
  for (const item of associated) {
    validateInteger(item.Tipo, 999, 'CbtesAsoc.Tipo');
    assertValid(fceNote || associatedTypes.includes(item.Tipo), 'CbtesAsoc.Tipo', 'tipo de comprobante asociado incompatible');
    validateInteger(item.PtoVta, 99998, 'CbtesAsoc.PtoVta');
    validateInteger(item.Nro, 99999998, 'CbtesAsoc.Nro');
    if (item.Cuit !== undefined) validateCuit(item.Cuit, 'CbtesAsoc.Cuit');
    if (item.CbteFch !== undefined) {
      // 10210: fuera de FCE, el asociado puede ser posterior si es del mismo mes.
      assertValid(isCalendarDate(item.CbteFch, 'compact') &&
        (item.CbteFch <= issueDate || (!fce && item.CbteFch.slice(0, 6) === issueDate.slice(0, 6))),
      'CbtesAsoc.CbteFch', 'debe ser una fecha válida, igual o anterior al comprobante o del mismo mes');
    }
    assertValid(!(item.Tipo === type && item.PtoVta === input.PtoVta && item.Nro === input.CbteNro &&
      (item.Cuit === undefined || item.Cuit === issuerCuit)), 'CbtesAsoc', 'un comprobante no puede asociarse a sí mismo');
    if (fceNote) {
      assertValid(item.Cuit === issuerCuit, 'CbtesAsoc.Cuit', 'debe coincidir con el emisor de la FCE');
      assertValid(item.CbteFch, 'CbtesAsoc.CbteFch', 'es obligatoria para notas FCE');
    }
    const key = `${item.Tipo}:${item.PtoVta}:${item.Nro}`;
    assertValid(!keys.has(key), 'CbtesAsoc', 'hay un comprobante asociado duplicado');
    keys.add(key);
  }

  if (fceNote) {
    const mainTypes = annulment ? (type === 202 ? [203] : [201, 202]) : [201];
    assertValid(
      associated.filter((item) => mainTypes.includes(item.Tipo)).length === 1 &&
        associated.every((item) => mainTypes.includes(item.Tipo) || (!annulment && fceSupportingTypes.includes(item.Tipo))),
      'CbtesAsoc', 'el tipo de comprobante asociado debe corresponder a la nota FCE y su opción de anulación',
    );
    if (context.associatedFceRejected !== undefined) {
      assertValid(annulment === context.associatedFceRejected, 'Opcionales.22',
        'la marca de anulación debe coincidir con el rechazo de la FCE asociada');
    }
  }

  if (fceNote && dueDate !== undefined) {
    assertValid(annulment, 'FchVtoPago', 'sólo se admite en notas FCE de anulación');
  }
}

function isOrdinaryNote(type: ArcaVoucherType): boolean {
  return type === 2 || type === 3 || type === 7 || type === 8;
}

function validateReceiver(input: VoucherInput, issuerCuit: string, classB: boolean): void {
  if (!classB) {
    assertValid(input.DocTipo === 80, 'DocTipo', 'el receptor de comprobantes A requiere CUIT');
  } else {
    assertValid([80, 86, 87, 91, 94, 96, 99].includes(input.DocTipo), 'DocTipo', 'tipo de documento del receptor inválido');
  }
  if (input.DocTipo === 80 || input.DocTipo === 86 || input.DocTipo === 87) {
    validateCuit(input.DocNro, 'DocNro');
    assertValid(input.DocNro !== issuerCuit, 'DocNro', 'el receptor debe ser distinto del emisor');
  } else if (input.DocTipo === 96) {
    assertValid(/^\d{7,8}$/.test(input.DocNro), 'DocNro', 'el DNI debe tener 7 u 8 dígitos');
  } else if (input.DocTipo === 91 || input.DocTipo === 94) {
    // WSFE define DocNro como número: un pasaporte con letras se consulta con ARCA o el contador.
    assertValid(/^[1-9]\d{0,10}$/.test(input.DocNro), 'DocNro', 'debe ser numérico, de hasta 11 dígitos');
  } else {
    assertValid(input.DocNro === '0', 'DocNro', 'consumidor final sin identificar se informa con documento 0');
  }
}

function validateDates(input: VoucherInput, annulment: boolean, presentationDate?: string): void {
  const { CbteTipo: type, CbteFch: issue, Concepto: concept, FchServDesde: from, FchServHasta: to, FchVtoPago: due } = input;
  const nonAnnulmentFceNote = (type === 202 || type === 203) && !annulment;
  const hasServicePeriod = concept !== 1 || from !== undefined || to !== undefined;
  if (hasServicePeriod || (due !== undefined && type < 201)) {
    assertValid(from !== undefined && isCalendarDate(from, 'compact'), 'FchServDesde', 'indique una fecha válida (yyyyMMdd)');
    assertValid(to !== undefined && isCalendarDate(to, 'compact') && to >= from,
      'FchServHasta', 'debe ser una fecha válida igual o posterior al inicio del servicio');
  }
  if (type === 201 || (hasServicePeriod && !nonAnnulmentFceNote)) {
    assertValid(due !== undefined, 'FchVtoPago', 'el vencimiento es obligatorio');
  }
  if (presentationDate !== undefined) {
    assertValid(isCalendarDate(presentationDate, 'compact'), 'presentationDate', 'fecha inválida (yyyyMMdd)');
    const utcMillis = (date: string) => Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`);
    const days = (utcMillis(issue) - utcMillis(presentationDate)) / 86_400_000;
    const sameMonth = issue.slice(0, 6) === presentationDate.slice(0, 6);
    const fce = type >= 201;
    const lookback = fce || concept === 1 ? 5 : 10;
    const lookahead = type === 201 ? 1 : fce ? 0 : lookback;
    assertValid(days >= -lookback && days <= lookahead && (days <= 0 || (!fce && concept !== 1) || sameMonth),
      'CbteFch', 'fecha fuera del período de emisión permitido para la presentación');
  }
  if (due !== undefined) {
    assertValid(isCalendarDate(due, 'compact') && due >= issue, 'FchVtoPago', 'debe ser una fecha válida igual o posterior a la emisión');
    if (type >= 201 && presentationDate !== undefined) {
      assertValid(due >= presentationDate, 'FchVtoPago', 'debe ser igual o posterior a la presentación');
    }
  }
}

function validateOptionals(input: VoucherInput): boolean {
  const optionals = input.Opcionales ?? [];
  const values = new Map<string, string>();
  const references = new Set<string>();
  const type = input.CbteTipo;
  for (const { Id, Valor } of optionals) {
    assertValid(['23', '2101', '2102', '27', '22'].includes(Id), 'Opcionales.Id', 'código fuera del alcance');
    const field = `Opcionales.${Id}`;
    assertValid(typeof Valor === 'string', field, 'debe ser texto');
    if (Id === '23') {
      assertValid(Valor.trim() && Array.from(Valor).length <= 50, field, 'debe contener entre 1 y 50 caracteres');
      assertValid(!references.has(Valor.trim()), field, 'la referencia comercial está repetida');
      references.add(Valor.trim());
    } else {
      assertValid(!values.has(Id), field, 'el opcional está repetido o es contradictorio');
      if (Id === '2101') {
        assertValid(type === 201 && /^\d{22}$/.test(Valor), field, 'la FCE 201 requiere un CBU de 22 dígitos');
      } else if (Id === '2102') {
        // Alias CBU (BCRA): 6 a 20 caracteres, letras, números, punto y guion (ej. EMPRESA.VENTAS).
        assertValid(type === 201 && /^[A-Za-z0-9.-]{6,20}$/.test(Valor), field, 'la FCE 201 admite un alias de 6 a 20 caracteres (letras, números, punto y guion)');
      } else if (Id === '27') {
        assertValid(type === 201 && (Valor === 'SCA' || Valor === 'ADC'), field, 'la FCE 201 requiere SCA o ADC');
      } else {
        assertValid(Id === '22' && (type === 202 || type === 203) && (Valor === 'S' || Valor === 'N'),
          field, 'las notas FCE requieren S o N para anulación');
      }
      values.set(Id, Valor);
    }
  }

  if (type === 201) {
    assertValid(values.has('2101'), 'Opcionales.2101', 'la FCE 201 requiere CBU');
    assertValid(values.has('27'), 'Opcionales.27', 'la FCE 201 requiere la opción de transferencia');
  }
  if (type === 202 || type === 203) {
    assertValid(values.has('22'), 'Opcionales.22', 'las notas FCE requieren la marca de anulación');
  }
  return values.get('22') === 'S';
}

function validateAmounts(input: VoucherInput): void {
  const { ImpNeto, ImpIVA, ImpTrib, ImpTotal, ImpTotConc, ImpOpEx } = input;
  const net = scaledDecimal(ImpNeto, 'ImpNeto');
  const vat = scaledDecimal(ImpIVA, 'ImpIVA');
  const taxes = scaledDecimal(ImpTrib, 'ImpTrib');
  const total = scaledDecimal(ImpTotal, 'ImpTotal');
  assertValid(total === net + vat + taxes + scaledDecimal(ImpTotConc, 'ImpTotConc') + scaledDecimal(ImpOpEx, 'ImpOpEx'),
    'ImpTotal', 'debe coincidir con la suma de los importes del comprobante');

  const vatLines = input.Iva ?? [];
  const taxLines = input.Tributos ?? [];
  assertValid(taxes > 0n || taxLines.length === 0, 'Tributos', 'omita el detalle cuando ImpTrib sea cero');
  assertValid(net === 0n || vatLines.length > 0, 'Iva', 'el neto gravado requiere detalle de IVA');
  let vatSum = 0n;
  let vatBaseSum = 0n;
  const vatIds = new Set<number>();
  for (const item of vatLines) {
    const rate = VAT_RATES[item.Id];
    assertValid(rate !== undefined, 'Iva.Id', 'código de alícuota desconocido');
    assertValid(!vatIds.has(item.Id), 'Iva.Id', 'el detalle debe totalizarse por alícuota');
    vatIds.add(item.Id);
    assertValid(vat > 0n || item.Id === 3, 'Iva.Id', 'con ImpIVA cero sólo se admite la alícuota IVA 0%');
    const base = scaledDecimal(item.BaseImp, 'Iva.BaseImp');
    assertValid(base > 0n || isOrdinaryNote(input.CbteTipo),
      'Iva.BaseImp', 'la base debe ser mayor a cero');
    vatBaseSum += base;
    const amount = scaledDecimal(item.Importe, 'Iva.Importe');
    vatSum += amount;
  }
  let taxSum = 0n;
  for (const item of taxLines) {
    validateInteger(item.Id, 32767, 'Tributos.Id');
    assertValid(item.Desc === undefined || typeof item.Desc === 'string', 'Tributos.Desc', 'debe ser texto');
    if (item.Id === 99 || input.CbteTipo >= 201) {
      assertValid(item.Desc?.trim(), 'Tributos.Desc', 'la descripción del tributo es obligatoria');
    }
    scaledDecimal(item.BaseImp, 'Tributos.BaseImp');
    scaledDecimal(item.Alic, 'Tributos.Alic', 3, 2);
    taxSum += scaledDecimal(item.Importe, 'Tributos.Importe');
  }
  if (!isOrdinaryNote(input.CbteTipo)) {
    const difference = vatBaseSum > net ? vatBaseSum - net : net - vatBaseSum;
    assertValid(difference <= BigInt(vatLines.length) || difference * 10_000n <= net,
      'Iva.BaseImp', 'la suma de las bases de IVA debe coincidir con el neto gravado');
  }
  assertValid(vatSum === vat, 'ImpIVA', 'debe coincidir con el detalle de IVA');
  for (const item of isOrdinaryNote(input.CbteTipo) ? [] : vatLines) {
    // 10051: hasta un centavo o 0,01 % de diferencia con la alícuota.
    const expected = scaledDecimal(item.BaseImp, 'Iva.BaseImp') * VAT_RATES[item.Id];
    const amount = scaledDecimal(item.Importe, 'Iva.Importe') * 1000n;
    const difference = expected > amount ? expected - amount : amount - expected;
    assertValid(difference <= 1000n || difference * 10_000n <= expected, 'Iva.Importe', 'no corresponde a la alícuota informada');
  }
  assertValid(taxSum === taxes, 'ImpTrib', 'debe coincidir con el detalle de tributos');
}
