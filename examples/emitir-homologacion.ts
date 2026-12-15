// Emite una Factura B de prueba en HOMOLOGACIÓN. Sin validez fiscal.
// Requiere .env (ver .env.example) y el certificado de WSASS.
//
//   npm run ejemplo:emitir            emite una nueva
//   npm run ejemplo:emitir -- <id>    averigua qué pasó con una que quedó incierta
import { randomUUID } from 'node:crypto';
import type { VoucherDraft } from '../src/arca/emission';
import { explainArcaMessage } from '../src/arca/index';
import type { VoucherDocument } from '../src/pdf/document';
import { connect, env, openDatabase } from './setup';

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());

function sample(): { voucher: VoucherDraft; document: VoucherDocument } {
  return {
    // Lo que recibe ARCA: totales, sin renglones.
    voucher: {
      PtoVta: Number(env('ARCA_PTO_VTA')), CbteTipo: 6, Concepto: 1,
      DocTipo: 99, DocNro: '0', CondicionIVAReceptorId: 5, // consumidor final sin identificar
      CbteFch: today.replaceAll('-', ''),
      ImpNeto: '100.00', ImpIVA: '21.00', ImpTotal: '121.00', ImpTotConc: 0, ImpOpEx: 0, ImpTrib: 0,
      Iva: [{ Id: 5, BaseImp: '100.00', Importe: '21.00' }], // 5 = 21 %
      MonId: 'PES', MonCotiz: 1,
    },
    // Lo que solo va en el PDF.
    document: {
      issuer: {
        legalName: 'Empresa de Ejemplo S.R.L.', address: 'Calle Falsa 123, Ciudad', vatCondition: 'IVA RESPONSABLE INSCRIPTO',
        grossIncome: 'No contribuyente', activityStart: '2020-01-01',
      },
      receiver: {},
      lines: [{ description: 'Producto de prueba', quantity: '1', unitPrice: '121.00', amount: '121.00' }], // en B, con IVA
      saleCondition: 'Contado',
      otherNationalTaxes: '0',
    },
  };
}

const { db, query } = await openDatabase();
try {
  const { emitter } = await connect(query);
  const previous = process.argv[2];
  const id = previous ?? randomUUID(); // en tu sistema, se genera al abrir el formulario
  console.log('Solicitud:', id);
  let result = previous ? await emitter.reconcile(id) : await emitter.emit({ id, ...sample() });
  if (result.state === 'uncertain' && !previous) result = await emitter.reconcile(id);

  console.log(result);
  result.messages.forEach((message) => console.log('-', explainArcaMessage(message)));
  if (result.state === 'authorized') {
    console.log(`Para ver el PDF: npm run ejemplo:pdf -- ${id}`);
  } else {
    if (result.state === 'uncertain') console.log(`No emitas otra. Volvé a consultar: npm run ejemplo:emitir -- ${id}`);
    process.exitCode = result.state === 'uncertain' ? 2 : 1;
  }
} finally {
  await db.close();
}
