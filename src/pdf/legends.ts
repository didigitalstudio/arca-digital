// Leyendas y textos que dependen del tipo de comprobante y del receptor.
// Fuentes y casos: docs/PDF.md. Validalas con el contador antes de emitir.

/** Monotributo, monotributo social y trabajador independiente promovido. */
const MONOTRIBUTO = [6, 13, 16];
/** Aviso de WSFE: el receptor de una A está activo en Monotributo. */
const MONOTRIBUTO_CODE = '10217';

/** RG 1415, art. 15, inciso a), según la RG 5003/2021. */
export const MONOTRIBUTO_LEGEND =
  'El crédito fiscal discriminado en el presente comprobante, sólo podrá ser computado a efectos del Régimen de Sostenimiento e Inclusión Fiscal para Pequeños Contribuyentes de la Ley Nº 27.618';

/** Aviso de WSFE: el receptor de una A no está activo en IVA ni en Monotributo. */
const NO_CREDIT_CODE = '10063';
/** El código tiene que figurar y el IVA no es computable (RG 4291, arts. 12 y 14, inciso c). */
export const NO_CREDIT_LEGEND =
  'Código 10063: el impuesto discriminado en este comprobante no puede computarse como crédito fiscal (RG 4291, art. 12).';

/**
 * Días corridos para aceptar o rechazar una FCE (Ley 27.440): 15, llevados a 21 desde el
 * 01/11/2025 (Res. 219/2025) hasta el 31/10/2027 (Res. 424/2026). Revisalo si sale una prórroga.
 */
export const fceAcceptanceDays = (issueDate: string) =>
  issueDate >= '20251101' && issueDate <= '20271031' ? { days: 21, words: 'veintiún' } : { days: 15, words: 'quince' };

/** Cláusulas obligatorias de la factura FCE (Ley 27.440, art. 5, inciso i). `issueDate` es yyyyMMdd. */
export function fceClauses(issueDate: string): string[] {
  const { days, words } = fceAcceptanceDays(issueDate);
  return [
    `Esta Factura de Crédito Electrónica MiPyMEs se considerará aceptada si, al vencimiento del plazo de ${words} (${days}) días corridos desde su recepción en el domicilio fiscal electrónico del comprador o locatario, no se hubiera registrado su rechazo total o su aceptación. Si al vencimiento del citado plazo no se hubiera registrado la cancelación, se considerará que constituye título ejecutivo, en los términos del artículo 523 del Código Procesal Civil y Comercial de la Nación y concordantes.`,
    'Su aceptación, expresa o tácita, implicará la plena conformidad para la transferencia de la información contenida en el documento desde el Registro de Facturas de Crédito Electrónicas MiPyMEs a terceros, en caso de que el vendedor o locador optase por su cesión, transmisión o negociación.',
  ];
}

/** Texto de la condición frente al IVA del receptor (CondicionIVAReceptorId). */
export const RECEIVER_VAT_LABELS: Record<number, string> = {
  1: 'IVA RESPONSABLE INSCRIPTO', 4: 'IVA EXENTO', 5: 'A CONSUMIDOR FINAL', 6: 'RESPONSABLE MONOTRIBUTO',
  7: 'SUJETO NO CATEGORIZADO', 8: 'PROVEEDOR DEL EXTERIOR', 9: 'CLIENTE DEL EXTERIOR',
  10: 'IVA LIBERADO - LEY 19.640', 13: 'MONOTRIBUTISTA SOCIAL', 15: 'IVA NO ALCANZADO',
  16: 'MONOTRIBUTO TRABAJADOR INDEPENDIENTE PROMOVIDO',
};

export const isClassB = (type: number) => type === 6 || type === 7 || type === 8;

export function voucherLegends(input: {
  voucherType: number;
  receiverVatId: number;
  /** Códigos de las observaciones de ARCA. Solo 10063 va impreso; el resto es interno. */
  arcaCodes?: readonly string[];
}): string[] {
  const { voucherType, receiverVatId, arcaCodes = [] } = input;
  const legends: string[] = [];
  if (!isClassB(voucherType) && arcaCodes.includes(NO_CREDIT_CODE)) legends.push(NO_CREDIT_LEGEND);
  else if (!isClassB(voucherType) && (MONOTRIBUTO.includes(receiverVatId) || arcaCodes.includes(MONOTRIBUTO_CODE))) {
    legends.push(MONOTRIBUTO_LEGEND);
  }
  return legends;
}
