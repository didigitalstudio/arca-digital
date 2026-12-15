import { describe, expect, it, vi } from "vitest";
import { cachedPadronCheck, type PadronCheck } from "./padron-cache";
import type { PadronPerson } from "./padron";

const person: PadronPerson = {
  cuit: "30999999995", personType: null, name: null, taxAddress: null, keyStatus: null, activeTaxes: [],
  proposedVatConditionId: null, errorConstancia: "ARCA no encontró el CUIT consultado.", isEstate: false,
};

function storage() {
  let checked: PadronCheck | null = null;
  let claimed = false;
  return {
    read: async (cutoff: Date) => checked && new Date(checked.consultedAt) > cutoff ? checked : null,
    claim: async () => {
      if (claimed) return false;
      claimed = true;
      return true;
    },
    save: async (result: PadronPerson, date: Date) => {
      checked = { person: result, consultedAt: date.toISOString() };
      claimed = false;
      return true;
    },
    release: async () => { claimed = false; },
  };
}

describe("caché del padrón", () => {
  it("conserva la respuesta negativa durante 24 horas y renueva al vencer", async () => {
    const store = storage();
    const fetchPerson = vi.fn(async () => person);
    let date = new Date("2026-12-08T15:00:00.000Z");
    const now = () => date;
    const initial = await cachedPadronCheck(store, fetchPerson, now);
    date = new Date("2026-12-09T14:59:59.999Z");
    expect(await cachedPadronCheck(store, fetchPerson, now)).toEqual(initial);
    expect(fetchPerson).toHaveBeenCalledOnce();
    date = new Date("2026-12-09T15:00:00.000Z");
    expect(await cachedPadronCheck(store, fetchPerson, now)).toMatchObject({ consultedAt: date.toISOString() });
    expect(fetchPerson).toHaveBeenCalledTimes(2);
  });

  it("comparte la reserva para no disparar dos consultas simultáneas", async () => {
    const store = storage();
    const { promise, resolve } = Promise.withResolvers<PadronPerson>();
    const fetchPerson = vi.fn(() => promise);
    const first = cachedPadronCheck(store, fetchPerson);
    await expect(cachedPadronCheck(store, fetchPerson)).rejects.toThrow(/en curso/);
    expect(fetchPerson).toHaveBeenCalledOnce();
    resolve(person);
    await expect(first).resolves.toMatchObject({ person });
  });

  it("permite reintentar un fallo de transporte", async () => {
    const store = storage();
    const fetchPerson = vi.fn().mockRejectedValueOnce(new Error("Sin conexión")).mockResolvedValueOnce(person);
    await expect(cachedPadronCheck(store, fetchPerson)).rejects.toThrow("Sin conexión");
    await expect(cachedPadronCheck(store, fetchPerson)).resolves.toMatchObject({ person });
  });
});
