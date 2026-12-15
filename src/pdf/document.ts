// Lo que va en el comprobante y ARCA no recibe, y su control previo.
// Se valida ANTES de pedir el CAE: después ya no se puede corregir.

import type { VoucherDraft } from '../arca/emission';
import type { Decimal, VoucherInput } from '../arca/types';
import { isCalendarDate, scaledDecimal } from '../arca/validation';
import { isClassB } from './legends';

/** Código de alícuota de WSFE (5 = 21 %) o el tratamiento del renglón. */
export type LineVat = 3 | 4 | 5 | 6 | 8 | 9 | 'exento' | 'no gravado';

/** Guardalo en `document` al emitir: el PDF sale siempre de esa copia, no de la ficha actual. */
export interface VoucherDocument {
  issuer: {
    legalName: string;
    tradeName?: string;
    /** Domicilio comercial. */
    address: string;
    /** Lugar de emisión, por ejemplo «Rosario, Santa Fe». Obligatorio en FCE. */
    issuePlace?: string;
    /** Por ejemplo, «IVA RESPONSABLE INSCRIPTO». */
    vatCondition: string;
    /** Número de Ingresos Brutos, o «No contribuyente». */
    grossIncome: string;
    /** yyyy-MM-dd */
    activityStart: string;
    contact?: string;
  };
  /**
   * Leyenda junto a la letra, si ARCA habilitó al emisor con una variante de la clase A, por
   * ejemplo «PAGO EN CBU INFORMADA». No se deduce del tipo de comprobante: la confirma el contador.
   */
  headerLegend?: string;
  receiver: { name?: string; address?: string };
  /** En clase A, precios sin IVA. En clase B, precios finales con IVA incluido. */
  lines: {
    description: string;
    quantity: string;
    unit?: string;
    unitPrice: string;
    /** Bonificación del renglón, en importe. */
    discount?: string;
    /** Obligatorio en clase A. */
    vat?: LineVat;
    /** Cantidad × precio − bonificación. */
    amount: string;
  }[];
  /** Contado, cuenta corriente, etc. */
  saleCondition: string;
  /** Números de los remitos que se facturan. */
  remitos?: string[];
  /** Orden de compra y otras referencias. */
  references?: string[];
  /** Norma de cada percepción, en el mismo orden que `Tributos`. Obligatoria en FCE (RG 4367, art. 17). */
  tributeNorms?: (string | undefined)[];
  notes?: string;
  /** Banco, CBU, alias. En FCE, el CBU y la modalidad se imprimen solos. */
  paymentDetails?: string[];
  /** Leyendas adicionales, por ejemplo las provinciales. */
  legends?: string[];
  /**
   * «Otros Impuestos Nacionales Indirectos» incluidos en el precio. Obligatorio en clase B a
   * consumidor final, aunque sea «0»: el cero lo confirmás vos.
   */
  otherNationalTaxes?: string;
}

/** Alícuotas de percepción en FEParamGetTiposTributos: IVA, Ingresos Brutos, municipales, otras e IVA no categorizado. */
const PERCEPTIONS = [6, 7, 8, 9, 13];
/** Las fuentes estándar de PDF no tienen emojis, símbolos como Ω ni otros alfabetos. */
export const WINANSI = /[\x20-\x7E\xA0-\xFF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/;

const cents = (value: Decimal, field: string) => scaledDecimal(value, field);
const text = (value: bigint) => `${value / 100n},${String(value % 100n).padStart(2, '0')}`;
const distance = (a: bigint, b: bigint) => (a > b ? a - b : b - a);

/**
 * Tira un error con todo lo que falta para poder imprimir el comprobante. Con `printable` en
 * false tolera caracteres que la fuente no tiene: el PDF los reemplaza por «?».
 */
export function assertVoucherDocument(voucher: VoucherDraft | VoucherInput, value: unknown, printable = true): asserts value is VoucherDocument {
  const document = (value ?? {}) as Partial<VoucherDocument>;
  const issuer = (document.issuer ?? {}) as Partial<VoucherDocument['issuer']>;
  const receiver = document.receiver ?? {};
  const lines = Array.isArray(document.lines) ? document.lines : [];
  const type = voucher.CbteTipo;
  const classB = isClassB(type);
  const condition = voucher.CondicionIVAReceptorId;
  const option = (id: string) => voucher.Opcionales?.find((item) => item.Id === id)?.Valor;

  // [nombre, valor, largo máximo]: el límite deja lugar para el resto de la hoja.
  const required: [string, string | undefined, number?][] = [
    ['razón social', issuer.legalName, 150], ['domicilio del emisor', issuer.address, 200], ['condición de IVA del emisor', issuer.vatCondition, 80],
    ['Ingresos Brutos', issuer.grossIncome, 60], ['inicio de actividades', issuer.activityStart], ['condición de venta', document.saleCondition, 200],
  ];
  // RG 1415, Anexo II, A.II: el consumidor final puede ir sin nombre ni domicilio.
  if (condition !== 5) required.push(['nombre del receptor', receiver.name, 200]);
  if (!classB || condition === 4 || condition === 7 || condition === 15) required.push(['domicilio del receptor', receiver.address, 300]);
  if (classB && condition === 5) required.push(['otros impuestos nacionales indirectos (puede ser 0)', document.otherNationalTaxes]);
  if (type === 201) {
    required.push(['lugar de emisión', issuer.issuePlace, 80], ['CBU', option('2101')], ['modalidad SCA o ADC', option('27')]);
    (voucher.Tributos ?? []).forEach((item, index) => PERCEPTIONS.includes(item.Id) && required.push([`norma de «${item.Desc ?? item.Id}»`, document.tributeNorms?.[index], 120]));
  }
  if (type >= 202) required.push(['marca de anulación', option('22')]);
  if (!classB) lines.forEach((line, index) => required.push([`IVA del renglón ${index + 1}`, line.vat === undefined ? undefined : String(line.vat)]));
  lines.forEach((line, index) => required.push([`detalle del renglón ${index + 1}`, line.description]));

  const missing = required.filter(([, item]) => typeof item !== 'string' || !item.trim()).map(([label]) => label);
  if (!lines.length) missing.push('renglones');
  if (missing.length) throw new Error(`Faltan datos para el comprobante: ${missing.join(', ')}.`);
  const optional: typeof required = [['nombre de fantasía', issuer.tradeName, 80], ['contacto', issuer.contact, 150], ['leyenda de cabecera', document.headerLegend, 120]];
  for (const [label, item, max] of [...required, ...optional]) {
    if (max && item && item.length > max) throw new Error(`El dato «${label}» supera los ${max} caracteres.`);
  }
  if (condition === 7 && voucher.DocTipo !== 80) throw new Error('Un sujeto no categorizado se identifica con CUIT (RG 1415, Anexo II).');
  if (printable) {
    const odd = new Set(Array.from(JSON.stringify(document).normalize('NFC')).filter((char) => !WINANSI.test(char)));
    if (odd.size) throw new Error(`El PDF no puede mostrar estos caracteres: ${[...odd].join(' ')}. Reemplazalos.`);
  }
  if (!isCalendarDate(issuer.activityStart!, 'iso')) throw new Error('La fecha de inicio de actividades no es válida (yyyy-MM-dd).');
  if (document.otherNationalTaxes !== undefined) cents(document.otherNationalTaxes, 'otherNationalTaxes');

  // Cada renglón cierra, con un centavo de tolerancia por redondeo.
  const bases = new Map<LineVat | undefined, bigint>();
  let sum = 0n;
  lines.forEach((line, index) => {
    const amount = cents(line.amount, 'lines.amount');
    const gross = scaledDecimal(line.quantity, 'lines.quantity', 10, 6) * scaledDecimal(line.unitPrice, 'lines.unitPrice', 13, 6);
    const expected = (gross + 5_000_000_000n) / 10_000_000_000n - cents(line.discount ?? 0, 'lines.discount');
    if (distance(amount, expected) > 1n) {
      throw new Error(`El renglón ${index + 1} dice ${text(amount)} y cantidad por precio, menos la bonificación, no da ese importe.`);
    }
    sum += amount;
    bases.set(line.vat, (bases.get(line.vat) ?? 0n) + amount);
  });
  // Y todos juntos dan lo que se informa a ARCA.
  const total = classB
    ? cents(voucher.ImpTotal, 'ImpTotal') - cents(voucher.ImpTrib, 'ImpTrib')
    : cents(voucher.ImpNeto, 'ImpNeto') + cents(voucher.ImpOpEx, 'ImpOpEx') + cents(voucher.ImpTotConc, 'ImpTotConc');
  if (sum !== total) throw new Error(`Los renglones suman ${text(sum)} y el comprobante informa ${text(total)}.`);
  if (classB) return;
  const informed = new Map<LineVat | undefined, bigint>([
    ['exento', cents(voucher.ImpOpEx, 'ImpOpEx')], ['no gravado', cents(voucher.ImpTotConc, 'ImpTotConc')],
    ...(voucher.Iva ?? []).map((item): [LineVat, bigint] => [item.Id as LineVat, cents(item.BaseImp, 'Iva.BaseImp')]),
  ]);
  for (const vat of new Set([...bases.keys(), ...informed.keys()])) {
    // WSFE admite un centavo de diferencia entre la base y el neto (10061).
    if (distance(bases.get(vat) ?? 0n, informed.get(vat) ?? 0n) > (typeof vat === 'number' ? 1n : 0n)) {
      throw new Error(`El IVA de los renglones no coincide con el comprobante (${typeof vat === 'number' ? `alícuota ${vat}` : vat}).`);
    }
  }
}
