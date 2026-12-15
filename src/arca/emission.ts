import { randomUUID } from 'node:crypto';
import type { ArcaEnvironment } from './config';
import { ArcaEmissionUncertainError, ArcaSeriesConflictError, ArcaServiceError, ArcaValidationError, type ArcaMessage } from './errors';
import { contradictsVoucher, isClearlyAnotherVoucher, isIndistinct, matchesAuthorizedVoucher, stableStringify } from './reconciliation';
import type { Query } from './ticket-store';
import type { VoucherInput } from './types';
import type { WsaaClient } from './wsaa';
import type { WsfeClient } from './wsfe';

type WithoutNumber<T> = T extends unknown ? Omit<T, 'CbteNro'> : never;
/** El comprobante sin número: el número lo asigna la emisión. */
export type VoucherDraft = WithoutNumber<VoucherInput>;

export type EmissionState = 'requested' | 'uncertain' | 'authorized' | 'rejected' | 'cancelled' | 'released';

export interface EmissionResult {
  id: string;
  state: EmissionState;
  number: number | null;
  cae: string | null;
  /** yyyy-MM-dd */
  caeExpiresOn: string | null;
  messages: ArcaMessage[];
  needsReview: boolean;
}

export interface EmitterDependencies {
  /** El cliente define el ambiente y el CUIT: no se pasan por separado para que no puedan diferir. */
  client: {
    environment: ArcaEnvironment;
    cuit: string;
    wsaa: Pick<WsaaClient, 'loginCms'>;
    wsfe: Pick<WsfeClient, 'FECAESolicitar' | 'FECompUltimoAutorizado' | 'FECompConsultar'>;
  };
  query: Query;
  /**
   * Control propio antes de reservar el número: tirá un error si falta algo. Pasale
   * `assertVoucherDocument` (src/pdf) para no pedir un CAE que después no se pueda imprimir.
   */
  check?: (voucher: VoucherDraft, document: unknown) => void;
}

/** No se envió nada a ARCA: se puede corregir y volver a emitir con el mismo id. */
export class EmissionNotSentError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = 'EmissionNotSentError';
  }
}

/** Hay otra emisión en curso, o sin confirmar, en la misma serie. */
export class SeriesBusyError extends EmissionNotSentError {
  constructor() {
    super('Hay otra emisión en curso para este punto de venta y tipo de comprobante.');
    this.name = 'SeriesBusyError';
  }
}

type Row = Record<string, unknown>;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const iso = (compact: string) => `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6)}`;
const note = (message: string): ArcaMessage => ({ code: 'local', message });

/**
 * Emite con una regla central: un envío sin respuesta nunca se repite solo ni con otro número.
 * El resultado se averigua consultando. Si hace falta reenviar, lo decide una persona y va el
 * mismo comprobante con el mismo número, que ARCA autoriza una sola vez.
 */
export function createEmitter({ client, query, check }: EmitterDependencies) {
  const { environment, cuit } = client;

  async function read(id: string): Promise<EmissionResult> {
    const [row] = await query(
      `SELECT r.state, r.reserved_number, r.messages, r.needs_review, i.cae, i.cae_expires_on::text AS cae_expires_on
       FROM arca_requests r LEFT JOIN arca_invoices i ON i.request_id = r.id
       WHERE r.id = $1 AND r.environment = $2 AND r.cuit = $3`, [id, environment, cuit]);
    if (!row) throw new Error('No existe la solicitud de emisión.');
    return {
      id, state: row.state as EmissionState, number: (row.reserved_number as number | null) ?? null,
      cae: (row.cae as string | null) ?? null, caeExpiresOn: (row.cae_expires_on as string | null) ?? null,
      messages: row.messages as ArcaMessage[], needsReview: row.needs_review === true,
    };
  }

  /** Cambia el estado solo si este proceso todavía tiene la reserva. */
  async function finish(id: string, owner: string, state: EmissionState, messages: ArcaMessage[],
    flags: { conflict?: boolean; needsReview?: boolean } = {}): Promise<void> {
    await query(
      `UPDATE arca_requests SET state = $3, messages = $4::jsonb, conflict = conflict OR $5::boolean, needs_review = $6::boolean,
         lease_owner = NULL, lease_until = NULL, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND state IN ('requested', 'uncertain')`,
      [id, owner, state, JSON.stringify(messages), flags.conflict ?? false, flags.needsReview ?? false]);
  }

  /**
   * Pasa a autorizada y crea el comprobante en una sola sentencia: las dos cosas o ninguna.
   * `owner` es null cuando el CAE viene de la respuesta directa al envío: esa respuesta vale
   * aunque la reserva haya vencido o alguien haya dado el envío por perdido. Un CAE no se descarta.
   */
  async function authorize(id: string, owner: string | null, number: number, cae: string, caeExpiresOn: string, observations: ArcaMessage[]): Promise<void> {
    const saved = query(
      `WITH done AS (
         UPDATE arca_requests SET state = 'authorized', messages = $5::jsonb,
           needs_review = (state IN ('released', 'rejected')), -- pudo emitirse otro en su lugar
           lease_owner = NULL, lease_until = NULL, updated_at = now()
         WHERE id = $1 AND reserved_number = $6 AND state <> 'authorized'
           AND ($2::uuid IS NULL OR (lease_owner = $2::uuid AND state IN ('requested', 'uncertain'))) RETURNING *
       )
       INSERT INTO arca_invoices (request_id, environment, cuit, point_of_sale, voucher_type, number,
         issue_date, cae, cae_expires_on, voucher, document, observations)
       SELECT id, environment, cuit, point_of_sale, voucher_type, reserved_number,
         to_date(voucher->>'CbteFch', 'YYYYMMDD'), $3, $4::date, voucher, document, $5::jsonb FROM done`,
      [id, owner, cae, iso(caeExpiresOn), JSON.stringify(observations), number]);
    await saved.catch(async (error: unknown) => {
      if (owner !== null) throw error;
      // El número ya está guardado a nombre de otra solicitud. Este CAE vino en la respuesta a
      // NUESTRO envío: queda anotado para que una persona corrija a cuál corresponde.
      const [row] = await query(
        `UPDATE arca_requests SET needs_review = true, messages = $2::jsonb, updated_at = now()
         WHERE id = $1 AND reserved_number = $6 AND EXISTS (
           SELECT 1 FROM arca_invoices i WHERE i.environment = $3 AND i.cuit = $4 AND i.cae = $5 AND i.request_id <> $1) RETURNING id`,
        [id, JSON.stringify([...observations, note(`ARCA autorizó este envío con el CAE ${cae}, que figura en otra solicitud. Revisá a cuál corresponde.`)]),
          environment, cuit, cae, number]);
      if (!row) throw error;
    });
  }

  /** ¿Otra solicitud usó este número y se dio por perdida? Entonces el CAE podría ser de aquella. */
  async function numberWasReleased(id: string, { PtoVta, CbteTipo, CbteNro }: VoucherInput): Promise<boolean> {
    const rows = await query(
      `SELECT 1 FROM arca_requests WHERE environment = $1 AND cuit = $2 AND point_of_sale = $3 AND voucher_type = $4
         AND reserved_number = $5 AND state = 'released' AND id <> $6 LIMIT 1`, [environment, cuit, PtoVta, CbteTipo, CbteNro, id]);
    return rows.length > 0;
  }

  /** El pedido pudo llegar a ARCA y no se sabe qué pasó. */
  async function hesitate(id: string, owner: string, error: unknown): Promise<void> {
    const cause = error instanceof ArcaEmissionUncertainError ? error.cause : error;
    const messages = cause instanceof ArcaServiceError ? cause.errors
      : cause instanceof ArcaSeriesConflictError ? cause.messages : [];
    await finish(id, owner, 'uncertain', messages.length ? messages : [note('Todavía no se confirmó el resultado en ARCA.')],
      { conflict: cause instanceof ArcaSeriesConflictError });
  }

  async function claim(id: string): Promise<{ row: Row; owner: string } | null> {
    const owner = randomUUID();
    const [row] = await query(
      `UPDATE arca_requests SET lease_owner = $2, lease_until = now() + interval '120 seconds'
       WHERE id = $1 AND environment = $3 AND cuit = $4 AND state IN ('requested', 'uncertain')
         AND (lease_until IS NULL OR lease_until <= now())
       RETURNING *, coalesce(send_started_at <= now() - interval '10 minutes', false) AS overdue,
         coalesce(send_started_at <= now() - interval '24 hours', false) AS stale`, [id, owner, environment, cuit]);
    return row ? { row, owner } : null;
  }

  /**
   * Repetir la llamada con el mismo `id` y contenido devuelve el resultado que ya
   * existe. Solo vuelve a intentar si la vez anterior no se envió (`cancelled`).
   */
  async function emit(input: { id: string; voucher: VoucherDraft; document?: unknown }): Promise<EmissionResult> {
    const { id } = input;
    // Copia única: lo que se firma con el hash, se guarda y se envía es exactamente lo mismo.
    const { voucher: draft, document } = JSON.parse(JSON.stringify({ voucher: input.voucher, document: input.document ?? {} })) as
      { voucher: VoucherDraft; document: unknown };
    try {
      check?.(draft, document);
    } catch (error) {
      throw new EmissionNotSentError(error instanceof Error ? error.message : 'El comprobante no pasó el control previo.', error);
    }
    const owner = randomUUID();
    const hash = await sha256(stableStringify({ environment, cuit, draft, document }));
    let claimed: Row | undefined;
    try {
      [claimed] = await query(
        `INSERT INTO arca_requests (id, environment, cuit, point_of_sale, voucher_type, state, content_hash, voucher, document, lease_owner, lease_until)
         VALUES ($1, $2, $3, $4, $5, 'requested', $6, $7::jsonb, $8::jsonb, $9, now() + interval '120 seconds')
         ON CONFLICT (id) DO UPDATE SET state = 'requested', point_of_sale = EXCLUDED.point_of_sale, voucher_type = EXCLUDED.voucher_type,
           content_hash = EXCLUDED.content_hash, voucher = EXCLUDED.voucher, document = EXCLUDED.document,
           reserved_number = NULL, send_started_at = NULL, send_count = 0, decisions = '[]'::jsonb, conflict = false, needs_review = false, messages = '[]'::jsonb,
           lease_owner = EXCLUDED.lease_owner, lease_until = EXCLUDED.lease_until, updated_at = now()
         WHERE arca_requests.state = 'cancelled' AND arca_requests.environment = EXCLUDED.environment AND arca_requests.cuit = EXCLUDED.cuit
         RETURNING id`,
        [id, environment, cuit, draft.PtoVta, draft.CbteTipo, hash, JSON.stringify(draft), JSON.stringify(document), owner]);
    } catch (error) {
      const detail = `${(error as { constraint?: string }).constraint ?? ''} ${(error as Error).message}`;
      if (detail.includes('arca_active_series')) throw new SeriesBusyError();
      throw error;
    }
    if (!claimed) {
      const [existing] = await query('SELECT content_hash FROM arca_requests WHERE id = $1', [id]);
      if (existing?.content_hash !== hash) throw new EmissionNotSentError('Ese id ya se usó para otro comprobante.');
      return read(id);
    }

    let markerAttempted = false;
    try {
      const ticket = await client.wsaa.loginCms('wsfe');
      const { PtoVta, CbteTipo } = draft;
      const last = await client.wsfe.FECompUltimoAutorizado(PtoVta, CbteTipo);
      if (last.CbteNro > 0) {
        // Con una fecha anterior a la del último, ARCA responde 10016. Se controla antes de enviar.
        const previous = await client.wsfe.FECompConsultar({ PtoVta, CbteTipo, CbteNro: last.CbteNro });
        if (previous.status !== 'found') {
          throw new EmissionNotSentError('ARCA no confirmó la fecha del último comprobante. Reintentá en unos minutos.');
        }
        if (previous.voucher.CbteFch > draft.CbteFch) {
          throw new EmissionNotSentError(`La fecha es anterior a la del último comprobante de la serie (${iso(previous.voucher.CbteFch)}).`);
        }
      }
      const voucher = { ...draft, CbteNro: last.CbteNro + 1 } as VoucherInput;

      // Esta marca es el límite: a partir de acá se asume que el pedido pudo llegar a ARCA.
      markerAttempted = true;
      const startedAt = Date.now();
      const [marked] = await query(
        `UPDATE arca_requests SET voucher = $3::jsonb, reserved_number = $4, send_started_at = now(), send_count = 1,
           lease_until = now() + interval '120 seconds', updated_at = now()
         WHERE id = $1 AND lease_owner = $2 AND state = 'requested' AND send_started_at IS NULL AND lease_until > now()
         RETURNING id`,
        [id, owner, JSON.stringify(voucher), voucher.CbteNro]);
      if (!marked) return await read(id);
      // Si el proceso quedó suspendido, otro pudo tomar la solicitud: no se envía.
      if (Date.now() - startedAt >= 90_000) throw new Error('El envío se demoró demasiado.');

      // Un número fuera de orden o reprocesado llega como conflicto y sigue por `uncertain`.
      const result = await client.wsfe.FECAESolicitar(voucher, {}, ticket);
      if (result.status === 'rejected') await finish(id, owner, 'rejected', [...result.errors, ...result.observations]);
      else await authorize(id, null, voucher.CbteNro, result.cae, result.caeExpiresOn, result.observations);
      return await read(id);
    } catch (error) {
      // La validación local corre antes del envío, aunque ya exista la marca.
      const validation = error instanceof ArcaValidationError;
      if (markerAttempted && !validation) {
        await hesitate(id, owner, error);
        return read(id);
      }
      await finish(id, owner, 'cancelled', [note(error instanceof Error ? error.message : 'No se envió.')]);
      if (error instanceof EmissionNotSentError) throw error;
      throw new EmissionNotSentError(validation ? error.message : 'No se envió la solicitud a ARCA.', error);
    }
  }

  /** Averigua qué pasó con una solicitud sin resultado. Se puede llamar desde un cron: nunca pide un CAE. */
  async function reconcile(id: string): Promise<EmissionResult> {
    const claimed = await claim(id);
    if (!claimed) return read(id);
    const { row, owner } = claimed;
    if (!row.send_started_at) {
      await finish(id, owner, 'cancelled', [note('El proceso se cortó antes de enviar.')]);
      return read(id);
    }
    const voucher = row.voucher as VoucherInput;
    // Se conserva lo que respondió ARCA y se reemplaza solo la nota propia.
    const original = (row.messages as ArcaMessage[]).filter(({ code }) => code !== 'local');
    const hold = (message: string, needsReview: boolean) => finish(id, owner, 'uncertain', [...original, note(message)], { needsReview });
    try {
      const { PtoVta, CbteTipo, CbteNro } = voucher;
      const result = await client.wsfe.FECompConsultar({ PtoVta, CbteTipo, CbteNro });
      if (result.status === 'not-found') {
        const last = await client.wsfe.FECompUltimoAutorizado(PtoVta, CbteTipo);
        if (row.overdue && row.send_count === 1 && last.CbteNro < CbteNro && original.some(({ code }) => code === '10016')) {
          // ARCA rechazó el único envío y el número sigue libre: el problema era la fecha.
          await finish(id, owner, 'rejected', original);
        } else {
          await hold('El comprobante todavía no figura en ARCA.', last.CbteNro >= CbteNro || row.overdue === true);
        }
      } else if (matchesAuthorizedVoucher(voucher, result.voucher)) {
        if (row.conflict || isIndistinct(voucher, result.voucher) || await numberWasReleased(id, voucher)) await hold('Otra operación pudo generar un comprobante igual. Confirmá a cuál corresponde.', true);
        else await authorize(id, owner, CbteNro, result.voucher.CodAutorizacion, result.voucher.FchVto, result.observations);
      } else if (isClearlyAnotherVoucher(voucher, result.voucher)) {
        await finish(id, owner, 'rejected', [note('ARCA asignó ese número a otro comprobante. Emití de nuevo con otro id.')], { conflict: true });
      } else {
        await hold('ARCA tiene un comprobante parecido con ese número. Comparalo antes de seguir.', true);
      }
    } catch {
      await hold('No se pudo consultar ARCA.', row.needs_review === true);
    }
    return read(id);
  }

  /** Reserva la solicitud, corre la decisión de una persona y, si no se pudo resolver, la deja como estaba. */
  async function review(id: string, action: string, decidedBy: string,
    decide: (row: Row, owner: string, entry: string) => Promise<string | null>): Promise<EmissionResult> {
    const claimed = await claim(id);
    if (!claimed) return read(id);
    const { row, owner } = claimed;
    const entry = JSON.stringify([{ action, by: decidedBy, at: new Date().toISOString() }]);
    let problem: string | null;
    try {
      problem = row.send_started_at ? await decide(row, owner, entry) : 'La solicitud nunca se envió: usá reconcile.';
    } catch {
      problem = 'No se pudo consultar ARCA.';
    }
    // El reenvío deja su constancia antes de salir a la red.
    if (!problem && action !== 'resend') await query('UPDATE arca_requests SET decisions = decisions || $2::jsonb WHERE id = $1', [id, entry]);
    if (problem) {
      const original = (row.messages as ArcaMessage[]).filter(({ code }) => code !== 'local');
      await finish(id, owner, row.state as EmissionState, [...original, note(problem)], { needsReview: row.needs_review === true });
    }
    return read(id);
  }

  /**
   * Una persona confirma si el comprobante dudoso es el nuestro. Antes de preguntarle, mostrale
   * lo que informa ARCA junto a lo enviado. El CAE ingresado tiene que ser el que informa ARCA.
   */
  function resolve(id: string, decision: { cae: string; belongs: boolean; decidedBy: string }): Promise<EmissionResult> {
    return review(id, 'resolve', decision.decidedBy, async (row, owner) => {
      if (!row.needs_review) return 'La solicitud no está marcada para revisión.';
      const { PtoVta, CbteTipo, CbteNro } = row.voucher as VoucherInput;
      const result = await client.wsfe.FECompConsultar({ PtoVta, CbteTipo, CbteNro });
      if (result.status !== 'found' || result.voucher.CodAutorizacion !== decision.cae) {
        return 'El CAE ingresado no coincide con el que informa ARCA.';
      }
      if (decision.belongs) {
        if (result.voucher.EmisionTipo !== 'CAE' || result.voucher.Resultado !== 'A' || contradictsVoucher(row.voucher as VoucherInput, result.voucher)) {
          return 'El comprobante que informa ARCA no es el enviado: difieren el receptor, las fechas, los importes o los comprobantes asociados.';
        }
        await authorize(id, owner, CbteNro, decision.cae, result.voucher.FchVto,
          [...result.observations, note(`Confirmado por ${decision.decidedBy}.`)]);
      } else {
        await finish(id, owner, 'rejected', [note(`${decision.decidedBy} confirmó que el número corresponde a otra operación.`)]);
      }
      return null;
    });
  }

  /**
   * Una persona repite un envío que no figura en ARCA: mismo número y mismo contenido. ARCA
   * autoriza cada número una sola vez, así que no puede duplicar: si el primero había llegado,
   * responde 10016 y la consulta recupera ese CAE. Exige diez minutos desde el envío anterior.
   */
  function resend(id: string, decision: { decidedBy: string }): Promise<EmissionResult> {
    return review(id, 'resend', decision.decidedBy, async (row, owner, entry) => {
      if (!row.overdue) return 'Esperá al menos diez minutos desde el envío.';
      const voucher = row.voucher as VoucherInput;
      const { PtoVta, CbteTipo, CbteNro } = voucher;
      const found = await client.wsfe.FECompConsultar({ PtoVta, CbteTipo, CbteNro });
      const last = await client.wsfe.FECompUltimoAutorizado(PtoVta, CbteTipo);
      if (found.status !== 'not-found' || last.CbteNro !== CbteNro - 1) return 'El número ya no es el siguiente de la serie: usá reconcile.';
      const ticket = await client.wsaa.loginCms('wsfe');
      const startedAt = Date.now();
      const [marked] = await query(
        `UPDATE arca_requests SET send_started_at = now(), send_count = send_count + 1, decisions = decisions || $3::jsonb,
           lease_until = now() + interval '120 seconds', updated_at = now()
         WHERE id = $1 AND lease_owner = $2 AND state IN ('requested', 'uncertain') AND lease_until > now() RETURNING id`, [id, owner, entry]);
      if (!marked) return null;
      if (Date.now() - startedAt >= 90_000) return 'El envío se demoró demasiado. No se envió.';
      try {
        const result = await client.wsfe.FECAESolicitar(voucher, {}, ticket);
        if (result.status === 'authorized') {
          await authorize(id, null, CbteNro, result.cae, result.caeExpiresOn, result.observations);
        } else {
          // Se rechazó ESTE envío. El anterior no tuvo respuesta y pudo obtener el CAE: no se cierra.
          await finish(id, owner, 'uncertain', [...result.errors, ...result.observations,
            note(`ARCA rechazó el reenvío de ${decision.decidedBy}. Si en 24 horas el número sigue libre, se puede liberar.`)], { needsReview: true });
        }
      } catch (error) {
        await hesitate(id, owner, error);
      }
      return null;
    });
  }

  /**
   * Una persona da por perdido un envío que no figura en ARCA. Exige 24 horas desde el
   * último envío y que el número siga libre. La solicitud queda cerrada con su número: para
   * volver a facturar hace falta otro id. Si el CAE llegara después, se guarda igual y se
   * marca para revisión.
   */
  function release(id: string, decision: { decidedBy: string }): Promise<EmissionResult> {
    return review(id, 'release', decision.decidedBy, async (row, owner) => {
      if (!row.stale) return 'Esperá 24 horas desde el último envío, o usá resend para repetirlo con el mismo número.';
      const { PtoVta, CbteTipo, CbteNro } = row.voucher as VoucherInput;
      const result = await client.wsfe.FECompConsultar({ PtoVta, CbteTipo, CbteNro });
      const last = await client.wsfe.FECompUltimoAutorizado(PtoVta, CbteTipo);
      if (result.status !== 'not-found' || last.CbteNro >= CbteNro) return 'El número ya se usó en ARCA: no se puede liberar.';
      await finish(id, owner, 'released', [note(`${decision.decidedBy} confirmó que el envío no llegó a ARCA.`)]);
      return null;
    });
  }

  return { emit, reconcile, resend, resolve, release, read };
}
