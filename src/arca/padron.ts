import { ARCA_ENDPOINTS, type ArcaConfig } from "./config";
import { ArcaProtocolError, ArcaSoapError } from "./errors";
import type { SoapTransport } from "./soap";
import { validateCuit, RECEIVER_VAT_BY_CLASS } from "./validation";
import type { WsaaClient } from "./wsaa";
import { child, field, integerField, requiredChild, requiredField, tag, type XmlNode } from "./xml";

const NAMESPACE = "http://a5.soap.ws.server.puc.sr/";
const SERVICE = "ws_sr_constancia_inscripcion";
const VAT_BY_TAX = { 30: 1, 32: 4, 20: 6 } as const satisfies Record<number, (typeof RECEIVER_VAT_BY_CLASS)["A" | "B"][number]>;
type PadronTax = keyof typeof VAT_BY_TAX;

export type PadronPerson = {
  cuit: string;
  personType: "FISICA" | "JURIDICA" | null;
  name: string | null;
  taxAddress: { address: string | null; city: string | null; province: string | null; postalCode: string | null } | null;
  keyStatus: "ACTIVO" | "INACTIVO" | null;
  activeTaxes: PadronTax[];
  proposedVatConditionId: (typeof VAT_BY_TAX)[PadronTax] | null;
  errorConstancia: string | null;
  /** Sucesión indivisa: la constancia lleva «Corresponde a persona física fallecida». */
  isEstate: boolean;
};

const fullName = (node: XmlNode | undefined) =>
  [field(node, "apellido"), field(node, "nombre")].filter(Boolean).join(" ") || null;

const emptyPerson = (cuit: string, errorConstancia: string, name: string | null = null): PadronPerson => ({
  cuit, personType: null, name, taxAddress: null, keyStatus: null,
  activeTaxes: [], proposedVatConditionId: null, errorConstancia, isEstate: false,
});

function readPerson(response: XmlNode, cuit: string): PadronPerson {
  const result = requiredChild(response, "personaReturn");
  const general = child(result, "datosGenerales");
  const error = child(result, "errorConstancia");
  if (!general && !error) throw new ArcaProtocolError("El padrón no informó datos ni un error de constancia.");
  for (const section of [general, error]) {
    const returnedId = field(section, "idPersona");
    if (returnedId !== undefined && returnedId !== cuit) {
      throw new ArcaProtocolError("El CUIT devuelto por el padrón difiere del consultado.");
    }
  }
  const errorConstancia = error
    ? error.children.filter((node) => node.name === "error" && !node.children.length).map((node) => node.text.trim()).filter(Boolean).join(" · ")
      || "ARCA no emitió la constancia."
    : null;
  // Una persona con CUIL y sin CUIT llega como error de constancia, con su nombre.
  if (!general) return emptyPerson(cuit, errorConstancia!, fullName(error));
  if (requiredField(general, "idPersona") !== cuit) throw new ArcaProtocolError("CUIT inesperado en el padrón.");
  const personType = field(general, "tipoPersona");
  const keyStatus = field(general, "estadoClave");
  if ((personType !== undefined && personType !== "FISICA" && personType !== "JURIDICA") ||
      (keyStatus !== undefined && keyStatus !== "ACTIVO" && keyStatus !== "INACTIVO")) {
    throw new ArcaProtocolError("Tipo de persona o estado de clave inválido en el padrón.");
  }
  const fiscal = child(general, "domicilioFiscal");
  const mono = child(result, "datosMonotributo");
  const regimen = child(result, "datosRegimenGeneral");
  const active = new Set<PadronTax>();
  let hasMonoTax = false;
  for (const tax of [...(regimen?.children ?? []), ...(mono?.children ?? [])].filter((node) => node.name === "impuesto")) {
    const id = integerField(tax, "idImpuesto");
    const state = field(tax, "estadoImpuesto"); // Sin estado no se sabe: no cuenta como activo.
    if (id === 20) hasMonoTax = true;
    if ((id === 30 || id === 32 || id === 20) && state === "AC") active.add(id);
  }
  if (!hasMonoTax && mono && !child(result, "errorMonotributo")) {
    const category = child(mono, "categoriaMonotributo");
    if (field(category, "idImpuesto") === "20") active.add(20);
  }
  const activeTaxes = [...active].sort((a, b) => a - b);
  const [taxId] = activeTaxes;
  return {
    cuit, personType: personType ?? null, keyStatus: keyStatus ?? null,
    name: field(general, "razonSocial") ?? fullName(general),
    taxAddress: fiscal ? {
      address: field(fiscal, "direccion") ?? null, city: field(fiscal, "localidad") ?? null,
      province: field(fiscal, "descripcionProvincia") ?? null, postalCode: field(fiscal, "codPostal") ?? null,
    } : null,
    activeTaxes, errorConstancia, isEstate: field(general, "esSucesion")?.toUpperCase() === "SI" || field(general, "esSucesion")?.toUpperCase() === "S",
    proposedVatConditionId: keyStatus === "ACTIVO" && !errorConstancia && activeTaxes.length === 1 ? VAT_BY_TAX[taxId] : null,
  };
}

export class PadronClient {
  constructor(
    private readonly config: Pick<ArcaConfig, "environment" | "cuit">,
    private readonly transport: SoapTransport,
    private readonly wsaa: Pick<WsaaClient, "loginCms">,
  ) {}

  async checkConnection(): Promise<boolean> {
    await this.wsaa.loginCms(SERVICE);
    const response = await this.transport.call({
      endpoint: ARCA_ENDPOINTS[this.config.environment].padron, namespace: NAMESPACE,
      action: "", operation: "dummy", unqualifiedChildren: true, content: "",
    });
    const statuses = requiredChild(response, "return");
    return ["appserver", "authserver", "dbserver"].every((key) => requiredField(statuses, key) === "OK");
  }

  async getPersona(cuit: string): Promise<PadronPerson> {
    validateCuit(cuit, "idPersona");
    const { token, sign } = await this.wsaa.loginCms(SERVICE);
    const operation = "getPersona_v2";
    try {
      const response = await this.transport.call({
        endpoint: ARCA_ENDPOINTS[this.config.environment].padron, namespace: NAMESPACE,
        action: "", operation, unqualifiedChildren: true, sensitive: [token, sign],
        content: tag("token", token) + tag("sign", sign) + tag("cuitRepresentada", this.config.cuit) + tag("idPersona", cuit),
      });
      return readPerson(response, cuit);
    } catch (error) {
      if (error instanceof ArcaSoapError && /no existe persona|(?:cuit|id\s*persona)\s+(?:inexistente|no (?:existe|encontrad[oa]))/i.test(error.faultMessage)) {
        return emptyPerson(cuit, "ARCA no encontró el CUIT consultado.");
      }
      throw error;
    }
  }
}
