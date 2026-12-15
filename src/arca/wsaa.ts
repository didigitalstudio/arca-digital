import { ARCA_ENDPOINTS, type ArcaConfig, type ArcaService } from './config';
import { prepareSigner } from './cms';
import { ArcaProtocolError, ArcaSoapError, ArcaTicketAlreadyIssuedError, ArcaTransportError, ArcaValidationError } from './errors';
import { SoapTransport } from './soap';
import { isCalendarDate } from './validation';
import { assertNamespace, element, parseXml, requiredChild, requiredField, tag } from './xml';

const namespace = 'http://wsaa.view.sua.dvadac.desein.afip.gov';
const renewalMarginMs = 5 * 60_000;

export interface AccessTicket {
  token: string;
  sign: string;
  generationTime: string;
  expirationTime: string;
}

export interface TicketStore {
  /** Tickets contain credentials. The persistent implementation must encrypt them at rest. */
  get(key: string): Promise<AccessTicket | undefined>;
  put(key: string, ticket: AccessTicket): Promise<void>;
  /** Optional cross-instance lock. Run renew after acquiring the lock, then release it even on failure. */
  withRenewalLock?<T>(key: string, renew: () => Promise<T>): Promise<T>;
}

export function buildTra(service: ArcaService, now: Date): string {
  const timestamp = now.getTime();
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<loginTicketRequest version="1.0">' +
    element('header', tag('uniqueId', Math.floor(timestamp / 1000)) +
      tag('generationTime', new Date(timestamp - 10 * 60_000).toISOString()) +
      tag('expirationTime', new Date(timestamp + 10 * 60_000).toISOString())) +
    tag('service', service) + '</loginTicketRequest>';
}

function ticketTime(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
      !isCalendarDate(value.slice(0, 10), 'iso')) return NaN;
  return Date.parse(value);
}

function parseTicket(xml: string, now: number): AccessTicket {
  const ticket = parseXml(xml);
  assertNamespace(ticket, '');
  if (ticket.name !== 'loginTicketResponse') throw new ArcaProtocolError('WSAA — respuesta de ticket inesperada');
  const header = requiredChild(ticket, 'header');
  const credentials = requiredChild(ticket, 'credentials');
  const generationTime = requiredField(header, 'generationTime');
  const expirationTime = requiredField(header, 'expirationTime');
  const generated = ticketTime(generationTime);
  const expires = ticketTime(expirationTime);
  if (!(generated < expires && now < expires)) throw new ArcaProtocolError('WSAA — vigencia del ticket inválida');
  return {
    token: requiredField(credentials, 'token'), sign: requiredField(credentials, 'sign'),
    generationTime, expirationTime,
  };
}

function isUsable(ticket: AccessTicket | undefined, now: number, margin = 0): ticket is AccessTicket {
  if (!ticket?.token || !ticket.sign) return false;
  const expires = ticketTime(ticket.expirationTime);
  return ticketTime(ticket.generationTime) < expires && expires > now + margin;
}

export class WsaaClient {
  readonly #config: ArcaConfig;
  readonly #store: TicketStore;
  #signer?: ReturnType<typeof prepareSigner>;
  readonly #pending = new Map<ArcaService, Promise<AccessTicket>>();

  constructor(
    config: ArcaConfig,
    private readonly transport: SoapTransport,
    store: TicketStore,
    private readonly clock: () => Date,
  ) {
    this.#config = config;
    this.#store = store;
  }

  loginCms(service: ArcaService): Promise<AccessTicket> {
    const pending = this.#pending.get(service);
    if (pending) return pending;
    const renewal = this.getTicket(service).finally(() => this.#pending.delete(service));
    this.#pending.set(service, renewal);
    return renewal;
  }

  private async getTicket(service: ArcaService): Promise<AccessTicket> {
    this.#signer ??= prepareSigner(this.#config.certificatePem, this.#config.privateKeyPem);
    const signer = await this.#signer;
    const { environment } = this.#config;
    // WSAA emite un ticket por certificado y servicio, aunque el certificado represente a varios CUIT.
    const key = `arca:${environment}:${service}:${signer.fingerprint}`;
    const now = () => this.clock().getTime();
    signer.assertValidAt(now());
    const cached = await this.#store.get(key);
    if (isUsable(cached, now(), renewalMarginMs)) return cached;

    const renew = async () => {
      const current = await this.#store.get(key);
      if (isUsable(current, now(), renewalMarginMs)) return current;
      const requestTime = this.clock();
      signer.assertValidAt(requestTime.getTime());
      let cms: string;
      try {
        cms = await signer.sign(buildTra(service, requestTime));
      } catch {
        throw new ArcaValidationError('credenciales WSAA', 'no se pudo firmar el ticket de requerimiento');
      }
      try {
        const result = await this.transport.call({
          endpoint: ARCA_ENDPOINTS[environment].wsaa, namespace,
          action: '', operation: 'loginCms', content: tag('in0', cms), sensitive: [cms],
        });
        const ticket = parseTicket(requiredField(result, 'loginCmsReturn'), now());
        try {
          await this.#store.put(key, ticket);
        } catch {
          throw new ArcaProtocolError('WSAA — no se pudo guardar el ticket de acceso');
        }
        return ticket;
      } catch (error) {
        if (error instanceof ArcaTransportError && isUsable(current, now())) return current;
        if (!(error instanceof ArcaSoapError) || !/(?:^|:)coe\.alreadyAuthenticated$/i.test(error.code)) {
          throw error;
        }
        const latest = await this.#store.get(key);
        if (isUsable(latest, now())) return latest;
        if (isUsable(current, now())) return current;
        throw new ArcaTicketAlreadyIssuedError(error);
      }
    };
    return this.#store.withRenewalLock ? this.#store.withRenewalLock(key, renew) : renew();
  }
}
