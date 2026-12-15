export type ArcaEnvironment = 'homologacion' | 'produccion';
export type ArcaService = 'wsfe' | 'wsfecred' | 'ws_sr_constancia_inscripcion';
export type ArcaFetch = typeof fetch;

export const ARCA_ENDPOINTS = {
  homologacion: {
    padron: 'https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5',
    wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx',
    wsfecred: 'https://fwshomo.afip.gov.ar/wsfecred/FECredService',
  },
  produccion: {
    padron: 'https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5',
    wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms',
    wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx',
    wsfecred: 'https://serviciosjava.afip.gob.ar/wsfecred/FECredService',
  },
} as const;

export interface ArcaConfig {
  environment: ArcaEnvironment;
  cuit: string;
  certificatePem: string;
  privateKeyPem: string;
  timeoutMs?: number;
}
