import { describe, expect, it } from "vitest";
import { cuitCandidates, formatTaxId, inferTaxIdType, isValidCuit, isValidDni, normalizeTaxId } from "./cuit";

describe("normalizeTaxId", () => {
  it("quita guiones, puntos y espacios", () => {
    expect(normalizeTaxId("20-12345678-6")).toBe("20123456786");
    expect(normalizeTaxId("12.345.678")).toBe("12345678");
    expect(normalizeTaxId(" 20 12345678 6 ")).toBe("20123456786");
  });
});

describe("cuitCandidates", () => {
  it("arma CUIT/CUIL válidos a partir del DNI y completa los de 7 dígitos", () => {
    expect(cuitCandidates("12345678")[0]).toBe("20123456786");
    for (const dni of ["12345678", "1000000", "38018403"]) {
      const candidates = cuitCandidates(dni);
      expect(candidates.length).toBeGreaterThan(1);
      expect(candidates.every((cuit) => isValidCuit(cuit) && cuit.slice(2, 10) === dni.padStart(8, "0"))).toBe(true);
    }
  });

  it("omite prefijos sin dígito verificador posible y documentos inválidos", () => {
    expect(cuitCandidates("1000000").some((cuit) => cuit.startsWith("20"))).toBe(false);
    expect(cuitCandidates("123")).toEqual([]);
    expect(cuitCandidates("20123456786")).toEqual([]);
  });
});

describe("isValidCuit", () => {
  // Dígitos verificadores calculados a mano con pesos 5,4,3,2,7,6,5,4,3,2:
  // 20-12345678 → suma 148, resto 5, dv 6.
  it("acepta CUIT con dígito verificador correcto", () => {
    expect(isValidCuit("20123456786")).toBe(true);
    // 23-00000000 → suma 22, resto 0, dv 0.
    expect(isValidCuit("23000000000")).toBe(true);
    // 27-00000000 → suma 38, resto 5, dv 6.
    expect(isValidCuit("27000000006")).toBe(true);
  });

  it("rechaza dígito verificador incorrecto", () => {
    expect(isValidCuit("20123456785")).toBe(false);
    expect(isValidCuit("23000000001")).toBe(false);
  });

  it("rechaza cuando el resto exige dígito 10 (CUIT inexistente)", () => {
    // 20-01000000 → suma 12, resto 1, dv teórico 10 → inválido con cualquier dígito.
    for (let dv = 0; dv <= 9; dv++) {
      expect(isValidCuit(`2001000000${dv}`)).toBe(false);
    }
  });

  it("rechaza largo distinto de 11 o no numérico", () => {
    expect(isValidCuit("201234567")).toBe(false);
    expect(isValidCuit("20-12345678-6")).toBe(false);
    expect(isValidCuit("")).toBe(false);
  });
});

describe("isValidDni", () => {
  it("acepta 7 u 8 dígitos", () => {
    expect(isValidDni("1234567")).toBe(true);
    expect(isValidDni("12345678")).toBe(true);
  });
  it("rechaza otros largos", () => {
    expect(isValidDni("123456")).toBe(false);
    expect(isValidDni("123456789")).toBe(false);
    expect(isValidDni("12.345.678")).toBe(false);
  });
});

describe("formatTaxId", () => {
  it("formatea CUIT y DNI", () => {
    expect(formatTaxId("20123456786", "cuit")).toBe("20-12345678-6");
    expect(formatTaxId("12345678", "dni")).toBe("12.345.678");
    expect(formatTaxId(null, null)).toBe("—");
  });
});

// auditoría 29/07, #16: un recibo a texto libre con un CUIT de 11 dígitos se
// imprimía rotulado y formateado como DNI porque no había forma de guardar el
// tipo para esa vía. inferTaxIdType es el fallback (mismo criterio que el
// alta de proveedores: 11 dígitos → CUIT, el resto → DNI).
describe("inferTaxIdType", () => {
  it("infiere CUIT para 11 dígitos", () => {
    expect(inferTaxIdType("20123456786")).toBe("cuit");
  });
  it("infiere DNI para 7 u 8 dígitos", () => {
    expect(inferTaxIdType("12345678")).toBe("dni");
    expect(inferTaxIdType("1234567")).toBe("dni");
  });
  it("null cuando no hay documento", () => {
    expect(inferTaxIdType(null)).toBe(null);
  });
});
