// Importe en letras. La FCE lo exige en números y letras (Ley 27.440, art. 5).

const UNITS = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce',
  'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro',
  'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const HUNDREDS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

function below1000(value: number): string {
  if (value === 100) return 'cien';
  const rest = value % 100;
  const tens = rest < 30 ? UNITS[rest] : [TENS[Math.floor(rest / 10)], UNITS[rest % 10]].filter(Boolean).join(' y ');
  return [HUNDREDS[Math.floor(value / 100)], tens].filter(Boolean).join(' ');
}
/** «veintiuno mil» → «veintiún mil»; «uno millones» → «un millón». */
const short = (text: string) => text.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');

function below1000000(value: number): string {
  const thousands = Math.floor(value / 1000);
  const head = thousands === 0 ? '' : thousands === 1 ? 'mil' : `${short(below1000(thousands))} mil`;
  return [head, below1000(value % 1000)].filter(Boolean).join(' ');
}

function integer(value: bigint): string {
  if (value === 0n) return 'cero';
  const scales: [bigint, string, string][] = [[1_000_000_000_000n, 'billón', 'billones'], [1_000_000n, 'millón', 'millones']];
  const parts: string[] = [];
  let rest = value;
  for (const [size, one, many] of scales) {
    const count = Number(rest / size);
    if (count) parts.push(`${short(below1000000(count))} ${count === 1 ? one : many}`);
    rest %= size;
  }
  // «un millón de pesos» no hace falta: la moneda va adelante.
  if (rest) parts.push(below1000000(Number(rest)));
  return parts.join(' ');
}

/** 133100n, 'PES' → «PESOS MIL TRESCIENTOS TREINTA Y UNO CON 00/100». */
export function amountInWords(cents: bigint, currency: 'PES' | 'DOL'): string {
  const name = currency === 'DOL' ? 'dólares estadounidenses' : 'pesos';
  return `${name} ${integer(cents / 100n)} con ${String(cents % 100n).padStart(2, '0')}/100`.toUpperCase();
}
