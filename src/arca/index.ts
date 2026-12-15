import type { ArcaConfig, ArcaFetch } from './config';
import { SoapTransport } from './soap';
import { assertValid, validateCuit } from './validation';
import { WsaaClient, type TicketStore } from './wsaa';
import { WsfeClient } from './wsfe';
import { WsfecredClient } from './wsfecred';
import { PadronClient } from './padron';

export type { ArcaConfig, ArcaEnvironment, ArcaFetch, ArcaService } from './config';
export * from './errors';
export { buildArcaQrUrl, type ArcaQrInput } from './qr';
export type * from './types';
export { validateVoucher, type VoucherValidationContext } from './validation';
export type { AccessTicket, TicketStore } from './wsaa';
export type { PadronPerson } from './padron';

interface ArcaClientDependencies {
  ticketStore: TicketStore;
  fetch?: ArcaFetch;
  now?: () => Date;
}

/** Crealo por pedido en serverless. El ticket y el bloqueo de renovación se comparten con TicketStore. */
export function createArcaClient(config: ArcaConfig, dependencies: ArcaClientDependencies) {
  assertValid(config.environment === 'homologacion' || config.environment === 'produccion', 'environment', 'ambiente inválido');
  validateCuit(config.cuit, 'cuit');
  const timeoutMs = config.timeoutMs ?? 15_000;
  assertValid(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647,
    'timeoutMs', 'debe ser un entero positivo válido para un temporizador');
  const settings = { ...config };
  const clock = dependencies.now ?? (() => new Date());
  const transport = new SoapTransport(dependencies.fetch ?? ((input, init) => fetch(input, init)), timeoutMs);
  const wsaa = new WsaaClient(settings, transport, dependencies.ticketStore, clock);
  const serviceSettings = { environment: settings.environment, cuit: settings.cuit };
  return {
    /** Identidad fiscal del cliente. La emisión la toma de acá para no mezclar ambientes ni empresas. */
    environment: settings.environment,
    cuit: settings.cuit,
    wsaa,
    wsfe: new WsfeClient(serviceSettings, transport, wsaa, clock),
    wsfecred: new WsfecredClient(serviceSettings, transport, wsaa),
    padron: new PadronClient(serviceSettings, transport, wsaa),
  };
}
export { explainArcaMessage, ARCA_MESSAGES } from './messages';
export { contradictsVoucher, isClearlyAnotherVoucher, matchesAuthorizedVoucher } from './reconciliation';
