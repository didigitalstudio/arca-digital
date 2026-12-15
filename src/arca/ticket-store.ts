import { randomUUID } from 'node:crypto';
import type { AccessTicket, TicketStore } from './wsaa';

/**
 * Ejecuta UNA sentencia parametrizada ($1, $2…) y devuelve las filas.
 * Con `pg`: (text, params) => pool.query(text, params).then((r) => r.rows)
 */
export type Query = (text: string, params: unknown[]) => Promise<Record<string, unknown>[]>;

export function ticketCipher(secret: string) {
  const raw = Buffer.from(secret, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== secret) {
    throw new Error('ARCA_TICKET_KEY debe contener 32 bytes en Base64.');
  }
  const key = crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const parameters = (cacheKey: string, iv: Uint8Array<ArrayBuffer>) => ({
    name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(cacheKey),
  });
  return {
    async encrypt(cacheKey: string, ticket: AccessTicket) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = new TextEncoder().encode(JSON.stringify(ticket));
      const encrypted = await crypto.subtle.encrypt(parameters(cacheKey, iv), await key, data);
      return { nonce: Buffer.from(iv).toString('base64'), ciphertext: Buffer.from(encrypted).toString('base64') };
    },
    async decrypt(cacheKey: string, nonce: string, ciphertext: string): Promise<AccessTicket> {
      const iv = Uint8Array.from(Buffer.from(nonce, 'base64'));
      const data = await crypto.subtle.decrypt(parameters(cacheKey, iv), await key, Uint8Array.from(Buffer.from(ciphertext, 'base64')));
      return JSON.parse(new TextDecoder().decode(data));
    },
  };
}

/**
 * Guarda el ticket cifrado en PostgreSQL y evita que dos procesos lo renueven a la vez.
 * Para cambiar la clave sin perder el ticket vigente, pasá la anterior en `previousSecret`
 * y quitala al día siguiente.
 */
export function createPostgresTicketStore(query: Query, secret: string, previousSecret?: string): TicketStore {
  const cipher = ticketCipher(secret);
  const previous = previousSecret ? ticketCipher(previousSecret) : undefined;
  return {
    async get(cacheKey) {
      const [row] = await query(
        'SELECT nonce, ciphertext FROM arca_tickets WHERE cache_key = $1 AND expires_at > now()', [cacheKey]);
      if (!row?.nonce || !row.ciphertext) return undefined;
      const { nonce, ciphertext } = { nonce: String(row.nonce), ciphertext: String(row.ciphertext) };
      try {
        return await cipher.decrypt(cacheKey, nonce, ciphertext);
      } catch (error) {
        if (previous) return previous.decrypt(cacheKey, nonce, ciphertext);
        throw new Error('No se pudo descifrar el ticket guardado. ¿Cambió ARCA_TICKET_KEY?', { cause: error });
      }
    },
    async put(cacheKey, ticket) {
      const { nonce, ciphertext } = await cipher.encrypt(cacheKey, ticket);
      // Un proceso demorado no pisa un ticket más nuevo. Se reintenta porque, si este ticket
      // se pierde, WSAA no entrega otro hasta que venza.
      for (let attempt = 1; ; attempt++) {
        try {
          await query(
            `INSERT INTO arca_tickets (cache_key, nonce, ciphertext, expires_at) VALUES ($1, $2, $3, $4)
             ON CONFLICT (cache_key) DO UPDATE SET nonce = EXCLUDED.nonce, ciphertext = EXCLUDED.ciphertext,
               expires_at = EXCLUDED.expires_at, updated_at = now()
             WHERE arca_tickets.expires_at IS NULL OR arca_tickets.expires_at <= EXCLUDED.expires_at`,
            [cacheKey, nonce, ciphertext, new Date(ticket.expirationTime).toISOString()]);
          return;
        } catch (error) {
          if (attempt === 3) throw error;
          await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
        }
      }
    },
    async withRenewalLock(cacheKey, renew) {
      const owner = randomUUID();
      const until = Date.now() + 20_000;
      do {
        const [row] = await query(
          `INSERT INTO arca_tickets (cache_key, renewal_owner, renewal_until) VALUES ($1, $2, now() + interval '90 seconds')
           ON CONFLICT (cache_key) DO UPDATE SET renewal_owner = EXCLUDED.renewal_owner, renewal_until = EXCLUDED.renewal_until
           WHERE arca_tickets.renewal_until IS NULL OR arca_tickets.renewal_until <= now()
           RETURNING renewal_owner`,
          [cacheKey, owner]);
        if (row) {
          try {
            return await renew();
          } finally {
            await query(
              'UPDATE arca_tickets SET renewal_owner = NULL, renewal_until = NULL WHERE cache_key = $1 AND renewal_owner = $2',
              [cacheKey, owner]).catch(() => {}); // si falla, el bloqueo vence solo
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      } while (Date.now() < until);
      throw new Error('Otro proceso está renovando el acceso a ARCA. Volvé a intentar.');
    },
  };
}
