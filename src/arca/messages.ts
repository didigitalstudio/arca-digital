/**
 * Códigos frecuentes de WSFEv1 en lenguaje llano, contrastados con el manual
 * v4.8 (01/12/2026). Son para la pantalla interna: no van en el comprobante. «Aviso» es una
 * observación: no impide el CAE.
 */
export const ARCA_MESSAGES: Record<string, string> = {
  '500': 'Error interno de ARCA. Reintentá en unos minutos.',
  '501': 'Error interno de la base de datos de ARCA. Reintentá en unos minutos.',
  '502': 'ARCA está procesando otra transacción. Reintentá en unos minutos.',
  '600': 'ARCA no acepta el ticket o el certificado no tiene permiso. Revisá la relación del servicio y el CUIT representado.',
  '601': 'El certificado no está autorizado a representar a este CUIT.',
  '602': 'ARCA no tiene datos para esa consulta.',
  '10000': 'El emisor no está habilitado para emitir este comprobante. El detalle indica el motivo.',
  '10005': 'El punto de venta no existe o no es del tipo RECE (web services).',
  '10013': 'En los comprobantes A el receptor se identifica con CUIT.',
  '10015': 'El documento del receptor falta o no es válido para el tipo elegido.',
  '10016': 'El número no es el siguiente, o la fecha está fuera de la ventana admitida o es anterior a la del último comprobante.',
  '10017': 'El CUIT del receptor no figura activo en el padrón.',
  '10018': 'El detalle de IVA por alícuota falta o no concuerda con el importe de IVA. Con IVA cero, solo va la alícuota 0 %.',
  '10029': 'La suma del detalle de tributos no coincide con el total de tributos.',
  '10036': 'El vencimiento de pago no puede ser anterior a la fecha del comprobante.',
  '10040': 'El tipo del comprobante asociado no corresponde a este comprobante.',
  '10041': 'Aviso: el comprobante asociado no figura en ARCA para ese punto de venta y tipo. Revisá el número.',
  '10048': 'El total no coincide con la suma de los importes.',
  '10049': 'Faltan las fechas del servicio o el vencimiento de pago (obligatorios en los conceptos 2 y 3).',
  '10051': 'El importe de IVA no corresponde a la alícuota.',
  '10061': 'La suma de las bases de IVA no coincide con el neto gravado.',
  '10063': 'Aviso: el receptor de la A no está activo en IVA ni en Monotributo. El IVA no le sirve como crédito fiscal y el código va impreso (RG 4291).',
  '10069': 'El receptor no puede ser el mismo emisor.',
  '10070': 'Hay neto gravado y falta el detalle de IVA.',
  '10119': 'La cotización está fuera del rango que admite ARCA.',
  '10153': 'Las notas FCE necesitan un comprobante asociado.',
  '10154': 'La marca de anulación (S/N) no coincide con el estado de la FCE: S solo si el comprador la rechazó.',
  '10158': 'Falta la fecha del comprobante asociado.',
  '10174': 'El CBU no está registrado en ARCA, no está vigente o no pertenece al emisor.',
  '10188': 'Aviso: por la categoría del emisor y del receptor debería emitirse una factura de crédito electrónica (FCE).',
  '10192': 'Por la categoría de las partes y el monto hay que emitir una factura de crédito electrónica (FCE).',
  '10217': 'Aviso: el receptor está activo en Monotributo. El comprobante A lleva una leyenda sobre el crédito fiscal.',
  '10234': 'Aviso: falta el formulario de habilitación para emitir A, o es anterior al alta en IVA. ARCA indica anular el comprobante con una nota de crédito. Consultá al contador.',
  '10238': 'El CUIT del receptor no existe.',
  '10240': 'La cotización supera en más de 1 a la oficial. Consultá FEParamGetCotizacion.',
  '10242': 'La condición de IVA del receptor no es un valor permitido.',
  '10243': 'La condición de IVA del receptor no corresponde a la clase del comprobante.',
  '10245': 'Aviso: falta la condición de IVA del receptor (RG 5616).',
  '10246': 'Falta la condición de IVA del receptor (RG 5616).',
  '10247': 'El CUIT del receptor está inactivo o es inválido. ARCA solo admite notas de crédito.',
};

/** Texto propio más el original de ARCA, que suele traer el motivo concreto. */
export function explainArcaMessage({ code, message }: { code: string; message: string }): string {
  if (code === 'local') return message;
  return ARCA_MESSAGES[code] ? `${ARCA_MESSAGES[code]} ARCA ${code}: ${message}` : `ARCA ${code}: ${message}`;
}
