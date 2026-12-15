import { expect, it } from "vitest";
import { ticketCipher } from "./ticket-store";

it("cifra el TA con nonce aleatorio y autentica la clave de caché", async () => {
  const secret = Buffer.alloc(32, 7).toString("base64");
  const cipher = ticketCipher(secret);
  const ticket = {
    token: "token-sintetico", sign: "firma-sintetica",
    generationTime: "2026-12-02T00:00:00Z", expirationTime: "2026-12-02T12:00:00Z",
  };
  const key = "arca:homologacion:cuit:wsfe:fingerprint";
  const { nonce, ciphertext } = await cipher.encrypt(key, ticket);
  expect((await cipher.encrypt(key, ticket)).nonce).not.toBe(nonce);
  expect(ciphertext).not.toContain(ticket.token);
  await expect(cipher.decrypt(key, nonce, ciphertext)).resolves.toEqual(ticket);
  await expect(cipher.decrypt(key + ":otro", nonce, ciphertext)).rejects.toThrow();
  await expect(ticketCipher(Buffer.alloc(32, 8).toString("base64")).decrypt(key, nonce, ciphertext)).rejects.toThrow();
  expect(() => ticketCipher("corta")).toThrow("32 bytes");
});
