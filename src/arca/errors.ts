export interface ArcaMessage {
  code: string;
  message: string;
}

export class ArcaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ArcaProtocolError extends ArcaError {}

export class ArcaSeriesConflictError extends ArcaProtocolError {
  constructor(readonly code: '10016' | 'reprocess', readonly messages: ArcaMessage[] = []) {
    super('FECAESolicitar — posible conflicto de numeración o fecha');
  }
}

export class ArcaValidationError extends ArcaError {
  constructor(readonly field: string, message: string) {
    super(`${field} — ${message}`);
  }
}

export class ArcaTransportError extends ArcaError {
  constructor(
    readonly operation: string,
    readonly kind: 'timeout' | 'network' | 'http',
    readonly httpStatus?: number,
  ) {
    super(`${operation} — error de transporte (${httpStatus ?? kind})`);
  }
}

export class ArcaSoapError extends ArcaError {
  constructor(readonly operation: string, readonly code: string, readonly faultMessage: string) {
    super(`${operation} — SOAP ${code}: ${faultMessage}`);
  }
}

export class ArcaServiceError extends ArcaError {
  constructor(
    readonly operation: string,
    readonly errors: ArcaMessage[],
    readonly events: ArcaMessage[],
    readonly observations: ArcaMessage[] = [],
  ) {
    super(`${operation} — ARCA informó errores (${errors.map(({ code }) => code).join(', ')})`);
  }
}

export class ArcaTicketAlreadyIssuedError extends ArcaError {
  constructor(readonly fault: ArcaSoapError) {
    super('WSAA ya emitió un ticket válido y ese ticket no está disponible en el almacenamiento');
  }
}

export class ArcaEmissionUncertainError extends ArcaError {
  constructor(
    readonly reference: { ptoVta: number; cbteTipo: number; cbteNro: number },
    override readonly cause: ArcaError,
  ) {
    super('FECAESolicitar — resultado incierto, requiere consultar el comprobante antes de reintentar');
  }
}
