import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmitter, EmissionNotSentError, SeriesBusyError, type VoucherDraft } from './emission';
import { ArcaEmissionUncertainError, ArcaSeriesConflictError, ArcaTransportError, ArcaValidationError } from './errors';
import { createPostgresTicketStore, type Query } from './ticket-store';
import type { ConsultedVoucher, VoucherInput } from './types';

const cuit = '30000000007';
const cae = '70123456789012';
let db: PGlite;
const query: Query = async (text, params) => (await db.query<Record<string, unknown>>(text, params)).rows;

const draft: VoucherDraft = {
  PtoVta: 3, CbteTipo: 1, Concepto: 1, DocTipo: 80, DocNro: '30999999995', CbteFch: '20261215',
  ImpTotal: '121.00', ImpTotConc: 0, ImpNeto: 100, ImpOpEx: 0, ImpTrib: 0, ImpIVA: 21,
  Iva: [{ Id: 5, BaseImp: 100, Importe: 21 }], MonId: 'PES', MonCotiz: 1, CondicionIVAReceptorId: 1,
};
const none = { errors: [], observations: [], events: [] };

/** ARCA en memoria: recuerda lo que autorizó. */
function fakeArca() {
  const issued = new Map<number, ConsultedVoucher>();
  const record = (input: VoucherInput, changes: Partial<ConsultedVoucher> = {}) => issued.set(input.CbteNro, {
    ...input, CbteDesde: input.CbteNro, CbteHasta: input.CbteNro,
    ImpTotal: '121', ImpTotConc: '0', ImpNeto: '1E2', ImpOpEx: '0', ImpTrib: '0', ImpIVA: '21', MonCotiz: '1',
    CbtesAsoc: [], Tributos: [], Iva: [{ Id: 5, BaseImp: '100', Importe: '21' }], Opcionales: [],
    Resultado: 'A', CodAutorizacion: cae, EmisionTipo: 'CAE', FchVto: '20261225', ...changes,
  } as ConsultedVoucher);
  const authorized = (input: VoucherInput) => ({
    PtoVta: input.PtoVta, CbteTipo: input.CbteTipo, CbteNro: input.CbteNro, ...none,
    status: 'authorized' as const, cae, caeExpiresOn: '20261225',
  });
  const send = vi.fn(async (input: VoucherInput): Promise<any> => { record(input); return authorized(input); });
  const client = {
    environment: 'homologacion' as const, cuit,
    wsaa: { loginCms: vi.fn(async () => ({ token: 't', sign: 's', generationTime: '', expirationTime: '' })) },
    wsfe: {
      FECAESolicitar: send,
      FECompUltimoAutorizado: vi.fn(async (PtoVta: number, CbteTipo: any) => ({ PtoVta, CbteTipo, CbteNro: Math.max(0, ...issued.keys()), ...none })),
      FECompConsultar: vi.fn(async ({ CbteNro }: { CbteNro: number }): Promise<any> => {
        const voucher = issued.get(CbteNro);
        return voucher ? { status: 'found', voucher, ...none } : { status: 'not-found', ...none };
      }),
    },
  };
  return { client, send, record, emitter: createEmitter({ client, query }) };
}
const lost = (input: VoucherInput, cause = new ArcaTransportError('FECAESolicitar', 'timeout') as any) =>
  new ArcaEmissionUncertainError({ ptoVta: input.PtoVta, cbteTipo: input.CbteTipo, cbteNro: input.CbteNro }, cause);
const age = (id: string, interval = '11 minutes') => query('UPDATE arca_requests SET send_started_at = now() - $2::interval WHERE id = $1', [id, interval]);
const decidedBy = 'Ana';

beforeAll(async () => {
  db = new PGlite();
  const schema = await readFile(new URL('../../sql/001_arca.sql', import.meta.url), 'utf8');
  await db.exec(schema);
  await db.exec(schema); // la migración se puede repetir
});
/** Solo el dueño de la tabla puede desactivar la protección: en producción la aplicación usa otro rol. */
const reset = () => db.exec('ALTER TABLE arca_invoices DISABLE TRIGGER USER; TRUNCATE arca_invoices, arca_requests, arca_tickets; ALTER TABLE arca_invoices ENABLE TRIGGER USER');
beforeEach(reset);

describe('emisión', () => {
  it('numera, autoriza y guarda el comprobante una sola vez', async () => {
    const { emitter, send } = fakeArca();
    const id = randomUUID();
    await expect(emitter.emit({ id, voucher: draft, document: { receptor: 'Prueba' } })).resolves.toMatchObject({
      state: 'authorized', number: 1, cae, caeExpiresOn: '2026-12-25',
    });
    await expect(emitter.emit({ id, voucher: draft, document: { receptor: 'Prueba' } })).resolves.toMatchObject({ state: 'authorized', number: 1 });
    expect(send).toHaveBeenCalledTimes(1);
    await expect(emitter.emit({ id, voucher: { ...draft, DocNro: '30999999987' } })).rejects.toThrow('otro comprobante');
    await expect(emitter.emit({ id: randomUUID(), voucher: draft })).resolves.toMatchObject({ number: 2 });
  });

  it('no envía si la fecha es anterior a la del último comprobante y permite reintentar con el mismo id', async () => {
    const { emitter, send } = fakeArca();
    await emitter.emit({ id: randomUUID(), voucher: draft });
    const id = randomUUID();
    await expect(emitter.emit({ id, voucher: { ...draft, CbteFch: '20261214' } })).rejects.toBeInstanceOf(EmissionNotSentError);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(emitter.read(id)).resolves.toMatchObject({ state: 'cancelled' });
    await expect(emitter.emit({ id, voucher: draft })).resolves.toMatchObject({ state: 'authorized', number: 2 });
  });

  it('libera la serie ante un rechazo y ante un error de validación local', async () => {
    const { emitter, send } = fakeArca();
    send.mockImplementationOnce(async (input) => ({ ...input, ...none, status: 'rejected', errors: [{ code: '10048', message: 'x' }] }));
    await expect(emitter.emit({ id: randomUUID(), voucher: draft })).resolves.toMatchObject({ state: 'rejected', messages: [{ code: '10048' }] });
    send.mockImplementationOnce(async () => { throw new ArcaValidationError('Iva', 'dato inválido'); });
    await expect(emitter.emit({ id: randomUUID(), voucher: draft })).rejects.toThrow('dato inválido');
    await expect(emitter.emit({ id: randomUUID(), voucher: draft })).resolves.toMatchObject({ state: 'authorized', number: 1 });
  });

  it('bloquea la serie con una emisión incierta y recupera el mismo CAE', async () => {
    const { emitter, send, record } = fakeArca();
    send.mockImplementationOnce(async (input) => { record(input); throw lost(input); });
    const id = randomUUID();
    await expect(emitter.emit({ id, voucher: draft })).resolves.toMatchObject({ state: 'uncertain', cae: null });
    await expect(emitter.emit({ id: randomUUID(), voucher: draft })).rejects.toBeInstanceOf(SeriesBusyError);
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'authorized', number: 1, cae });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('un envío sin rastro se libera a las 24 horas, por decisión de una persona y sin reutilizar el id', async () => {
    const { emitter, send } = fakeArca();
    send.mockImplementationOnce(async (input) => { throw lost(input); });
    const id = randomUUID();
    await emitter.emit({ id, voucher: draft });
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'uncertain', needsReview: false });
    await age(id);
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
    await expect(emitter.release(id, { decidedBy })).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
    await age(id, '25 hours');
    await expect(emitter.release(id, { decidedBy })).resolves.toMatchObject({ state: 'released', messages: [{ message: expect.stringContaining('Ana') }] });
    await expect(emitter.emit({ id, voucher: draft })).resolves.toMatchObject({ state: 'released' });
    await expect(emitter.emit({ id: randomUUID(), voucher: draft })).resolves.toMatchObject({ state: 'authorized', number: 1 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('guarda y marca el CAE que llega después de liberar la solicitud', async () => {
    const { emitter, send } = fakeArca();
    const id = randomUUID();
    send.mockImplementationOnce(async (input) => {
      await age(id, '25 hours');
      await query("UPDATE arca_requests SET lease_until = now() - interval '1 second' WHERE id = $1", [id]);
      await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'uncertain' });
      await expect(emitter.release(id, { decidedBy })).resolves.toMatchObject({ state: 'released' });
      return { PtoVta: 3, CbteTipo: 1, CbteNro: input.CbteNro, ...none, status: 'authorized', cae, caeExpiresOn: '20261225' };
    });
    await expect(emitter.emit({ id, voucher: draft })).resolves.toMatchObject({ state: 'authorized', cae, needsReview: true });
  });

  it('si se reutiliza un número liberado, no adjudica solo el CAE y conserva la respuesta tardía', async () => {
    const { emitter, send, record } = fakeArca();
    const [first, second] = [randomUUID(), randomUUID()];
    send.mockImplementationOnce(async (input) => {
      await age(first, '25 hours');
      await query("UPDATE arca_requests SET lease_until = now() - interval '1 second' WHERE id = $1", [first]);
      await emitter.release(first, { decidedBy });
      send.mockImplementationOnce(async (other) => { record(other); throw lost(other); });
      await emitter.emit({ id: second, voucher: draft, document: { venta: 'B' } });
      await expect(emitter.reconcile(second)).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
      await emitter.resolve(second, { cae, belongs: true, decidedBy }); // se equivoca de venta
      return { PtoVta: 3, CbteTipo: 1, CbteNro: input.CbteNro, ...none, status: 'authorized', cae, caeExpiresOn: '20261225' };
    });
    await expect(emitter.emit({ id: first, voucher: draft, document: { venta: 'A' } })).resolves.toMatchObject({
      state: 'released', needsReview: true, messages: [{ message: expect.stringContaining(cae) }],
    });
  });

  it('reenvía el mismo número y contenido, nunca antes de diez minutos', async () => {
    const { emitter, send } = fakeArca();
    send.mockImplementationOnce(async (input) => { throw lost(input); });
    const id = randomUUID();
    await emitter.emit({ id, voucher: draft });
    await expect(emitter.resend(id, { decidedBy })).resolves.toMatchObject({ state: 'uncertain' });
    expect(send).toHaveBeenCalledTimes(1);
    await age(id);
    await expect(emitter.resend(id, { decidedBy })).resolves.toMatchObject({ state: 'authorized', number: 1, cae });
    expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    await expect(query('SELECT decisions FROM arca_requests', [])).resolves.toMatchObject([{ decisions: [{ action: 'resend', by: 'Ana' }] }]);
  });

  it('un reenvío rechazado no cierra la solicitud: el primer envío pudo obtener el CAE', async () => {
    const { emitter, send, record } = fakeArca();
    send.mockImplementationOnce(async (input) => { throw lost(input); });
    const id = randomUUID();
    await emitter.emit({ id, voucher: draft });
    await age(id);
    send.mockImplementationOnce(async () => ({ ...none, status: 'rejected', errors: [{ code: '10015', message: 'x' }] }));
    await expect(emitter.resend(id, { decidedBy })).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
    await age(id);
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'uncertain', messages: [{ code: '10015' }, { code: 'local' }] });
    record(send.mock.calls[0][0]);
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'authorized', cae });
  });

  it('cierra un 10016 del único envío si a los diez minutos el número sigue libre, y no si fue de un reenvío', async () => {
    const { emitter, send } = fakeArca();
    const conflict = new ArcaSeriesConflictError('10016', [{ code: '10016', message: 'fecha' }]);
    send.mockImplementationOnce(async (input) => { throw lost(input, conflict); });
    const id = randomUUID();
    await emitter.emit({ id, voucher: draft });
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'uncertain' });
    await age(id);
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'rejected', messages: [{ code: '10016' }] });

    send.mockImplementationOnce(async (input) => { throw lost(input); }).mockImplementationOnce(async (input) => { throw lost(input, conflict); });
    const other = randomUUID();
    await emitter.emit({ id: other, voucher: draft });
    await age(other);
    await emitter.resend(other, { decidedBy });
    await age(other);
    await expect(emitter.reconcile(other)).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
  });

  it('a consumidor final sin identificar pide confirmar a quién corresponde el CAE', async () => {
    const { emitter, send, record } = fakeArca();
    const consumer = { ...draft, CbteTipo: 6, DocTipo: 99, DocNro: '0', CondicionIVAReceptorId: 5 } as VoucherDraft;
    send.mockImplementationOnce(async (input) => { record(input); throw lost(input); });
    const id = randomUUID();
    await emitter.emit({ id, voucher: consumer });
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
    await expect(emitter.resolve(id, { cae, belongs: true, decidedBy })).resolves.toMatchObject({ state: 'authorized' });
  });

  it('envía y guarda la misma copia aunque el llamador la modifique, y corre el control propio antes de reservar', async () => {
    const { client, send } = fakeArca();
    const check = vi.fn((_voucher: VoucherDraft, document: unknown) => {
      if (!(document as { emisor?: string }).emisor) throw new Error('Falta el emisor');
    });
    const emitter = createEmitter({ client, query, check });
    const id = randomUUID();
    await expect(emitter.emit({ id, voucher: draft })).rejects.toThrow('Falta el emisor');
    await expect(query('SELECT 1 FROM arca_requests', [])).resolves.toEqual([]);
    const voucher = structuredClone(draft) as any;
    const pending = emitter.emit({ id, voucher, document: { emisor: 'X' } });
    voucher.Iva[0].Importe = 99;
    await pending;
    expect(send.mock.calls[0][0].Iva![0].Importe).toBe(21);
    const [row] = await query('SELECT voucher FROM arca_invoices', []);
    expect((row.voucher as VoucherInput).Iva![0].Importe).toBe(21);
  });

  it('no se queda con el CAE de otra operación', async () => {
    const { emitter, send, record } = fakeArca();
    send.mockImplementationOnce(async (input) => { record(input, { DocNro: '30999999987' }); throw lost(input); });
    const id = randomUUID();
    await emitter.emit({ id, voucher: draft });
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'rejected', cae: null });
  });

  it('pide revisión si hubo conflicto de numeración y exige el CAE correcto', async () => {
    const { emitter, send, record } = fakeArca();
    send.mockImplementationOnce(async (input) => { record(input); throw lost(input, new ArcaSeriesConflictError('10016')); });
    const id = randomUUID();
    await emitter.emit({ id, voucher: draft });
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
    await expect(emitter.resolve(id, { cae: '70000000000000', belongs: true, decidedBy })).resolves.toMatchObject({ state: 'uncertain', needsReview: true });
    await expect(emitter.resolve(id, { cae, belongs: true, decidedBy })).resolves.toMatchObject({ state: 'authorized', cae });
  });

  it('recupera una solicitud que se cortó antes de enviar', async () => {
    const { emitter, client } = fakeArca();
    const id = randomUUID();
    await emitter.emit({ id, voucher: draft }).then(reset);
    await query(`INSERT INTO arca_requests (id, environment, cuit, point_of_sale, voucher_type, state, content_hash, voucher, lease_until)
      VALUES ($1, 'homologacion', $2, 3, 1, 'requested', 'x', '{}', now() - interval '1 second')`, [id, cuit]);
    client.wsfe.FECompConsultar.mockClear();
    await expect(emitter.reconcile(id)).resolves.toMatchObject({ state: 'cancelled' });
    expect(client.wsfe.FECompConsultar).not.toHaveBeenCalled();
  });

  it('la base impide editar o borrar un comprobante autorizado', async () => {
    const { emitter } = fakeArca();
    await emitter.emit({ id: randomUUID(), voucher: draft });
    await expect(db.exec('DELETE FROM arca_invoices')).rejects.toThrow('no se borra');
    await expect(db.exec('TRUNCATE arca_invoices')).rejects.toThrow('no se vacían');
    await expect(db.exec("UPDATE arca_invoices SET cae = '70000000000000'")).rejects.toThrow('no se edita');
    await db.exec("UPDATE arca_invoices SET pdf_path = 'a.pdf'");
    await expect(db.exec("UPDATE arca_invoices SET pdf_path = 'b.pdf'")).rejects.toThrow('no se edita');
  });
});

describe('almacén de tickets en PostgreSQL', () => {
  const ticket = {
    token: 'token-sintetico', sign: 'firma-sintetica',
    generationTime: new Date().toISOString(), expirationTime: new Date(Date.now() + 3_600_000).toISOString(),
  };
  it('guarda cifrado y renueva de a uno', async () => {
    const store = createPostgresTicketStore(query, Buffer.alloc(32, 7).toString('base64'));
    let active = 0;
    let most = 0;
    const renew = async () => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await store.put('clave', ticket);
      active--;
    };
    await Promise.all([store.withRenewalLock!('clave', renew), store.withRenewalLock!('clave', renew)]);
    expect(most).toBe(1);
    await expect(store.get('clave')).resolves.toEqual(ticket);
    expect(JSON.stringify(await query('SELECT * FROM arca_tickets', []))).not.toContain('token-sintetico');
  });

  it('no pisa un ticket con otro más viejo y lee con la clave anterior durante una rotación', async () => {
    const secret = Buffer.alloc(32, 7).toString('base64');
    const store = createPostgresTicketStore(query, secret);
    await store.put('clave', ticket);
    await store.put('clave', { ...ticket, token: 'viejo', expirationTime: new Date(Date.now() + 60_000).toISOString() });
    await expect(store.get('clave')).resolves.toEqual(ticket);
    const renewed = Buffer.alloc(32, 8).toString('base64');
    await expect(createPostgresTicketStore(query, renewed).get('clave')).rejects.toThrow('ARCA_TICKET_KEY');
    await expect(createPostgresTicketStore(query, renewed, secret).get('clave')).resolves.toEqual(ticket);
  });
});
