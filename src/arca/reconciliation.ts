import type { AssociatedVoucher, ConsultedVoucher, TaxLine, VoucherInput } from './types';

const moneyFields = ['ImpTotal', 'ImpTotConc', 'ImpNeto', 'ImpOpEx', 'ImpTrib', 'ImpIVA'] as const;

/** JSON con las claves ordenadas, para comparar y calcular huellas. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item);
}

/** WSFE puede devolver decimales con exponente en FECompConsultar. */
function decimal(value: string | number | undefined, scale: number) {
  if (value === undefined) return null;
  const parts = /^\+?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(String(value));
  if (!parts || !(parts[1] || parts[2])) return undefined;
  const fraction = parts[2] ?? '';
  const shift = scale + Number(parts[3] ?? 0) - fraction.length;
  if (Math.abs(shift) > 40) return undefined;
  const digits = BigInt(parts[1] + fraction);
  if (shift >= 0) return (digits * 10n ** BigInt(shift)).toString();
  const divisor = 10n ** BigInt(-shift);
  return digits % divisor === 0n ? (digits / divisor).toString() : undefined;
}

/** DocNro viaja como número: ARCA puede devolver «1234567» para el DNI «01234567». */
export const sameDocument = (a: string, b: string) => a.replace(/^0+(?=\d)/, '') === b.replace(/^0+(?=\d)/, '');

/**
 * ¿El comprobante que informa ARCA con nuestro número es CLARAMENTE otra
 * operación? Solo en ese caso se libera la serie. Si coincide en lo esencial y
 * difiere en un dato secundario, lo tiene que mirar una persona.
 */
export function isClearlyAnotherVoucher(input: VoucherInput, remote: ConsultedVoucher): boolean {
  const total = decimal(remote.ImpTotal, 2);
  return !sameDocument(input.DocNro, remote.DocNro) || input.DocTipo !== remote.DocTipo || input.CbteFch !== remote.CbteFch
    || input.MonId !== remote.MonId || (total !== undefined && decimal(input.ImpTotal, 2) !== total);
}

/**
 * ¿El comprobante que informa ARCA es el que enviamos? El manual (v4.8) no incluye en la
 * respuesta CondicionIVAReceptorId, CanMisMonExt ni el CUIT y la fecha de los asociados:
 * se comparan solo si vienen.
 */
export function matchesAuthorizedVoucher(input: VoucherInput, remote: ConsultedVoucher): boolean {
  if (remote.Resultado !== 'A' || remote.EmisionTipo !== 'CAE') return false;
  if (input.CbteNro !== remote.CbteDesde || input.CbteNro !== remote.CbteHasta) return false;
  for (const field of ['PtoVta', 'CbteTipo', 'Concepto', 'DocTipo', 'CbteFch', 'MonId',
    'FchServDesde', 'FchServHasta', 'FchVtoPago'] as const) {
    if ((input[field] ?? null) !== (remote[field] ?? null)) return false;
  }
  if (!sameDocument(input.DocNro, remote.DocNro)) return false;
  if (!sameAssociated(input.CbtesAsoc ?? [], remote.CbtesAsoc ?? [])) return false;
  if (remote.CondicionIVAReceptorId !== undefined && input.CondicionIVAReceptorId !== remote.CondicionIVAReceptorId) return false;
  if (input.MonId === 'DOL' && remote.CanMisMonExt !== undefined && input.CanMisMonExt !== remote.CanMisMonExt) return false;
  // En dólares, una cotización ausente no confirma nada: lo mira una persona.
  if (decimal(input.MonCotiz, 6) !== decimal(remote.MonCotiz ?? (input.MonId === 'PES' ? '1' : undefined), 6)) return false;
  if (!moneyFields.every((field) => decimal(input[field], 2) === decimal(remote[field], 2))) return false;

  const details = (value: VoucherInput | ConsultedVoucher) => {
    const ordered = (items: readonly unknown[]) => items.map(stableStringify).sort();
    return stableStringify({
      vat: ordered((value.Iva ?? []).map((l) => [l.Id, decimal(l.BaseImp, 2), decimal(l.Importe, 2)])),
      tributes: ordered((value.Tributos ?? []).map((l) => [l.Id, l.Desc, decimal(l.Alic, 4), decimal(l.BaseImp, 2), decimal(l.Importe, 2)])),
      options: ordered(value.Opcionales ?? []),
    });
  };
  return details(input) === details(remote);
}

/** Compara código e importes. La descripción no cuenta, y un importe ilegible no prueba nada. */
function sameTributes(sent: readonly TaxLine[], remote: readonly TaxLine[]): boolean {
  const pending = [...sent];
  return sent.length === remote.length && remote.every((line) => {
    const agrees = (a: string | null | undefined, b: string | null | undefined) => b === undefined || b === null || a === b;
    const index = pending.findIndex((item) => item.Id === line.Id && agrees(decimal(item.Importe, 2), decimal(line.Importe, 2))
      && agrees(decimal(item.BaseImp, 2), decimal(line.BaseImp, 2)) && agrees(decimal(item.Alic, 4), decimal(line.Alic, 4)));
    if (index < 0) return false;
    pending.splice(index, 1);
    return true;
  });
}

function sameAssociated(sent: readonly AssociatedVoucher[], remote: readonly AssociatedVoucher[]): boolean {
  return sent.length === remote.length && sent.every((item) => remote.some((other) =>
    item.Tipo === other.Tipo && item.PtoVta === other.PtoVta && item.Nro === other.Nro
    && (!other.Cuit || !item.Cuit || item.Cuit === other.Cuit)
    && (!other.CbteFch || !item.CbteFch || item.CbteFch === other.CbteFch)));
}

/**
 * Ante una coincidencia parcial, ¿hay un dato fiscal legible que no es el enviado? Entonces
 * nadie puede confirmarlo como propio. Las referencias de texto y la cotización no cuentan:
 * ARCA puede devolverlas distintas y las mira una persona.
 */
export function contradictsVoucher(input: VoucherInput, remote: ConsultedVoucher): boolean {
  if (isClearlyAnotherVoucher(input, remote)) return true;
  const differs = (sent: unknown, returned: unknown) => returned !== undefined && returned !== null && sent !== undefined && sent !== returned;
  return (['Concepto', 'CondicionIVAReceptorId', 'CanMisMonExt', 'FchServDesde', 'FchServHasta', 'FchVtoPago'] as const)
    .some((field) => differs(input[field], remote[field]))
    || moneyFields.some((field) => differs(decimal(input[field], 2), decimal(remote[field], 2)))
    || (!!remote.Iva?.length && (remote.Iva.length !== (input.Iva ?? []).length || remote.Iva.some((line) => {
      const sent = input.Iva?.find(({ Id }) => Id === line.Id);
      return !sent || differs(decimal(sent.BaseImp, 2), decimal(line.BaseImp, 2)) || differs(decimal(sent.Importe, 2), decimal(line.Importe, 2));
    })))
    || (!!remote.Tributos?.length && !sameTributes(input.Tributos ?? [], remote.Tributos))
    || (!!remote.CbtesAsoc?.length && !sameAssociated(input.CbtesAsoc ?? [], remote.CbtesAsoc));
}

/**
 * WSFE no devuelve ninguna referencia propia del envío. Sin identificar al receptor, o en dólares
 * sin la moneda de cobro, dos ventas distintas pueden verse iguales: lo confirma una persona.
 */
export function isIndistinct(input: VoucherInput, remote: ConsultedVoucher): boolean {
  return input.DocTipo === 99 || (input.MonId === 'DOL' && remote.CanMisMonExt === undefined);
}
