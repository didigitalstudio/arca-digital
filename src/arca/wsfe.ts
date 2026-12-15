import { sameDocument } from './reconciliation';
import { ARCA_ENDPOINTS, type ArcaConfig } from './config';
import { ArcaEmissionUncertainError, ArcaError, ArcaProtocolError, ArcaSeriesConflictError, ArcaServiceError } from './errors';
import { readMessages, SoapTransport } from './soap';
import type {
  ArcaDiagnostics, ArcaVoucherType, AuthorizationResult, ConsultedVoucher, ReceiverVatVoucherClass,
  TributeType, VoucherInput, VoucherOptional, VoucherReference,
} from './types';
import { assertValid, isCalendarDate, validateInteger, validateSeries, validateVoucher, type VoucherValidationContext } from './validation';
import type { AccessTicket, WsaaClient } from './wsaa';
import { child, element, entries, field, integerField, requiredChild, requiredField, tag, type XmlNode } from './xml';

const namespace = 'http://ar.gov.afip.dif.FEV1/';
const amountFields = ['ImpTotal', 'ImpTotConc', 'ImpNeto', 'ImpOpEx', 'ImpTrib', 'ImpIVA'] as const;
const voucherFields = [
  ...amountFields, 'FchServDesde', 'FchServHasta', 'FchVtoPago', 'MonId', 'MonCotiz', 'CanMisMonExt', 'CondicionIVAReceptorId',
] as const;

const argentinaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit',
});

function presentationDate(date: Date): string {
  const parts = argentinaDate.formatToParts(date);
  return ['year', 'month', 'day'].map((part) => parts.find(({ type }) => type === part)!.value).join('');
}

function diagnostics(result: XmlNode, detail?: XmlNode): ArcaDiagnostics {
  return {
    errors: readMessages(result, 'Errors', 'Err'),
    events: readMessages(result, 'Events', 'Evt'),
    observations: detail ? readMessages(detail, 'Observaciones', 'Obs') : [],
  };
}

function checkErrors(operation: string, messages: ArcaDiagnostics): void {
  if (messages.errors.length) throw new ArcaServiceError(operation, messages.errors, messages.events, messages.observations);
}

function listXml<T>(name: string, entry: string, items: readonly T[] | undefined, fields: (item: T) => string): string {
  return items?.length ? element(name, items.map((item) => element(entry, fields(item))).join('')) : '';
}

function serializeVoucher(input: VoucherInput): string {
  return element('FeCAEReq',
    element('FeCabReq', tag('CantReg', 1) + tag('PtoVta', input.PtoVta) + tag('CbteTipo', input.CbteTipo)) +
    element('FeDetReq', element('FECAEDetRequest',
      tag('Concepto', input.Concepto) + tag('DocTipo', input.DocTipo) + tag('DocNro', input.DocNro) +
      tag('CbteDesde', input.CbteNro) + tag('CbteHasta', input.CbteNro) + tag('CbteFch', input.CbteFch) +
      voucherFields.map((name) => tag(name, input[name])).join('') +
      listXml('CbtesAsoc', 'CbteAsoc', input.CbtesAsoc, (item) =>
        tag('Tipo', item.Tipo) + tag('PtoVta', item.PtoVta) + tag('Nro', item.Nro) +
        tag('Cuit', item.Cuit) + tag('CbteFch', item.CbteFch)) +
      listXml('Tributos', 'Tributo', input.Tributos, (item) =>
        tag('Id', item.Id) + tag('Desc', item.Desc) + tag('BaseImp', item.BaseImp) +
        tag('Alic', item.Alic) + tag('Importe', item.Importe)) +
      listXml('Iva', 'AlicIva', input.Iva, (item) =>
        tag('Id', item.Id) + tag('BaseImp', item.BaseImp) + tag('Importe', item.Importe)) +
      listXml<VoucherOptional>('Opcionales', 'Opcional', input.Opcionales, (item) => tag('Id', item.Id) + tag('Valor', item.Valor)),
    )),
  );
}

function responseDate(node: XmlNode, name: string): string {
  const date = requiredField(node, name);
  if (!isCalendarDate(date, 'compact')) throw new ArcaProtocolError(`${name} inválida en la respuesta de WSFEv1`);
  return date;
}

function decimalField(node: XmlNode, name: string): string {
  const value = requiredField(node, name);
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value))) {
    throw new ArcaProtocolError(`${name} inválido en la respuesta de WSFEv1`);
  }
  return value;
}

function assertSeries(node: XmlNode, point: number, type: ArcaVoucherType): void {
  if (integerField(node, 'PtoVta') !== point || integerField(node, 'CbteTipo') !== type) {
    throw new ArcaProtocolError('El punto de venta o tipo de la respuesta no coincide con la serie solicitada');
  }
}

function assertResultFields(result: XmlNode, fields: string[]): void {
  if (result.text.trim() || result.children.some(({ name }) => !fields.includes(name))) {
    throw new ArcaProtocolError('Campos inesperados en la respuesta de WSFEv1');
  }
}

function parseAuthorization(result: XmlNode, input: VoucherInput, issuerCuit: string): AuthorizationResult {
  const header = child(result, 'FeCabResp');
  const detailContainer = child(result, 'FeDetResp');
  const details = entries(detailContainer, 'FECAEDetResponse');
  if (detailContainer && (details.length !== 1 || detailContainer.children.length !== 1 || detailContainer.text.trim())) {
    throw new ArcaProtocolError('FECAESolicitar — detalle del resultado inesperado');
  }
  const detail = details[0];
  const messages = diagnostics(result, detail);
  const reasons = [...messages.errors, ...messages.observations];
  if (reasons.some(({ code }) => code === '10016')) throw new ArcaSeriesConflictError('10016', reasons);
  if (!header) {
    // Rechazo total por datos del emisor: llega solo con Errors. Los códigos 10000 a 10999 son
    // validaciones previas a autorizar. Los demás (500, 600…) no prueban qué pasó con el pedido.
    if (!detail && messages.errors.length && messages.errors.every(({ code }) => /^10\d{3}$/.test(code))) {
      return { PtoVta: input.PtoVta, CbteTipo: input.CbteTipo, CbteNro: input.CbteNro, ...messages, status: 'rejected' };
    }
    checkErrors('FECAESolicitar', messages);
    throw new ArcaProtocolError('FECAESolicitar — falta la cabecera del resultado');
  }

  const { PtoVta, CbteTipo, CbteNro } = input;
  assertSeries(header, PtoVta, CbteTipo);
  if (requiredField(header, 'Cuit') !== issuerCuit || integerField(header, 'CantReg') !== 1) {
    throw new ArcaProtocolError('FECAESolicitar — identidad o cantidad de comprobantes inesperada');
  }
  const headerResult = requiredField(header, 'Resultado');
  const detailResult = field(detail, 'Resultado');
  const returnedDate = field(detail, 'CbteFch');
  if (detail && (
    integerField(detail, 'CbteDesde') !== CbteNro || integerField(detail, 'CbteHasta') !== CbteNro ||
    integerField(detail, 'Concepto') !== input.Concepto || integerField(detail, 'DocTipo') !== input.DocTipo ||
    !sameDocument(requiredField(detail, 'DocNro'), input.DocNro) || (returnedDate !== undefined && returnedDate !== input.CbteFch)
  )) {
    throw new ArcaProtocolError('FECAESolicitar — el comprobante devuelto no coincide con el envío');
  }
  if (field(header, 'Reproceso') === 'S') throw new ArcaSeriesConflictError('reprocess');
  const rejectedDetail = detailResult === 'R' && !field(detail, 'CAE') && !field(detail, 'CAEFchVto');
  if (headerResult === 'R' && (detail ? rejectedDetail : messages.errors.length > 0)) {
    return { PtoVta, CbteTipo, CbteNro, ...messages, status: 'rejected' };
  }

  checkErrors('FECAESolicitar', messages);
  if (headerResult !== 'A' || detailResult !== 'A' || !detail || returnedDate === undefined) {
    throw new ArcaProtocolError('FECAESolicitar — resultado contradictorio o incompleto');
  }
  const cae = requiredField(detail, 'CAE');
  if (!/^[1-9]\d{13}$/.test(cae)) throw new ArcaProtocolError('FECAESolicitar — CAE inválido');
  return {
    PtoVta, CbteTipo, CbteNro, ...messages, status: 'authorized', cae,
    caeExpiresOn: responseDate(detail, 'CAEFchVto'),
  };
}

function parseConsulted(result: XmlNode, reference: VoucherReference): ConsultedVoucher {
  const { PtoVta, CbteTipo, CbteNro } = reference;
  assertSeries(result, PtoVta, CbteTipo);
  const CbteDesde = integerField(result, 'CbteDesde');
  const CbteHasta = integerField(result, 'CbteHasta');
  if (CbteDesde !== CbteNro || CbteHasta !== CbteNro) {
    throw new ArcaProtocolError('FECompConsultar — el número no coincide con el comprobante consultado');
  }
  const Resultado = requiredField(result, 'Resultado');
  const CodAutorizacion = requiredField(result, 'CodAutorizacion');
  const EmisionTipo = requiredField(result, 'EmisionTipo');
  const FchVto = responseDate(result, 'FchVto');
  if (!/^[1-9]\d{13}$/.test(CodAutorizacion) ||
      (EmisionTipo !== 'CAE' && EmisionTipo !== 'CAEA') || (EmisionTipo === 'CAE' && Resultado !== 'A')) {
    throw new ArcaProtocolError('FECompConsultar — autorización de comprobante inválida');
  }
  const vatLine = (item: XmlNode) => ({
    Id: integerField(item, 'Id'), BaseImp: decimalField(item, 'BaseImp'), Importe: decimalField(item, 'Importe'),
  });
  return {
    PtoVta, CbteTipo, CbteDesde, CbteHasta,
    Concepto: integerField(result, 'Concepto'), DocTipo: integerField(result, 'DocTipo'),
    DocNro: requiredField(result, 'DocNro'), CbteFch: responseDate(result, 'CbteFch'),
    ImpTotal: decimalField(result, 'ImpTotal'), ImpTotConc: decimalField(result, 'ImpTotConc'),
    ImpNeto: decimalField(result, 'ImpNeto'), ImpOpEx: decimalField(result, 'ImpOpEx'),
    ImpTrib: decimalField(result, 'ImpTrib'), ImpIVA: decimalField(result, 'ImpIVA'),
    FchServDesde: field(result, 'FchServDesde'), FchServHasta: field(result, 'FchServHasta'),
    FchVtoPago: field(result, 'FchVtoPago'), MonId: requiredField(result, 'MonId'),
    MonCotiz: field(result, 'MonCotiz') === undefined ? undefined : decimalField(result, 'MonCotiz'),
    CanMisMonExt: field(result, 'CanMisMonExt'),
    CondicionIVAReceptorId: field(result, 'CondicionIVAReceptorId') === undefined
      ? undefined : integerField(result, 'CondicionIVAReceptorId'),
    CbtesAsoc: entries(child(result, 'CbtesAsoc'), 'CbteAsoc').map((item) => ({
      Tipo: integerField(item, 'Tipo'), PtoVta: integerField(item, 'PtoVta'), Nro: integerField(item, 'Nro'),
      Cuit: field(item, 'Cuit'), CbteFch: field(item, 'CbteFch'),
    })),
    Tributos: entries(child(result, 'Tributos'), 'Tributo').map((item) => ({
      ...vatLine(item), Desc: field(item, 'Desc'), Alic: decimalField(item, 'Alic'),
    })),
    Iva: entries(child(result, 'Iva'), 'AlicIva').map(vatLine),
    Opcionales: entries(child(result, 'Opcionales'), 'Opcional').map((item) => ({
      Id: requiredField(item, 'Id'), Valor: requiredField(item, 'Valor'),
    })),
    Resultado, CodAutorizacion, EmisionTipo, FchVto, FchProceso: field(result, 'FchProceso'),
  };
}

export class WsfeClient {
  constructor(
    private readonly config: Pick<ArcaConfig, 'environment' | 'cuit'>,
    private readonly transport: SoapTransport,
    private readonly wsaa: WsaaClient,
    private readonly clock: () => Date,
  ) {}

  private async call(operation: string, content: string, ticket?: AccessTicket, sensitive: readonly string[] = []): Promise<XmlNode> {
    const auth = operation === 'FEDummy' ? undefined : ticket ?? await this.wsaa.loginCms('wsfe');
    if (auth) {
      content = element('Auth', tag('Token', auth.token) + tag('Sign', auth.sign) + tag('Cuit', this.config.cuit)) + content;
      sensitive = [auth.token, auth.sign, ...sensitive];
    }
    const response = await this.transport.call({
      endpoint: ARCA_ENDPOINTS[this.config.environment].wsfe, namespace,
      action: namespace + operation, operation, content, sensitive,
    });
    return requiredChild(response, operation + 'Result');
  }

  async FEDummy() {
    const result = await this.call('FEDummy', '');
    return {
      appServer: requiredField(result, 'AppServer'),
      dbServer: requiredField(result, 'DbServer'),
      authServer: requiredField(result, 'AuthServer'),
    };
  }

  async FECAESolicitar(input: VoucherInput, context: Omit<VoucherValidationContext, 'presentationDate'> = {}, authorizedTicket?: AccessTicket): Promise<AuthorizationResult> {
    const candidate = structuredClone(input);
    validateVoucher(candidate, this.config.cuit, { ...context, presentationDate: presentationDate(this.clock()) });
    const request = serializeVoucher(candidate);
    const ticket = authorizedTicket ?? await this.wsaa.loginCms('wsfe');
    const bankDetails = candidate.Opcionales?.filter(({ Id }) => Id === '2101' || Id === '2102').map(({ Valor }) => Valor);
    try {
      return parseAuthorization(await this.call('FECAESolicitar', request, ticket, bankDetails), candidate, this.config.cuit);
    } catch (error) {
      throw new ArcaEmissionUncertainError(
        { ptoVta: candidate.PtoVta, cbteTipo: candidate.CbteTipo, cbteNro: candidate.CbteNro },
        error instanceof ArcaError ? error : new ArcaProtocolError('FECAESolicitar — respuesta ilegible'),
      );
    }
  }

  async FECompUltimoAutorizado(PtoVta: number, CbteTipo: ArcaVoucherType) {
    validateSeries(PtoVta, CbteTipo);
    const operation = 'FECompUltimoAutorizado';
    const result = await this.call(operation, tag('PtoVta', PtoVta) + tag('CbteTipo', CbteTipo));
    assertResultFields(result, ['PtoVta', 'CbteTipo', 'CbteNro', 'Errors', 'Events']);
    const messages = diagnostics(result);
    checkErrors(operation, messages);
    assertSeries(result, PtoVta, CbteTipo);
    const CbteNro = integerField(result, 'CbteNro');
    if (CbteNro > 99999999) throw new ArcaProtocolError('Numeración fuera del rango de WSFEv1');
    return { PtoVta, CbteTipo, CbteNro, ...messages };
  }

  async FECompConsultar(reference: VoucherReference): Promise<ArcaDiagnostics & (
    { status: 'found'; voucher: ConsultedVoucher } | { status: 'not-found' }
  )> {
    const { PtoVta, CbteTipo, CbteNro } = reference;
    validateSeries(PtoVta, CbteTipo);
    validateInteger(CbteNro, 99999999, 'CbteNro');
    const operation = 'FECompConsultar';
    const request = element('FeCompConsReq', tag('CbteTipo', CbteTipo) + tag('CbteNro', CbteNro) + tag('PtoVta', PtoVta));
    const result = await this.call(operation, request);
    assertResultFields(result, ['ResultGet', 'Errors', 'Events']);
    const detail = child(result, 'ResultGet');
    const messages = diagnostics(result, detail);
    if ((!detail || (!detail.children.length && !detail.text.trim())) &&
        messages.errors.length === 1 && messages.errors[0].code === '602') {
      const diagnostic = requiredChild(requiredChild(result, 'Errors'), 'Err');
      assertResultFields(diagnostic, ['Code', 'Msg']);
      requiredField(diagnostic, 'Msg');
      return { status: 'not-found', ...messages };
    }
    checkErrors(operation, messages);
    return {
      status: 'found', voucher: parseConsulted(requiredChild(result, 'ResultGet'), { PtoVta, CbteTipo, CbteNro }), ...messages,
    };
  }

  async FEParamGetPtosVenta() {
    const operation = 'FEParamGetPtosVenta';
    const result = await this.call(operation, '');
    const messages = diagnostics(result);
    checkErrors(operation, messages);
    return {
      points: entries(requiredChild(result, 'ResultGet'), 'PtoVenta').map((item) => {
        const blocked = requiredField(item, 'Bloqueado');
        if (blocked !== 'S' && blocked !== 'N') throw new ArcaProtocolError('Bloqueado inválido para el punto de venta');
        // ARCA puede informar el texto «NULL» en un punto de venta sin baja.
        const deactivatedOn = field(item, 'FchBaja');
        return {
          number: integerField(item, 'Nro'), emissionType: requiredField(item, 'EmisionTipo'),
          blocked: blocked === 'S', deactivatedOn: deactivatedOn?.toUpperCase() === 'NULL' ? undefined : deactivatedOn,
        };
      }),
      ...messages,
    };
  }

  async FEParamGetCotizacion(MonId: string, FchCotiz?: string) {
    assertValid(typeof MonId === 'string' && /^[A-Z0-9]{3}$/.test(MonId), 'MonId', 'debe ser un código de moneda de tres caracteres');
    assertValid(FchCotiz === undefined || isCalendarDate(FchCotiz, 'compact'), 'FchCotiz', 'fecha inválida (yyyyMMdd)');
    const operation = 'FEParamGetCotizacion';
    const result = await this.call(operation, tag('MonId', MonId) + tag('FchCotiz', FchCotiz));
    const messages = diagnostics(result);
    checkErrors(operation, messages);
    const rate = requiredChild(result, 'ResultGet');
    const currency = requiredField(rate, 'MonId');
    const value = decimalField(rate, 'MonCotiz');
    if (currency !== MonId || Number(value) <= 0) throw new ArcaProtocolError('La cotización devuelta no corresponde a la moneda solicitada');
    return { currency, rate: value, quotedOn: responseDate(rate, 'FchCotiz'), ...messages };
  }

  /** Catálogo de tributos (Id 7 = percepción de IIBB, 99 = otros). Sólo consulta. */
  async FEParamGetTiposTributos(): Promise<ArcaDiagnostics & { tributes: TributeType[] }> {
    const operation = 'FEParamGetTiposTributos';
    const result = await this.call(operation, '');
    const messages = diagnostics(result);
    checkErrors(operation, messages);
    return {
      tributes: entries(requiredChild(result, 'ResultGet'), 'TributoTipo').map((item) => ({
        id: integerField(item, 'Id'), description: requiredField(item, 'Desc'),
        validFrom: field(item, 'FchDesde'), validTo: field(item, 'FchHasta'),
      })),
      ...messages,
    };
  }

  async FEParamGetCondicionIvaReceptor(ClaseCmp?: ReceiverVatVoucherClass) {
    assertValid(ClaseCmp === undefined || ['A', 'ALEY', 'B', 'C', '49'].includes(ClaseCmp), 'ClaseCmp', 'clase inválida');
    const operation = 'FEParamGetCondicionIvaReceptor';
    const result = await this.call(operation, tag('ClaseCmp', ClaseCmp));
    const messages = diagnostics(result);
    checkErrors(operation, messages);
    return {
      conditions: entries(requiredChild(result, 'ResultGet'), 'CondicionIvaReceptor').map((item) => ({
        id: integerField(item, 'Id'), description: requiredField(item, 'Desc'), voucherClasses: requiredField(item, 'Cmp_Clase'),
      })),
      ...messages,
    };
  }
}
