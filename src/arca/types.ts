import type { ArcaMessage } from './errors';

/** 1/2/3 = Factura/ND/NC A · 6/7/8 = B · 201/202/203 = FCE MiPyME A. */
export type ArcaVoucherType = 1 | 2 | 3 | 6 | 7 | 8 | 201 | 202 | 203;
/**
 * 80 = CUIT. Solo en B: 86 = CUIL · 87 = CDI · 91 = cédula extranjera · 94 = pasaporte ·
 * 96 = DNI · 99 = consumidor final sin identificar.
 */
export type ArcaDocType = 80 | 86 | 87 | 91 | 94 | 96 | 99;
export type ReceiverVatVoucherClass = 'A' | 'ALEY' | 'B' | 'C' | '49';
export type ArcaMoney = 'PES' | 'DOL';
export type YesNo = 'S' | 'N';
export type Decimal = number | string;

export interface AssociatedVoucher {
  Tipo: number;
  PtoVta: number;
  Nro: number;
  Cuit?: string;
  CbteFch?: string;
}

export interface FceAssociatedVoucher extends AssociatedVoucher {
  Cuit: string;
  CbteFch: string;
}

export interface VatLine {
  Id: number;
  BaseImp: Decimal;
  Importe: Decimal;
}

export interface TaxLine extends VatLine {
  Desc?: string;
  Alic: Decimal;
}

export type CommercialReference = { Id: '23'; Valor: string };
export type FceInvoiceOptional =
  | CommercialReference
  | { Id: '2101' | '2102'; Valor: string }
  | { Id: '27'; Valor: 'SCA' | 'ADC' };
export type FceNoteOptional = CommercialReference | { Id: '22'; Valor: YesNo };
export type VoucherOptional = FceInvoiceOptional | FceNoteOptional;

export interface VoucherReference {
  PtoVta: number;
  CbteTipo: ArcaVoucherType;
  CbteNro: number;
}

interface VoucherInputFields {
  PtoVta: number;
  CbteNro: number;
  Concepto: 1 | 2 | 3;
  DocTipo: ArcaDocType;
  DocNro: string;
  CbteFch: string;
  ImpTotal: Decimal;
  ImpTotConc: Decimal;
  ImpNeto: Decimal;
  ImpOpEx: Decimal;
  ImpTrib: Decimal;
  ImpIVA: Decimal;
  FchServDesde?: string;
  FchServHasta?: string;
  FchVtoPago?: string;
  CondicionIVAReceptorId: number;
  Tributos?: readonly TaxLine[];
  Iva?: readonly VatLine[];
}

type VoucherCurrency =
  | { MonId: 'PES'; MonCotiz: Decimal; CanMisMonExt?: 'N' }
  // ARCA permite omitir la cotización con CanMisMonExt = S. Acá es obligatoria: la piden el PDF y el QR.
  | { MonId: 'DOL'; MonCotiz: Decimal; CanMisMonExt: YesNo };

export type VoucherInput = VoucherInputFields & VoucherCurrency & (
  | { CbteTipo: 1 | 6; CbtesAsoc?: readonly AssociatedVoucher[]; Opcionales?: readonly CommercialReference[] }
  | { CbteTipo: 2 | 3 | 7 | 8; CbtesAsoc: readonly AssociatedVoucher[]; Opcionales?: readonly CommercialReference[] }
  | { CbteTipo: 201; FchVtoPago: string; CbtesAsoc?: readonly AssociatedVoucher[]; Opcionales: readonly FceInvoiceOptional[] }
  | { CbteTipo: 202 | 203; CbtesAsoc: readonly FceAssociatedVoucher[]; Opcionales: readonly FceNoteOptional[] }
);

export interface TributeType {
  id: number;
  description: string;
  validFrom?: string;
  validTo?: string;
}

export interface ArcaDiagnostics {
  errors: ArcaMessage[];
  observations: ArcaMessage[];
  events: ArcaMessage[];
}

export type AuthorizationResult = ArcaDiagnostics & VoucherReference & (
  | { status: 'authorized'; cae: string; caeExpiresOn: string }
  | { status: 'rejected' }
);

export interface ConsultedVoucher {
  PtoVta: number;
  CbteTipo: ArcaVoucherType;
  CbteDesde: number;
  CbteHasta: number;
  Concepto: number;
  DocTipo: number;
  DocNro: string;
  CbteFch: string;
  ImpTotal: string;
  ImpTotConc: string;
  ImpNeto: string;
  ImpOpEx: string;
  ImpTrib: string;
  ImpIVA: string;
  FchServDesde?: string;
  FchServHasta?: string;
  FchVtoPago?: string;
  MonId: string;
  MonCotiz?: string;
  CanMisMonExt?: string;
  CondicionIVAReceptorId?: number;
  CbtesAsoc: AssociatedVoucher[];
  Tributos: TaxLine[];
  Iva: VatLine[];
  Opcionales: { Id: string; Valor: string }[];
  Resultado: string;
  CodAutorizacion: string;
  EmisionTipo: 'CAE' | 'CAEA';
  FchVto: string;
  FchProceso?: string;
}
