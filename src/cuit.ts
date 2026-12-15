// Validación y normalización de CUIT/DNI (compartido cliente/servidor).

/** Deja solo dígitos: "20-12345678-6" → "20123456786". Vacío → "". */
export function normalizeTaxId(raw: string): string {
  return raw.replace(/\D/g, "");
}

/**
 * Valida un CUIT/CUIL por dígito verificador (módulo 11, pesos 5432765432).
 * Espera el valor ya normalizado (11 dígitos). Un resto que exige dígito 10
 * no corresponde a ningún CUIT real → inválido.
 */
// Prefijos de tipo válidos: 20/23/24/25/26/27 (personas físicas), 30/33/34
// (personas jurídicas). Descarta CUITs estructuralmente imposibles (ej. 00…,
// 99…) que igual pasarían la validación del dígito verificador.
const CUIT_PREFIXES = new Set(["20", "23", "24", "25", "26", "27", "30", "33", "34"]);

export function isValidCuit(taxId: string): boolean {
  if (!/^\d{11}$/.test(taxId)) return false;
  if (!CUIT_PREFIXES.has(taxId.slice(0, 2))) return false;
  return checkDigit(taxId.slice(0, 10)) === Number(taxId[10]);
}

/** Dígito verificador de los primeros 10 dígitos. 10 = combinación inexistente. */
function checkDigit(base: string): number {
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const mod = weights.reduce((acc, w, i) => acc + w * Number(base[i]), 0) % 11;
  return mod === 0 ? 0 : 11 - mod;
}

/**
 * CUIT/CUIL posibles para un DNI, del prefijo más común al menos común. El DNI
 * solo no alcanza para saber cuál es: hay que consultarlos en el padrón.
 */
export function cuitCandidates(dni: string): string[] {
  if (!isValidDni(dni)) return [];
  return ["20", "27", "23", "24"].flatMap((prefix) => {
    const base = prefix + dni.padStart(8, "0");
    const digit = checkDigit(base);
    return digit === 10 ? [] : [base + digit];
  });
}

/** DNI: 7 u 8 dígitos (ya normalizado). */
export function isValidDni(taxId: string): boolean {
  return /^\d{7,8}$/.test(taxId);
}

/**
 * Infiere el tipo por largo cuando no hay uno guardado explícitamente (ya
 * normalizado a solo dígitos): 11 dígitos = CUIT, el resto = DNI.
 */
export function inferTaxIdType(taxId: string | null): "cuit" | "dni" | null {
  if (!taxId) return null;
  return taxId.length === 11 ? "cuit" : "dni";
}

/** Formatea para mostrar: CUIT "20123456786" → "20-12345678-6"; DNI → "12.345.678". */
export function formatTaxId(taxId: string | null, type: string | null): string {
  if (!taxId) return "—";
  if (type === "cuit" && taxId.length === 11) {
    return `${taxId.slice(0, 2)}-${taxId.slice(2, 10)}-${taxId.slice(10)}`;
  }
  if (type === "dni") {
    return Number(taxId).toLocaleString("es-AR");
  }
  return taxId;
}
