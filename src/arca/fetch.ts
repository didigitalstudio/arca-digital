import { request } from "node:https";
import { Readable } from "node:stream";
import { DEFAULT_CIPHERS } from "node:tls";
import { ARCA_ENDPOINTS, type ArcaFetch } from "./config";

const WSFE_HOST = new URL(ARCA_ENDPOINTS.produccion.wsfe).host;

/**
 * El servidor de WSFE de producción negocia DHE con una clave que OpenSSL 3
 * rechaza («dh key too small»), y `fetch` no permite elegir cifrados. Para ese
 * host se usa `https` sin DHE: mantiene el nivel de seguridad y la validación
 * del certificado que trae Node. No reintenta: un envío puede haber llegado.
 */
export const arcaFetch: ArcaFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.host !== WSFE_HOST) return fetch(input, init);
  const outgoing = new Request(input, init);
  const body = Buffer.from(await outgoing.arrayBuffer());
  return new Promise<Response>((resolve, reject) => {
    const req = request(url, {
      agent: false,
      ciphers: `${DEFAULT_CIPHERS}:!DHE`,
      headers: { ...Object.fromEntries(outgoing.headers), "content-length": body.byteLength },
      method: outgoing.method,
      signal: outgoing.signal,
    }, (res) => {
      const status = res.statusCode ?? 0;
      // Misma regla que `redirect: "error"` en el transporte SOAP.
      if (status < 200 || (status >= 300 && status < 400)) {
        res.destroy();
        reject(new Error(`Respuesta HTTP inesperada (${status})`));
        return;
      }
      const empty = status === 204 || status === 205;
      if (empty) res.resume();
      resolve(new Response(empty ? null : Readable.toWeb(res) as ReadableStream<Uint8Array>, { status }));
    });
    req.on("error", reject);
    req.end(body);
  });
};
