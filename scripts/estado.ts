// Verifica que este equipo llegue a los servicios de ARCA. Usa FEDummy: no necesita
// certificado, no pide tickets y no emite nada. Corrélo también desde tu hosting.
import { ARCA_ENDPOINTS, type ArcaFetch } from '../src/arca/config';
import { arcaFetch } from '../src/arca/fetch';
import { SoapTransport } from '../src/arca/soap';
import { requiredChild, requiredField } from '../src/arca/xml';

const namespace = 'http://ar.gov.afip.dif.FEV1/';

async function check(name: string, endpoint: string, fetcher: ArcaFetch) {
  try {
    const response = await new SoapTransport(fetcher, 15_000).call({
      endpoint, namespace, action: `${namespace}FEDummy`, operation: 'FEDummy', content: '',
    });
    const result = requiredChild(response, 'FEDummyResult');
    const states = ['AppServer', 'DbServer', 'AuthServer'].map((key) => [key, requiredField(result, key)]);
    console.log(name, states.map((state) => state.join('=')).join(' '));
    return states.every(([, value]) => value === 'OK');
  } catch (error) {
    console.log(name, 'FALLA:', error instanceof Error ? error.message : error);
    return false;
  }
}

const results = [
  await check('homologación', ARCA_ENDPOINTS.homologacion.wsfe, arcaFetch),
  await check('producción', ARCA_ENDPOINTS.produccion.wsfe, arcaFetch),
];
// Informativo: muestra si a este equipo le hace falta arcaFetch para producción.
await check('producción con fetch común', ARCA_ENDPOINTS.produccion.wsfe, fetch);
if (results.includes(false)) process.exitCode = 1;
