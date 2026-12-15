// Conexión compartida por los ejemplos. Solo homologación.
import { mkdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createEmitter } from '../src/arca/emission';
import { arcaFetch } from '../src/arca/fetch';
import { createArcaClient } from '../src/arca/index';
import { createPostgresTicketStore, type Query } from '../src/arca/ticket-store';
import { assertVoucherDocument } from '../src/pdf/document';

export const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Falta ${name} en .env`);
  return value;
};

/** PGlite es PostgreSQL embebido: guarda en .db/ para conservar el ticket entre corridas. */
export async function openDatabase() {
  await mkdir('.db', { recursive: true });
  const db = new PGlite('.db/homologacion');
  await db.exec(await readFile(new URL('../sql/001_arca.sql', import.meta.url), 'utf8'));
  // En tu sistema: const query: Query = (text, params) => pool.query(text, params).then((r) => r.rows);
  const query: Query = async (text, params) => (await db.query<Record<string, unknown>>(text, params)).rows;
  return { db, query };
}

export async function connect(query: Query) {
  if (env('ARCA_ENV') !== 'homologacion') throw new Error('Los ejemplos solo corren en homologación.');
  const client = createArcaClient({
    environment: 'homologacion',
    cuit: env('ARCA_CUIT'),
    certificatePem: await readFile(env('ARCA_CERT_PATH'), 'utf8'),
    privateKeyPem: await readFile(env('ARCA_KEY_PATH'), 'utf8'),
  }, { ticketStore: createPostgresTicketStore(query, env('ARCA_TICKET_KEY')), fetch: arcaFetch });
  // `check` controla los datos del PDF antes de pedir el CAE.
  return { client, emitter: createEmitter({ client, query, check: assertVoucherDocument }) };
}
