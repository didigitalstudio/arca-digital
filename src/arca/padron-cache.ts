import type { PadronPerson } from "./padron";

const DAY_MS = 24 * 60 * 60 * 1000;
export type PadronCheck = { person: PadronPerson; consultedAt: string };

export function padronCutoff(now: Date): Date {
  return new Date(now.getTime() - DAY_MS);
}

type Storage = {
  read(cutoff: Date): Promise<PadronCheck | null>;
  claim(cutoff: Date): Promise<boolean>;
  save(person: PadronPerson, consultedAt: Date): Promise<boolean>;
  release(): Promise<void>;
};

export async function cachedPadronCheck(storage: Storage, fetchPerson: () => Promise<PadronPerson>, now = () => new Date()): Promise<PadronCheck> {
  const cutoff = padronCutoff(now());
  const cached = await storage.read(cutoff);
  if (cached) return cached;
  if (!await storage.claim(cutoff)) {
    const concurrent = await storage.read(cutoff);
    if (concurrent) return concurrent;
    throw new Error("Ya hay una consulta al padrón en curso para este CUIT.");
  }
  try {
    const person = await fetchPerson();
    const consultedAt = now();
    if (!await storage.save(person, consultedAt)) throw new Error("Venció la reserva de la consulta al padrón.");
    return { person, consultedAt: consultedAt.toISOString() };
  } catch (error) {
    await storage.release().catch(() => {});
    throw error;
  }
}
