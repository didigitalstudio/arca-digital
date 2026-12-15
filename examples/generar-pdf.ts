// Genera el PDF de un comprobante ya autorizado, con lo que quedó guardado en la base.
// Uso: npm run ejemplo:pdf -- <id de la solicitud>
import { writeFile } from 'node:fs/promises';
import type { ArcaEnvironment } from '../src/arca/config';
import type { VoucherInput } from '../src/arca/types';
import { buildVoucherPdf, type VoucherDocument } from '../src/pdf/voucher-pdf';
import { openDatabase } from './setup';

const { db, query } = await openDatabase();
try {
  // El ::text evita que el vencimiento llegue como Date y cambie de día por la zona horaria.
  const [row] = await query(
    `SELECT environment, cuit, voucher, document, cae, cae_expires_on::text AS cae_expires_on, observations
     FROM arca_invoices WHERE request_id = $1`, [process.argv[2] ?? null]);
  if (!row) throw new Error('No hay un comprobante autorizado con ese id.');

  const bytes = await buildVoucherPdf({
    voucher: row.voucher as VoucherInput,
    document: row.document as VoucherDocument,
    environment: row.environment as ArcaEnvironment,
    cuit: String(row.cuit),
    authorization: { cae: String(row.cae), expiresOn: String(row.cae_expires_on) },
    arcaCodes: (row.observations as { code: string }[]).map(({ code }) => code),
  });
  const path = `.db/${process.argv[2]}.pdf`;
  await writeFile(path, bytes);
  console.log('PDF:', path);
} finally {
  await db.close();
}
