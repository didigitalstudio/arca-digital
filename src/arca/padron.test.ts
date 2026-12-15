import { describe, expect, it, vi } from "vitest";
import { PadronClient } from "./padron";
import { SoapTransport } from "./soap";
import { ArcaProtocolError } from "./errors";

const cuit = "30999999995";
const issuer = "30000000007";
const envelope = (body: string) => `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`;
const response = (body: string) => envelope(`<a5:getPersona_v2Response xmlns:a5="http://a5.soap.ws.server.puc.sr/">
  <personaReturn>${body}</personaReturn></a5:getPersona_v2Response>`);
const datos = `<datosGenerales><idPersona>${cuit}</idPersona><tipoPersona>JURIDICA</tipoPersona>
  <estadoClave>ACTIVO</estadoClave><razonSocial>RECEPTOR DE PRUEBA</razonSocial>
  <domicilioFiscal><direccion>Calle Falsa 123</direccion><localidad>Ciudad</localidad>
  <descripcionProvincia>PROVINCIA</descripcionProvincia><codPostal>1000</codPostal></domicilioFiscal>
  <caracterizacion><idCaracterizacion>639</idCaracterizacion><fechaSolicitud>20260211</fechaSolicitud></caracterizacion>
</datosGenerales>`;
const tax = (id: number, status = "AC") => `<impuesto><idImpuesto>${id}</idImpuesto><estadoImpuesto>${status}</estadoImpuesto></impuesto>`;

function simulated(xml: string, status = 200) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(xml, { status }));
  const loginCms = vi.fn().mockResolvedValue({ token: "TOKEN", sign: "FIRMA" });
  const client = new PadronClient({ environment: "homologacion", cuit: issuer }, new SoapTransport(fetcher, 2000), { loginCms });
  return { client, fetcher, loginCms };
}

describe("padrón de ARCA por SOAP", () => {
  it("consulta el método v2 con el servicio WSAA y el CUIT representado y propone responsable inscripto", async () => {
    const { client, fetcher, loginCms } = simulated(response(`${datos}<datosRegimenGeneral>${tax(30)}${tax(32, "BA")}</datosRegimenGeneral>`));
    await expect(client.getPersona(cuit)).resolves.toEqual({
      cuit, personType: "JURIDICA", name: "RECEPTOR DE PRUEBA", keyStatus: "ACTIVO",
      taxAddress: { address: "Calle Falsa 123", city: "Ciudad", province: "PROVINCIA", postalCode: "1000" },
      activeTaxes: [30], proposedVatConditionId: 1, errorConstancia: null, isEstate: false,
    });
    expect(loginCms).toHaveBeenCalledWith("ws_sr_constancia_inscripcion");
    expect(fetcher).toHaveBeenCalledWith("https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5", expect.objectContaining({
      body: expect.stringContaining(`<cuitRepresentada>${issuer}</cuitRepresentada><idPersona>${cuit}</idPersona>`),
    }));
  });

  it("no toma como activo un impuesto sin estado y avisa si es una sucesión", async () => {
    const general = datos.replace("<estadoClave>", "<esSucesion>SI</esSucesion><estadoClave>");
    const { client } = simulated(response(`${general}<datosRegimenGeneral><impuesto><idImpuesto>30</idImpuesto></impuesto></datosRegimenGeneral>`));
    await expect(client.getPersona(cuit)).resolves.toMatchObject({ activeTaxes: [], proposedVatConditionId: null, isEstate: true });
  });

  it("propone monotributo a partir de los datos del régimen", async () => {
    const { client } = simulated(response(`${datos}<datosMonotributo><categoriaMonotributo><idImpuesto>20</idImpuesto></categoriaMonotributo></datosMonotributo>`));
    await expect(client.getPersona(cuit)).resolves.toMatchObject({ activeTaxes: [20], proposedVatConditionId: 6 });
  });

  it("propone IVA exento y conserva el nombre de una persona física", async () => {
    const general = datos.replace("JURIDICA", "FISICA").replace("<razonSocial>RECEPTOR DE PRUEBA</razonSocial>", "<apellido>Pérez</apellido><nombre>María</nombre>");
    const { client } = simulated(response(`${general}<datosRegimenGeneral>${tax(32)}</datosRegimenGeneral>`));
    await expect(client.getPersona(cuit)).resolves.toMatchObject({ personType: "FISICA", name: "Pérez María", activeTaxes: [32], proposedVatConditionId: 4 });
  });

  it("expone errorConstancia sin proponer IVA", async () => {
    const { client } = simulated(response(`<errorConstancia><idPersona>${cuit}</idPersona><error>Clave limitada</error></errorConstancia>`));
    await expect(client.getPersona(cuit)).resolves.toMatchObject({ cuit, name: null, errorConstancia: "Clave limitada", proposedVatConditionId: null });
  });

  it("conserva el nombre de una persona con CUIL y sin CUIT", async () => {
    const { client } = simulated(response(`<errorConstancia><apellido>Pérez</apellido><nombre>María</nombre><idPersona>${cuit}</idPersona><error>La clave ingresada no es una CUIT</error></errorConstancia>`));
    await expect(client.getPersona(cuit)).resolves.toMatchObject({
      name: "Pérez María", errorConstancia: "La clave ingresada no es una CUIT", proposedVatConditionId: null,
    });
  });

  it("normaliza el CUIT inexistente devuelto como SOAP Fault", async () => {
    const { client } = simulated(envelope("<soap:Fault><faultcode>soap:Server</faultcode><faultstring>No existe persona con ese Id</faultstring></soap:Fault>"), 500);
    await expect(client.getPersona(cuit)).resolves.toMatchObject({ cuit, errorConstancia: "ARCA no encontró el CUIT consultado.", proposedVatConditionId: null });
  });

  it("rechaza respuestas de otro CUIT", async () => {
    const { client } = simulated(response(datos.replace(cuit, issuer)));
    await expect(client.getPersona(cuit)).rejects.toBeInstanceOf(ArcaProtocolError);
  });
});
