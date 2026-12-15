import { inspect } from 'node:util';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { Integer, OctetString, Utf8String } from 'asn1js';
import { AttributeTypeAndValue, Certificate, ContentInfo, CryptoEngine, SignedData } from 'pkijs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ArcaTicketAlreadyIssuedError, createArcaClient, type AccessTicket, type ArcaConfig, type TicketStore } from './index';
import { ARCA_ENDPOINTS } from './config';
import { buildTra } from './wsaa';
import { tag } from './xml';

const now = new Date('2027-01-05T12:00:00Z');
const issuer = '30000000000';
const soapNs = 'http://schemas.xmlsoap.org/soap/envelope/';
const wsaaNs = 'http://wsaa.view.sua.dvadac.desein.afip.gov';
const ticket: AccessTicket = {
  token: 'token sintético <&>', sign: 'firma-sintetica',
  generationTime: now.toISOString(), expirationTime: '2027-01-06T00:00:00Z',
};

let certificatePem: string;
let privateKeyPem: string;
let privateKeyPkcs1: string;

async function generateCredentials() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  privateKeyPkcs1 = privateKey.export({ format: 'pem', type: 'pkcs1' }).toString();
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(privateKey.export({ format: 'der', type: 'pkcs8' })),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const certificate = new Certificate({ version: 2, serialNumber: new Integer({ value: 1 }) });
  const commonName = new AttributeTypeAndValue({ type: '2.5.4.3', value: new Utf8String({ value: 'Certificado sintético' }) });
  certificate.issuer.typesAndValues.push(commonName);
  certificate.subject.typesAndValues.push(commonName);
  certificate.notBefore.value = new Date('2026-01-01T00:00:00Z');
  certificate.notAfter.value = new Date('2028-01-01T00:00:00Z');
  const webPublicKey = await crypto.subtle.importKey('spki', Uint8Array.from(publicKey.export({ format: 'der', type: 'spki' })),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['verify']);
  await certificate.subjectPublicKeyInfo.importKey(webPublicKey);
  await certificate.sign(key, 'SHA-256', new CryptoEngine({ crypto }));
  const der = Buffer.from(certificate.toSchema().toBER(false)).toString('base64');
  certificatePem = `-----BEGIN CERTIFICATE-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
}

const envelope = (content: string) => `<s:Envelope xmlns:s="${soapNs}"><s:Body>${content}</s:Body></s:Envelope>`;
function loginResponse(cdata = false, data = ticket) {
  const ta = '<?xml version="1.0"?><loginTicketResponse version="1.0"><header>' +
    tag('generationTime', data.generationTime) + tag('expirationTime', data.expirationTime) +
    '</header><credentials>' + tag('token', data.token) + tag('sign', data.sign) + '</credentials></loginTicketResponse>';
  const payload = cdata ? `<loginCmsReturn><![CDATA[${ta}]]></loginCmsReturn>` : tag('loginCmsReturn', ta);
  return new Response(envelope(`<loginCmsResponse xmlns="${wsaaNs}">${payload}</loginCmsResponse>`));
}

function alreadyAuthenticated() {
  return new Response(envelope(
    '<s:Fault><faultcode>ns1:coe.alreadyAuthenticated</faultcode>' +
    '<faultstring>El CEE ya posee un TA válido</faultstring></s:Fault>',
  ), { status: 500 });
}

function store(initial?: AccessTicket) {
  const tickets = new Map<string, AccessTicket>();
  return {
    get: vi.fn(async (key: string) => tickets.get(key) ?? initial),
    put: vi.fn(async (key: string, item: AccessTicket) => { tickets.set(key, item); }),
  } satisfies TicketStore;
}

function client(fetcher: typeof fetch, ticketStore: TicketStore, overrides: Partial<ArcaConfig> = {}, clock = now) {
  return createArcaClient({
    environment: 'homologacion', cuit: issuer, certificatePem, privateKeyPem, ...overrides,
  }, { fetch: fetcher, ticketStore, now: () => clock }).wsaa;
}

beforeAll(generateCredentials);

describe('WSAA', () => {
  it.each(['PKCS#8', 'PKCS#1'])('firma el TRA DER con RSA/SHA-256 y parsea el TA (%s)', async (format) => {
    const repository = store();
    const fetcher = vi.fn<typeof fetch>(async () => loginResponse(format === 'PKCS#1'));
    const wsaa = client(fetcher, repository, format === 'PKCS#1' ? { privateKeyPem: privateKeyPkcs1 } : {});
    expect(await wsaa.loginCms('wsfe')).toEqual(ticket);

    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe(ARCA_ENDPOINTS.homologacion.wsaa);
    expect(new Headers(request?.headers).get('SOAPAction')).toBe('""');
    expect(request?.body).toContain(`<loginCms xmlns="${wsaaNs}">`);
    const encoded = String(request?.body).match(/<in0>([^<]+)<\/in0>/)![1];
    const cms = ContentInfo.fromBER(Uint8Array.from(Buffer.from(encoded, 'base64')));
    expect(cms.contentType).toBe('1.2.840.113549.1.7.2');
    const signed = new SignedData({ schema: cms.content });
    const content = signed.encapContentInfo.eContent as OctetString;
    const tra = new TextDecoder().decode(content.getValue());
    expect(tra).toBe(buildTra('wsfe', now));
    expect(tra).toContain('<uniqueId>1799150400</uniqueId>');
    expect(tra).toContain('<generationTime>2027-01-05T11:50:00.000Z</generationTime>');
    expect(tra).toContain('<expirationTime>2027-01-05T12:10:00.000Z</expirationTime>');
    expect(tra).toContain('<service>wsfe</service>');
    expect(content.idBlock.isConstructed).toBe(false);
    expect(signed.certificates).toHaveLength(1);
    const signer = signed.signerInfos[0];
    expect(signer.digestAlgorithm.algorithmId).toBe('2.16.840.1.101.3.4.2.1');
    const signedAttributes = new Uint8Array(signer.signedAttrs!.encodedValue);
    expect(signedAttributes[0]).toBe(0x31);
    expect(verify('sha256', signedAttributes, certificatePem, Buffer.from(signer.signature.valueBlock.valueHexView))).toBe(true);
    const digestAttribute = signer.signedAttrs!.attributes.find(({ type }) => type === '1.2.840.113549.1.9.4');
    expect(Buffer.from((digestAttribute!.values[0] as OctetString).getValue())).toEqual(createHash('sha256').update(tra).digest());
    expect(repository.put).toHaveBeenCalledWith(expect.stringMatching(/^arca:homologacion:wsfe:[\da-f]{64}$/), ticket);
  });

  it('reusa el TA y agrupa solicitudes concurrentes de un servicio sin compartir tickets con FECred', async () => {
    const repository = store();
    const fetcher = vi.fn<typeof fetch>(async () => loginResponse());
    const wsaa = client(fetcher, repository);
    await Promise.all([wsaa.loginCms('wsfe'), wsaa.loginCms('wsfe'), wsaa.loginCms('wsfecred')]);
    await wsaa.loginCms('wsfe');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(repository.put.mock.calls.map(([key]) => key.split(':')[2]).sort()).toEqual(['wsfe', 'wsfecred']);
  });

  it('relee el TA tras coe.alreadyAuthenticated y acepta un TA vigente dentro del margen', async () => {
    const cached = { ...ticket, expirationTime: '2027-01-05T12:04:00Z' };
    const repository = store(cached);
    const fetcher = vi.fn<typeof fetch>(async () => alreadyAuthenticated());
    await expect(client(fetcher, repository).loginCms('wsfe')).resolves.toEqual(cached);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(repository.get).toHaveBeenCalledTimes(3);
    expect(repository.put).not.toHaveBeenCalled();
  });

  it('distingue ticket otorgado pero no recuperable', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => alreadyAuthenticated());
    const repository = store({ ...ticket, expirationTime: now.toISOString() });
    await expect(client(fetcher, repository).loginCms('wsfe')).rejects.toBeInstanceOf(ArcaTicketAlreadyIssuedError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reusa un TA aún vigente ante una interrupción de transporte al renovar', async () => {
    const cached = { ...ticket, expirationTime: '2027-01-05T12:04:00Z' };
    const fetcher = vi.fn<typeof fetch>(async () => new Response('No disponible', { status: 503 }));
    await expect(client(fetcher, store(cached)).loginCms('wsfe')).resolves.toEqual(cached);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('relee el almacenamiento dentro del bloqueo de renovación compartido', async () => {
    const repository = store();
    let tail = Promise.resolve();
    const withRenewalLock: NonNullable<TicketStore['withRenewalLock']> = (_key, renew) => {
      const pending = tail.then(renew);
      tail = pending.then(() => undefined, () => undefined);
      return pending;
    };
    const fetcher = vi.fn<typeof fetch>(async () => loginResponse());
    const shared = { ...repository, withRenewalLock };
    await Promise.all([client(fetcher, shared).loginCms('wsfe'), client(fetcher, shared).loginCms('wsfe')]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(['2025-12-31T23:59:59Z', '2028-01-01T00:00:01Z'])('rechaza un certificado fuera de vigencia (%s)', async (date) => {
    const fetcher = vi.fn<typeof fetch>(async () => loginResponse());
    await expect(client(fetcher, store(), {}, new Date(date)).loginCms('wsfe')).rejects.toMatchObject({
      name: 'ArcaValidationError', field: 'certificado WSAA',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('no expone la clave privada al serializar o inspeccionar clientes', () => {
    const clients = createArcaClient({
      environment: 'homologacion', cuit: issuer, certificatePem, privateKeyPem,
    }, { ticketStore: store() });
    expect(JSON.stringify(clients).includes('PRIVATE KEY')).toBe(false);
    expect(inspect(clients, { depth: null, showHidden: true }).includes('PRIVATE KEY')).toBe(false);
  });

  it('rechaza una fecha no calendárica de vencimiento del TA', async () => {
    const repository = store();
    const fetcher = vi.fn<typeof fetch>(async () => loginResponse(false, { ...ticket, expirationTime: '2027-02-30T00:00:00Z' }));
    await expect(client(fetcher, repository).loginCms('wsfe')).rejects.toMatchObject({ name: 'ArcaProtocolError' });
    expect(repository.put).not.toHaveBeenCalled();
  });

  it('omite datos del TA si falla el guardado', async () => {
    const repository = store();
    repository.put.mockRejectedValue(new Error(ticket.token));
    const fetcher = vi.fn<typeof fetch>(async () => loginResponse());
    await expect(client(fetcher, repository).loginCms('wsfe')).rejects.toMatchObject({
      name: 'ArcaProtocolError', message: 'WSAA — no se pudo guardar el ticket de acceso',
    });
  });

  it('rechaza un certificado con datos sobrantes y una clave RSA válida de otro certificado', async () => {
    const encoded = certificatePem.split('-----')[2].replace(/\s/g, '');
    const trailingDer = Buffer.concat([Buffer.from(encoded, 'base64'), Buffer.from([0])]).toString('base64');
    const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    const fetcher = vi.fn<typeof fetch>();
    for (const overrides of [
      { certificatePem: `-----BEGIN CERTIFICATE-----\n${trailingDer}\n-----END CERTIFICATE-----` },
      { privateKeyPem: otherKey },
    ]) {
      await expect(client(fetcher, store(), overrides).loginCms('wsfe')).rejects.toMatchObject({
        name: 'ArcaValidationError', field: 'credenciales WSAA',
      });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rechaza claves inválidas antes de la red', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(client(fetcher, store(), { privateKeyPem: 'inválida' }).loginCms('wsfe')).rejects.toMatchObject({
      name: 'ArcaValidationError', field: 'credenciales WSAA',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
