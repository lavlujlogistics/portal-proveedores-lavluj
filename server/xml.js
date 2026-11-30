'use strict';
/**
 * Lector de XML CFDI (réplica del lector del Space de Muse).
 *
 * Extrae del CFDI: folio (Serie+Folio), UUID (TimbreFiscalDigital), monto
 * (Total; en complementos de pago, el TotalPagos del complemento Pago 2.0),
 * moneda, fecha, tipo y RFC del emisor. Compara contra lo capturado por el
 * proveedor y contra su RFC: cada diferencia se vuelve una alerta de cotejo.
 */

function attr(tag, name) {
  if (!tag) return '';
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`)) ||
            tag.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`));
  return m ? m[1].trim() : '';
}

function firstTag(xml, localName) {
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?${localName}\\b[^>]*>`, 'i');
  const m = xml.match(re);
  return m ? m[0] : '';
}

function allTags(xml, localName) {
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?${localName}\\b[^>]*>`, 'gi');
  return xml.match(re) || [];
}

const TIPO_POR_LETRA = { I: 'factura', E: 'nota_credito', P: 'complemento_pago', T: 'carta_porte', N: 'factura' };

/**
 * Parsea un CFDI. Devuelve { ok, datos } o { ok:false, error }.
 * datos: { folio, uuid, monto, moneda, fecha, tipo, rfcEmisor }
 */
function parseCfdi(xmlText) {
  if (!xmlText || typeof xmlText !== 'string') return { ok: false, error: 'XML vacío' };
  const xml = xmlText.slice(0, 4_000_000);
  const comp = firstTag(xml, 'Comprobante');
  if (!comp) return { ok: false, error: 'No se encontró el nodo Comprobante: no parece un CFDI válido' };

  const serie = attr(comp, 'Serie');
  const folioNum = attr(comp, 'Folio');
  const folio = (serie + folioNum).trim();
  const fecha = (attr(comp, 'Fecha') || '').slice(0, 10);
  const moneda = attr(comp, 'Moneda') || 'MXN';
  const letraTipo = (attr(comp, 'TipoDeComprobante') || '').toUpperCase();
  let monto = parseFloat(attr(comp, 'Total') || 'NaN');

  const emisor = firstTag(xml, 'Emisor');
  const rfcEmisor = (attr(emisor, 'Rfc') || '').toUpperCase();

  const timbre = firstTag(xml, 'TimbreFiscalDigital');
  const uuid = (attr(timbre, 'UUID') || '').toUpperCase();

  // Complemento de pago (Pago 2.0): el monto real es el TotalPagos.
  let tipo = TIPO_POR_LETRA[letraTipo] || '';
  if (letraTipo === 'P') {
    const totales = firstTag(xml, 'Totales');
    const totalPagos = parseFloat(attr(totales, 'TotalPagos') || 'NaN');
    if (!Number.isNaN(totalPagos)) {
      monto = totalPagos;
    } else {
      const pagos = allTags(xml, 'Pago');
      let suma = 0; let hay = false;
      for (const p of pagos) {
        const m = parseFloat(attr(p, 'Monto') || 'NaN');
        if (!Number.isNaN(m)) { suma += m; hay = true; }
      }
      if (hay) monto = suma;
    }
    tipo = 'complemento_pago';
  }
  // Carta porte: SOLO el CFDI de traslado (TipoDeComprobante T) con
  // complemento CartaPorte es una carta porte. Una FACTURA (ingreso, I) que
  // trae complemento CartaPorte sigue siendo factura — así facturan los
  // transportistas — y solo se marca conCartaPorte para mostrarlo.
  const conCartaPorte = /<(?:[A-Za-z0-9_]+:)?CartaPorte\b/i.test(xml);
  if (letraTipo === 'T' && conCartaPorte) tipo = 'carta_porte';

  if (Number.isNaN(monto)) return { ok: false, error: 'El CFDI no trae Total legible' };

  return { ok: true, datos: { folio, uuid, monto, moneda, fecha, tipo, rfcEmisor, conCartaPorte } };
}

const money = (n, moneda) => `${moneda || 'MXN'} $${Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Compara los datos del XML contra lo capturado y el RFC del proveedor.
 * Devuelve un arreglo de alertas (textos en español). Vacío = todo coincide.
 */
function comparar(datos, capturado, rfcProveedor) {
  const alertas = [];
  if (capturado.folio && datos.folio && capturado.folio.replace(/\s/g, '').toUpperCase() !== datos.folio.replace(/\s/g, '').toUpperCase()) {
    alertas.push(`El folio del XML (${datos.folio}) no coincide con el capturado (${capturado.folio}).`);
  }
  if (capturado.uuid && datos.uuid && capturado.uuid.toUpperCase() !== datos.uuid) {
    alertas.push(`El UUID del XML (${datos.uuid}) no coincide con el capturado (${capturado.uuid}).`);
  }
  if (!datos.uuid) {
    alertas.push('El XML no trae UUID de timbre (puede ser un CFDI sin timbrar).');
  }
  if (Math.abs(Number(capturado.monto) - Number(datos.monto)) > 0.01) {
    alertas.push(`El monto del XML (${money(datos.monto, datos.moneda)}) no coincide con el capturado (${money(capturado.monto, capturado.moneda)}).`);
  }
  if (capturado.moneda && datos.moneda && capturado.moneda !== datos.moneda) {
    alertas.push(`La moneda del XML (${datos.moneda}) no coincide con la capturada (${capturado.moneda}).`);
  }
  if (capturado.fecha && datos.fecha && capturado.fecha !== datos.fecha) {
    alertas.push(`La fecha del XML (${datos.fecha}) no coincide con la capturada (${capturado.fecha}).`);
  }
  if (capturado.tipo && datos.tipo && capturado.tipo !== datos.tipo) {
    alertas.push(`El tipo del XML (${datos.tipo}) no coincide con el tipo capturado (${capturado.tipo}).`);
  }
  if (rfcProveedor && datos.rfcEmisor && rfcProveedor.toUpperCase() !== datos.rfcEmisor) {
    alertas.push(`El RFC del emisor en el XML (${datos.rfcEmisor}) no coincide con el RFC de la cuenta (${rfcProveedor.toUpperCase()}).`);
  }
  return alertas;
}

module.exports = { parseCfdi, comparar };
