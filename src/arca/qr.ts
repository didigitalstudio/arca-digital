import { base64 } from './base64';
import type { Decimal } from './types';
import { assertValid, isCalendarDate, scaledDecimal, validateCuit, validateInteger } from './validation';

export interface ArcaQrInput {
  fecha: string;
  cuit: string;
  ptoVta: number;
  tipoCmp: number;
  nroCmp: number;
  importe: Decimal;
  moneda: string;
  ctz: Decimal;
  tipoDocRec?: number;
  nroDocRec?: string;
  tipoCodAut: 'E' | 'A';
  codAut: string;
}

/** RG 4892, JSON v1. Returns the URL to encode in a QR symbol. */
export function buildArcaQrUrl(input: ArcaQrInput): string {
  const { fecha, cuit, ptoVta, tipoCmp, nroCmp, importe, moneda, ctz, tipoDocRec, nroDocRec, tipoCodAut, codAut } = input;
  assertValid(isCalendarDate(fecha, 'iso'), 'fecha', 'fecha inválida (yyyy-MM-dd)');
  validateCuit(cuit, 'cuit');
  validateInteger(ptoVta, 99999, 'ptoVta');
  validateInteger(tipoCmp, 999, 'tipoCmp');
  validateInteger(nroCmp, 99999999, 'nroCmp');
  scaledDecimal(importe, 'importe');
  const rate = scaledDecimal(ctz, 'ctz', 13, 6);
  assertValid(typeof moneda === 'string' && /^[A-Z0-9]{3}$/.test(moneda), 'moneda', 'código de moneda inválido');
  assertValid(rate > 0n && (moneda !== 'PES' || rate === 1_000_000n), 'ctz', 'cotización inválida');
  assertValid(tipoCodAut === 'A' || tipoCodAut === 'E', 'tipoCodAut', 'debe ser A o E');
  assertValid(typeof codAut === 'string' && /^[1-9]\d{13}$/.test(codAut), 'codAut', 'debe tener 14 dígitos');

  let receiverJson = '';
  if (tipoDocRec !== undefined || nroDocRec !== undefined) {
    assertValid(tipoDocRec !== undefined, 'tipoDocRec', 'es obligatorio si se informa nroDocRec');
    validateInteger(tipoDocRec, 99, 'tipoDocRec');
    assertValid(typeof nroDocRec === 'string' && /^\d{1,20}$/.test(nroDocRec), 'nroDocRec', 'debe tener hasta 20 dígitos');
    receiverJson = `,"tipoDocRec":${tipoDocRec},"nroDocRec":${BigInt(nroDocRec)}`;
  }

  // Keep fiscal numbers as JSON numeric literals without IEEE-754 rounding.
  const amounts = `"importe":${canonicalDecimal(importe)},"moneda":${JSON.stringify(moneda)},"ctz":${canonicalDecimal(ctz)}`;
  const header = JSON.stringify({ ver: 1, fecha, cuit: Number(cuit), ptoVta, tipoCmp, nroCmp });
  const json = `${header.slice(0, -1)},${amounts}${receiverJson},"tipoCodAut":"${tipoCodAut}","codAut":${codAut}}`;
  return 'https://www.arca.gob.ar/fe/qr/?p=' + encodeURIComponent(base64(new TextEncoder().encode(json)));
}

function canonicalDecimal(value: Decimal): string {
  return String(value).replace(/^0+(?=\d)/, '');
}
