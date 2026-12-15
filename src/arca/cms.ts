import { fromBER, Integer, Null, ObjectIdentifier, OctetString, Sequence } from 'asn1js';
import {
  Attribute, Certificate, ContentInfo, CryptoEngine, EncapsulatedContentInfo, IssuerAndSerialNumber,
  SignedAndUnsignedAttributes, SignedData, SignerInfo,
} from 'pkijs';
import { base64 } from './base64';
import { ArcaValidationError } from './errors';

const dataOid = '1.2.840.113549.1.7.1';
const signedDataOid = '1.2.840.113549.1.7.2';
const rsaOid = '1.2.840.113549.1.1.1';
const rsaSha256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

function pemBytes(pem: string, label: string): Uint8Array<ArrayBuffer> {
  const pattern = new RegExp(`^-----BEGIN ${label}-----\\s+([A-Za-z0-9+/=\\s]+)-----END ${label}-----$`);
  const match = pem.trim().match(pattern);
  if (!match) throw new Error('PEM inválido');
  return Uint8Array.from(atob(match[1].replace(/\s/g, '')), (char) => char.charCodeAt(0));
}

export async function prepareSigner(certificatePem: string, privateKeyPem: string) {
  try {
    const certificateDer = pemBytes(certificatePem, 'CERTIFICATE');
    const decoded = fromBER(certificateDer);
    if (decoded.offset !== certificateDer.length) throw new Error('Certificado inválido');
    const certificate = new Certificate({ schema: decoded.result });
    const pkcs8 = privateKeyPem.trimStart().startsWith('-----BEGIN RSA PRIVATE KEY-----')
      ? new Sequence({ value: [
        new Integer({ value: 0 }),
        new Sequence({ value: [new ObjectIdentifier({ value: rsaOid }), new Null()] }),
        new OctetString({ valueHex: pemBytes(privateKeyPem, 'RSA PRIVATE KEY') }),
      ] }).toBER(false)
      : pemBytes(privateKeyPem, 'PRIVATE KEY');
    const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, rsaSha256, false, ['sign']);
    const publicKey = await crypto.subtle.importKey(
      'spki', certificate.subjectPublicKeyInfo.toSchema().toBER(false), rsaSha256, false, ['verify'],
    );
    const proof = new TextEncoder().encode('ARCA WSAA');
    if (!await crypto.subtle.verify(rsaSha256, publicKey, await crypto.subtle.sign(rsaSha256, privateKey, proof), proof)) {
      throw new Error('La clave y el certificado no coinciden');
    }
    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', certificateDer)),
      (byte) => byte.toString(16).padStart(2, '0')).join('');
    const engine = new CryptoEngine({ name: 'WebCrypto', crypto });

    return {
      fingerprint,
      expiresOn: certificate.notAfter.value.toISOString(),
      assertValidAt(now: number): void {
        if (!(certificate.notBefore.value.getTime() <= now && now <= certificate.notAfter.value.getTime())) {
          throw new ArcaValidationError('certificado WSAA', 'está fuera del período de vigencia');
        }
      },
      async sign(tra: string): Promise<string> {
        const content = new TextEncoder().encode(tra);
        const digest = await crypto.subtle.digest('SHA-256', content);
        const encapContentInfo = new EncapsulatedContentInfo({ eContentType: dataOid });
        // Keep a primitive octet string for DER. PKIjs chunks octet strings passed into the constructor.
        encapContentInfo.eContent = new OctetString({ valueHex: content });
        const signed = new SignedData({
          version: 1,
          encapContentInfo,
          certificates: [certificate],
          signerInfos: [new SignerInfo({
            version: 1,
            sid: new IssuerAndSerialNumber({ issuer: certificate.issuer, serialNumber: certificate.serialNumber }),
            signedAttrs: new SignedAndUnsignedAttributes({ type: 0, attributes: [
              new Attribute({ type: '1.2.840.113549.1.9.3', values: [new ObjectIdentifier({ value: dataOid })] }),
              new Attribute({ type: '1.2.840.113549.1.9.4', values: [new OctetString({ valueHex: digest })] }),
            ] }),
          })],
        });
        await signed.sign(privateKey, 0, 'SHA-256', undefined, engine);
        const cms = new ContentInfo({ contentType: signedDataOid, content: signed.toSchema() });
        return base64(new Uint8Array(cms.toSchema().toBER(false)));
      },
    };
  } catch {
    throw new ArcaValidationError('credenciales WSAA', 'se requiere un certificado X.509 y su clave RSA PEM sin cifrar');
  }
}
