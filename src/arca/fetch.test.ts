import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("node:https", () => ({ request, default: { request } }));

import { ARCA_ENDPOINTS } from "./config";
import { arcaFetch } from "./fetch";

const init = { method: "POST", headers: { SOAPAction: '"prueba"' }, body: "<á/>" };
const native = vi.fn<typeof fetch>();

function respond(statusCode: number, body: string) {
  request.mockImplementation((_url, _options, onResponse) => Object.assign(new EventEmitter(), {
    end: () => onResponse(Object.assign(Readable.from([Buffer.from(body)]), { statusCode })),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", native);
});
afterEach(() => vi.unstubAllGlobals());

it("consulta WSFE de producción sin DHE y con el certificado validado", async () => {
  respond(200, "<ok/>");
  const response = await arcaFetch(ARCA_ENDPOINTS.produccion.wsfe, init);
  await expect(response.text()).resolves.toBe("<ok/>");
  const options = request.mock.calls[0][1];
  expect(options).toMatchObject({ method: "POST", headers: { soapaction: '"prueba"', "content-length": 5 } });
  expect(options.ciphers).toMatch(/:!DHE$/);
  expect(options.ciphers).not.toContain("SECLEVEL");
  expect(options).not.toHaveProperty("rejectUnauthorized");
  expect(request).toHaveBeenCalledTimes(1);
  expect(native).not.toHaveBeenCalled();
});

it("conserva los errores HTTP y rechaza redirecciones y fallas de red", async () => {
  respond(500, "<falla/>");
  await expect(arcaFetch(ARCA_ENDPOINTS.produccion.wsfe, init)).resolves.toMatchObject({ status: 500 });
  respond(302, "");
  await expect(arcaFetch(ARCA_ENDPOINTS.produccion.wsfe, init)).rejects.toThrow("302");
  request.mockImplementation(() => {
    const req = Object.assign(new EventEmitter(), { end: () => req.emit("error", new Error("sin red")) });
    return req;
  });
  await expect(arcaFetch(ARCA_ENDPOINTS.produccion.wsfe, init)).rejects.toThrow("sin red");
});

it("usa fetch para los demás servicios", async () => {
  native.mockResolvedValue(new Response("ok"));
  for (const url of [...Object.values(ARCA_ENDPOINTS.homologacion), ARCA_ENDPOINTS.produccion.wsaa,
    ARCA_ENDPOINTS.produccion.wsfecred, ARCA_ENDPOINTS.produccion.padron]) await arcaFetch(url, init);
  expect(native).toHaveBeenCalledTimes(7);
  expect(request).not.toHaveBeenCalled();
});
