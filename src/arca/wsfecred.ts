import { ARCA_ENDPOINTS, type ArcaConfig } from './config';
import { ArcaProtocolError, ArcaServiceError } from './errors';
import { readMessages, SoapTransport } from './soap';
import { assertValid, isCalendarDate, validateCuit } from './validation';
import type { WsaaClient } from './wsaa';
import { child, element, field, requiredChild, requiredField, tag } from './xml';

const namespace = 'http://ar.gob.afip.wsfecred/FECredService/';

export class WsfecredClient {
  constructor(
    private readonly config: Pick<ArcaConfig, 'environment' | 'cuit'>,
    private readonly transport: SoapTransport,
    private readonly wsaa: WsaaClient,
  ) {}

  async consultarMontoObligadoRecepcion(input: { cuitConsultada: string; fechaEmision: string }) {
    const { cuitConsultada, fechaEmision } = input;
    validateCuit(cuitConsultada, 'cuitConsultada');
    assertValid(isCalendarDate(fechaEmision, 'iso'), 'fechaEmision', 'fecha inválida (yyyy-MM-dd)');
    const operation = 'consultarMontoObligadoRecepcion';
    const { token, sign } = await this.wsaa.loginCms('wsfecred');
    const auth = element('authRequest',
      tag('token', token) + tag('sign', sign) + tag('cuitRepresentada', this.config.cuit));
    const response = await this.transport.call({
      endpoint: ARCA_ENDPOINTS[this.config.environment].wsfecred, namespace,
      action: namespace + operation, operation, requestName: operation + 'Request', unqualifiedChildren: true,
      sensitive: [token, sign],
      content: auth + tag('cuitConsultada', cuitConsultada) + tag('fechaEmision', fechaEmision),
    });
    const result = requiredChild(response, operation + 'Return');
    const messages = (group: string, entry = 'codigoDescripcion') =>
      readMessages(result, group, entry, 'codigo', 'descripcion');

    const event = child(result, 'evento');
    const events = event ? [{ code: requiredField(event, 'codigo'), message: requiredField(event, 'descripcion') }] : [];
    const observations = messages('arrayObservacion');
    const errors = [...messages('arrayErrores'), ...messages('arrayErroresFormato', 'codigoDescripcionString')];
    if (errors.length) throw new ArcaServiceError(operation, errors, events, observations);

    const obligated = requiredField(result, 'obligado');
    if (obligated !== 'S' && obligated !== 'N') throw new ArcaProtocolError(`${operation} — indicador de obligación inválido`);
    const montoDesde = field(result, 'montoDesde');
    if (montoDesde !== undefined && !/^\+?(?:\d{1,13}(?:\.\d{0,2})?|\.\d{1,2})$/.test(montoDesde)) {
      throw new ArcaProtocolError(`${operation} — monto desde inválido`);
    }
    return { obligado: obligated === 'S', montoDesde, errors, events, observations };
  }
}
