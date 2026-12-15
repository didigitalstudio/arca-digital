import { describe, expect, it } from 'vitest';
import { contradictsVoucher, isClearlyAnotherVoucher, matchesAuthorizedVoucher } from './reconciliation';
import type { ConsultedVoucher, VoucherInput } from './types';

const input: VoucherInput = {
  PtoVta: 3, CbteTipo: 1, CbteNro: 124, Concepto: 1, DocTipo: 80, DocNro: '30999999995', CbteFch: '20261215',
  ImpTotal: '121.00', ImpTotConc: 0, ImpNeto: '100.00', ImpOpEx: 0, ImpTrib: 0, ImpIVA: '21.00',
  Iva: [{ Id: 5, BaseImp: '100.00', Importe: '21.00' }], MonId: 'DOL', MonCotiz: '1500.5', CanMisMonExt: 'S', CondicionIVAReceptorId: 1,
};
const { CbteNro, ...shared } = input;
const remote = {
  ...shared, CbteDesde: CbteNro, CbteHasta: CbteNro, Resultado: 'A', EmisionTipo: 'CAE', CodAutorizacion: '70123456789012',
  ImpTotal: '121', ImpTotConc: '0', ImpNeto: '1E+2', ImpOpEx: '0', ImpTrib: '0', ImpIVA: '21', MonCotiz: '1500.500000',
} as unknown as ConsultedVoucher;

describe('conciliación con ARCA', () => {
  it('reconoce el mismo comprobante aunque los decimales vengan escritos de otra forma', () => {
    expect(matchesAuthorizedVoucher(input, remote)).toBe(true);
    expect(isClearlyAnotherVoucher(input, remote)).toBe(false);
  });

  it('en dólares exige que ARCA confirme la cotización', () => {
    expect(matchesAuthorizedVoucher({ ...input, MonCotiz: '1400' } as VoucherInput, remote)).toBe(false);
    expect(matchesAuthorizedVoucher(input, { ...remote, MonCotiz: undefined })).toBe(false);
  });

  it('reconoce el comprobante sin los campos que el manual no incluye en la respuesta', () => {
    const note = { ...input, CbteTipo: 3, CbtesAsoc: [{ Tipo: 1, PtoVta: 3, Nro: 20, Cuit: '30000000007', CbteFch: '20261201' }] } as VoucherInput;
    const answer = { ...remote, CbteTipo: 3, CondicionIVAReceptorId: undefined, CanMisMonExt: undefined, CbtesAsoc: [{ Tipo: 1, PtoVta: 3, Nro: 20 }] } as ConsultedVoucher;
    expect(matchesAuthorizedVoucher(note, answer)).toBe(true);
    const other = { ...answer, CbtesAsoc: [{ Tipo: 1, PtoVta: 3, Nro: 21 }] };
    expect(matchesAuthorizedVoucher(note, other)).toBe(false);
    expect(contradictsVoucher(note, other)).toBe(true);
  });

  it('no toma por ajeno un DNI sin el cero inicial ni un total que no puede interpretar', () => {
    const sent = { ...input, CbteTipo: 6, DocTipo: 96, DocNro: '01234567' } as VoucherInput;
    const answer = { ...remote, CbteTipo: 6, DocTipo: 96, DocNro: '1234567' } as ConsultedVoucher;
    expect(matchesAuthorizedVoucher(sent, answer)).toBe(true);
    const odd = { ...answer, ImpTotal: '121.00000000000001' };
    expect([isClearlyAnotherVoucher(sent, odd), matchesAuthorizedVoucher(sent, odd), contradictsVoucher(sent, odd)]).toEqual([false, false, false]);
    expect(contradictsVoucher(sent, { ...answer, Iva: [{ Id: 4, BaseImp: '100', Importe: '21' }] })).toBe(true);
  });

  it('no confunde dos detalles de tributos con el mismo total', () => {
    const taxes = (first: number, second: number) => [{ Id: 7, Desc: 'a', BaseImp: 100, Alic: first, Importe: first }, { Id: 8, Desc: 'b', BaseImp: 100, Alic: second, Importe: second }];
    const sent = { ...input, ImpTrib: 5, ImpTotal: 126, Tributos: taxes(2, 3) } as VoucherInput;
    const answer = { ...remote, ImpTrib: '5', ImpTotal: '126', Tributos: taxes(2, 3).reverse() } as ConsultedVoucher;
    expect(contradictsVoucher(sent, answer)).toBe(false);
    expect(contradictsVoucher(sent, { ...answer, Tributos: taxes(3, 2) })).toBe(true);
  });

  it('distingue otra operación de una diferencia secundaria', () => {
    expect(isClearlyAnotherVoucher(input, { ...remote, ImpTotal: '122' } as ConsultedVoucher)).toBe(true);
    const different = { ...remote, CondicionIVAReceptorId: 6 } as ConsultedVoucher;
    expect(matchesAuthorizedVoucher(input, different)).toBe(false);
    expect(isClearlyAnotherVoucher(input, different)).toBe(false);
  });
});
