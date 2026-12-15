import type { ArcaFetch } from './config';
import { ArcaProtocolError, ArcaSoapError, ArcaTransportError, type ArcaMessage } from './errors';
import { assertNamespace, child, element, field, parseXml, requiredField, type XmlNode } from './xml';

const soapNamespace = 'http://schemas.xmlsoap.org/soap/envelope/';
const soap12Namespace = 'http://www.w3.org/2003/05/soap-envelope';
const maxResponseBytes = 1024 * 1024;

async function responseText(response: Response, signal: AbortSignal): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  let bytes = 0;
  let xml = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return xml + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new ArcaProtocolError('La respuesta de ARCA supera 1 MiB');
      xml += decoder.decode(value, { stream: true });
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function omitSensitive(text: string, sensitive: readonly string[]): string {
  for (const value of sensitive) {
    if (value) text = text.replaceAll(value, '[omitido]');
  }
  return text;
}

function omitSensitiveDiagnostics(node: XmlNode, sensitive: readonly string[]): void {
  if (['Code', 'Msg', 'codigo', 'descripcion', 'error', 'mensaje'].includes(node.name)) node.text = omitSensitive(node.text, sensitive);
  for (const nested of node.children) omitSensitiveDiagnostics(nested, sensitive);
}

export class SoapTransport {
  constructor(private readonly fetcher: ArcaFetch, private readonly timeoutMs: number) {}

  async call(request: {
    endpoint: string;
    namespace: string;
    action: string;
    operation: string;
    requestName?: string;
    unqualifiedChildren?: boolean;
    content: string;
    sensitive?: readonly string[];
  }): Promise<XmlNode> {
    const { endpoint, namespace, action, operation, requestName = operation, content, sensitive = [] } = request;
    const operationXml = request.unqualifiedChildren
      ? `<ws:${requestName} xmlns:ws="${namespace}">${content}</ws:${requestName}>`
      : element(requestName, content, namespace);
    const body = '<?xml version="1.0" encoding="UTF-8"?>' +
      `<soap:Envelope xmlns:soap="${soapNamespace}">` +
      element('soap:Body', operationXml) + '</soap:Envelope>';
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new ArcaTransportError(operation, 'timeout'));
        controller.abort();
      }, this.timeoutMs);
    });

    try {
      const { response, xml } = await Promise.race([timeout, (async () => {
        try {
          const response = await this.fetcher(endpoint, {
            method: 'POST', headers: { 'Content-Type': 'text/xml; charset=UTF-8', SOAPAction: `"${action}"` },
            body, signal: controller.signal, redirect: 'error',
          });
          return { response, xml: await responseText(response, controller.signal) };
        } catch (error) {
          if (error instanceof ArcaProtocolError) throw error;
          throw new ArcaTransportError(operation, 'network');
        }
      })()]);

      let envelope: XmlNode;
      try {
        envelope = parseXml(xml);
      } catch (error) {
        if (!response.ok) throw new ArcaTransportError(operation, 'http', response.status);
        throw error;
      }
      const bodyNode = child(envelope, 'Body');
      if (envelope.name === 'Envelope' && bodyNode?.namespace === envelope.namespace && bodyNode.children.length === 1 &&
          (envelope.namespace === soapNamespace || envelope.namespace === soap12Namespace)) {
        const fault = child(bodyNode, 'Fault');
        if (fault?.namespace === envelope.namespace) {
          throw new ArcaSoapError(
            operation,
            omitSensitive(field(fault, 'faultcode') ?? field(child(fault, 'Code'), 'Value') ?? 'Fault', sensitive),
            omitSensitive(field(fault, 'faultstring') ?? field(child(fault, 'Reason'), 'Text') ?? 'Error SOAP', sensitive),
          );
        }
        const result = child(bodyNode, operation + 'Response');
        if (response.ok && result?.namespace === namespace) {
          for (const nested of result.children) assertNamespace(nested, request.unqualifiedChildren ? '' : namespace);
          if (sensitive.length) omitSensitiveDiagnostics(result, sensitive);
          return result;
        }
      }
      if (!response.ok) throw new ArcaTransportError(operation, 'http', response.status);
      throw new ArcaProtocolError(`${operation} — envoltura SOAP o respuesta inesperada`);
    } finally {
      clearTimeout(timer);
    }
  }
}

export function readMessages(
  node: XmlNode,
  group: string,
  entry: string,
  codeField = 'Code',
  messageField = 'Msg',
): ArcaMessage[] {
  const container = child(node, group);
  if (!container) return [];
  if (container.text.trim() || container.children.some((item) => item.name !== entry)) {
    throw new ArcaProtocolError('Formato inesperado del diagnóstico de ARCA');
  }
  return container.children.map((item) => ({
    code: requiredField(item, codeField),
    message: field(item, messageField) ?? '',
  }));
}
