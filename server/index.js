'use strict';
/**
 * Portal de Proveedores Lavluj Logistics — servidor portable.
 *
 * API JSON que replica, una por una, las acciones del Space de Muse
 * `portal-de-proveedores-lavluj-prueba` (ver docs/SPACE-ORIGINAL.md):
 *   teamstatus, registerteamuser, loginlavluj, addteamuser, registerprovider,
 *   loginprovider, logout, me, updateproviderprofile, uploaddocument,
 *   listmydocuments, listalldocuments, listproviders, reviewdocument,
 *   schedulepayment, markpaid, reparsedocumentxml, getdocumentfileurl,
 *   listmynotifications, marknotificationsread, listteamnotifications,
 *   markteamnotificationsread, marknotificationemail,
 *   markteamnotificationemail.
 *
 * Sin dependencias de plataforma: Node + SQLite + disco local.
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db, UPLOAD_DIR } = require('./db');
const { parseCfdi, comparar } = require('./xml');
const { iniciarTrabajador } = require('./mailer');

const app = express();
app.use(express.json({ limit: '30mb' }));
// HTML/JS/CSS sin caché: un app.js viejo guardado en el teléfono no debe
// romper un flujo nuevo (el portal es chico; el costo es mínimo).
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders(res, ruta) {
    if (/\.(html|js|css)$/.test(ruta)) res.setHeader('Cache-Control', 'no-store');
  },
}));

const PORT = parseInt(process.env.PORT || '3000', 10);
const TIPOS = ['factura', 'carta_porte', 'nota_credito', 'complemento_pago'];
const CLASES = ['documento', 'xml', 'respaldo_entrega', 'recibo_firmado', 'gps', 'otro'];

// ---------- utilidades ----------
function nuevaSesion(rol, refId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sesiones (token, rol, ref_id) VALUES (?, ?, ?)').run(token, rol, refId);
  return token;
}

function sesion(req) {
  const token = (req.body && req.body.token) || req.query.token || '';
  if (!token) return null;
  const row = db.prepare('SELECT * FROM sesiones WHERE token = ?').get(token);
  return row ? { token, rol: row.rol, refId: row.ref_id } : null;
}

function requiereSesion(rol) {
  return (req, res, next) => {
    const s = sesion(req);
    if (!s) return res.status(401).json({ ok: false, error: 'Sesión inválida o expirada' });
    if (rol && s.rol !== rol) return res.status(403).json({ ok: false, error: 'Sin permiso para esta acción' });
    req.sesion = s;
    next();
  };
}

// El correo de acceso del proveedor no distingue mayúsculas ni espacios.
function normalizarCorreo(email) {
  return String(email || '').trim().toLowerCase();
}

// Transacción síncrona de SQLite (compatible con better-sqlite3 y node:sqlite).
function enTransaccion(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const resultado = fn();
    db.exec('COMMIT');
    return resultado;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ya sin transacción abierta */ }
    throw e;
  }
}

// Del enlace de restablecimiento solo se guarda y se busca su SHA-256.
const hashTokenRestablecimiento = (token) => crypto.createHash('sha256').update(token).digest('hex');

const ok = (res, data) => res.json({ ok: true, ...data });
const falla = (res, error, status = 400) => res.status(status).json({ ok: false, error });

function proveedorPublico(p) {
  if (!p) return null;
  return {
    id: p.id, razonSocial: p.razon_social, rfc: p.rfc, email: p.email,
    contacto: p.contacto, telefono: p.telefono, banco: p.banco, clabe: p.clabe,
    creadoEn: p.creado_en,
  };
}

function documentoPublico(d, conArchivos = true) {
  const out = {
    id: d.id, proveedorId: d.proveedor_id, tipo: d.tipo, folio: d.folio, uuid: d.uuid,
    fecha: d.fecha, monto: d.monto, moneda: d.moneda, referencia: d.referencia, notas: d.notas,
    estatus: d.estatus, montoCotejado: d.monto_cotejado, comentarioEquipo: d.comentario_equipo,
    fechaPago: d.fecha_pago, fechaPagado: d.fecha_pagado,
    xmlEstado: d.xml_estado,
    xmlDatos: d.xml_datos ? JSON.parse(d.xml_datos) : null,
    alertas: JSON.parse(d.alertas || '[]'),
    creadoEn: d.creado_en, actualizadoEn: d.actualizado_en,
  };
  if (conArchivos) {
    out.archivos = db.prepare('SELECT id, clase, nombre, mime, tamano FROM archivos WHERE documento_id = ? ORDER BY id')
      .all(d.id);
  }
  return out;
}

/** Busca otro documento (de cualquier proveedor) con el mismo UUID. */
function uuidDuplicado(uuid, exceptoId) {
  if (!uuid) return null;
  return db.prepare('SELECT d.id, d.folio, p.razon_social FROM documentos d JOIN proveedores p ON p.id = d.proveedor_id WHERE UPPER(d.uuid) = UPPER(?) AND d.id <> ?')
    .get(uuid, exceptoId || -1) || null;
}

/** Procesa el XML de un documento: llena datos, compara y genera alertas. */
function procesarXml(doc, xmlText) {
  const r = parseCfdi(xmlText);
  if (!r.ok) {
    db.prepare(`UPDATE documentos SET xml_estado = 'error', actualizado_en = datetime('now') WHERE id = ?`).run(doc.id);
    return { xmlEstado: 'error', error: r.error };
  }
  const datos = r.datos;
  const prov = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(doc.proveedor_id);
  // El XML manda sobre lo capturado en folio/uuid/monto/moneda/fecha (como en el Space).
  const fusion = {
    folio: datos.folio || doc.folio,
    uuid: datos.uuid || doc.uuid,
    monto: datos.monto,
    moneda: datos.moneda || doc.moneda,
    fecha: datos.fecha || doc.fecha,
    tipo: doc.tipo,
  };
  const alertas = comparar(datos, { ...doc, folio: doc.folio, uuid: doc.uuid, monto: doc.monto, moneda: doc.moneda, fecha: doc.fecha, tipo: doc.tipo }, prov ? prov.rfc : '');
  const dup = uuidDuplicado(datos.uuid || doc.uuid, doc.id);
  if (dup) alertas.push(`Este UUID ya existe en otro documento (id ${dup.id}, folio ${dup.folio || 's/f'}, de ${dup.razon_social}).`);
  db.prepare(`UPDATE documentos SET folio = ?, uuid = ?, monto = ?, moneda = ?, fecha = ?,
              xml_estado = 'leido', xml_datos = ?, alertas = ?, actualizado_en = datetime('now') WHERE id = ?`)
    .run(fusion.folio, fusion.uuid, fusion.monto, fusion.moneda, fusion.fecha,
      JSON.stringify(datos), JSON.stringify(alertas), doc.id);
  return { xmlEstado: 'leido', xmlDatos: datos, alertas };
}

// ---------- equipo: existencia y registro ----------
app.post('/api/teamstatus', (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM equipo').get().n;
  ok(res, { existeEquipo: n > 0 });
});


app.post('/api/registerteamuser', async (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM equipo').get().n;
  if (n > 0) return falla(res, 'Ya existe una cuenta del equipo: el registro está cerrado');
  const { nombre = '', email, password } = req.body || {};
  if (!email || !password || password.length < 6) return falla(res, 'Correo y contraseña (mín. 6) requeridos');
  const hash = await bcrypt.hash(password, 10);
  try {
    const info = db.prepare('INSERT INTO equipo (nombre, email, password_hash) VALUES (?, ?, ?)').run(nombre, email, hash);
    const token = nuevaSesion('equipo', info.lastInsertRowid);
    ok(res, { token, usuario: { id: info.lastInsertRowid, nombre, email } });
  } catch (e) {
    falla(res, 'Ese correo ya está registrado');
  }
});

// Un usuario del equipo ya autenticado puede crear cuentas adicionales
// del equipo (mismos permisos). El registro abierto (registerteamuser)
// sigue cerrado tras la primera cuenta.
app.post('/api/addteamuser', requiereSesion('equipo'), async (req, res) => {
  const { nombre = '', email, password } = req.body || {};
  const nombreOk = String(nombre || '').trim();
  const correo = String(email || '').trim().toLowerCase();
  if (!nombreOk) return falla(res, 'El nombre es requerido');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return falla(res, 'El correo no es válido');
  if (!password || password.length < 6) return falla(res, 'Contraseña (mín. 6) requerida');
  const usadoEq = db.prepare('SELECT id FROM equipo WHERE LOWER(email) = ?').get(correo);
  const usadoProv = db.prepare('SELECT id FROM proveedores WHERE LOWER(email) = ?').get(correo);
  if (usadoEq || usadoProv) return falla(res, 'Ese correo ya está registrado en otra cuenta');
  const hash = await bcrypt.hash(password, 10);
  try {
    const info = db.prepare('INSERT INTO equipo (nombre, email, password_hash) VALUES (?, ?, ?)').run(nombreOk, correo, hash);
    ok(res, { usuario: { id: info.lastInsertRowid, nombre: nombreOk, email: correo } });
  } catch (e) {
    falla(res, 'Ese correo ya está registrado');
  }
});

app.post('/api/loginlavluj', async (req, res) => {
  const { email, password } = req.body || {};
  const u = db.prepare('SELECT * FROM equipo WHERE email = ?').get(email || '');
  if (!u || !(await bcrypt.compare(password || '', u.password_hash))) return falla(res, 'Correo o contraseña incorrectos', 401);
  const token = nuevaSesion('equipo', u.id);
  ok(res, { token, usuario: { id: u.id, nombre: u.nombre, email: u.email } });
});

// ---------- proveedores: registro y sesión ----------
app.post('/api/registerprovider', async (req, res) => {
  const { razonSocial, rfc, email, password, contacto = '', telefono = '', banco = '', clabe = '' } = req.body || {};
  const correo = normalizarCorreo(email);
  if (!razonSocial || !rfc || !correo || typeof password !== 'string' || password.length < 6) {
    return falla(res, 'Razón social, RFC, correo y contraseña (mín. 6) son requeridos');
  }
  const hash = await bcrypt.hash(password, 10);
  // Sin duplicados por mayúsculas o espacios, también contra cuentas viejas
  // que hayan quedado guardadas con otra capitalización.
  if (db.prepare('SELECT id FROM proveedores WHERE LOWER(TRIM(email)) = ?').get(correo)) {
    return falla(res, 'Ese correo ya está registrado');
  }
  try {
    const info = db.prepare(`INSERT INTO proveedores (razon_social, rfc, email, password_hash, contacto, telefono, banco, clabe)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(razonSocial, rfc.toUpperCase(), correo, hash, contacto, telefono, banco, clabe);
    const token = nuevaSesion('proveedor', info.lastInsertRowid);
    const p = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(info.lastInsertRowid);
    ok(res, { token, proveedor: proveedorPublico(p) });
  } catch (e) {
    falla(res, 'Ese correo ya está registrado');
  }
});

app.post('/api/loginprovider', async (req, res) => {
  const { email, password } = req.body || {};
  const correo = normalizarCorreo(email);
  // Cuentas existentes con mayúsculas siguen entrando. Si de antes hubiera
  // más de una con el mismo correo normalizado, manda la contraseña correcta.
  const candidatos = db.prepare('SELECT * FROM proveedores WHERE LOWER(TRIM(email)) = ? ORDER BY id').all(correo);
  let p = null;
  for (const candidato of candidatos) {
    if (await bcrypt.compare(typeof password === 'string' ? password : '', candidato.password_hash)) {
      p = candidato;
      break;
    }
  }
  if (!p) return falla(res, 'Correo o contraseña incorrectos', 401);
  const token = nuevaSesion('proveedor', p.id);
  ok(res, { token, proveedor: proveedorPublico(p) });
});

app.post('/api/logout', (req, res) => {
  const s = sesion(req);
  if (s) db.prepare('DELETE FROM sesiones WHERE token = ?').run(s.token);
  ok(res, {});
});

app.post('/api/me', requiereSesion(), (req, res) => {
  if (req.sesion.rol === 'proveedor') {
    const p = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(req.sesion.refId);
    return ok(res, { rol: 'proveedor', proveedor: proveedorPublico(p) });
  }
  const u = db.prepare('SELECT * FROM equipo WHERE id = ?').get(req.sesion.refId);
  ok(res, { rol: 'equipo', usuario: { id: u.id, nombre: u.nombre, email: u.email } });
});

app.post('/api/updateproviderprofile', requiereSesion('proveedor'), (req, res) => {
  const { contacto = '', telefono = '', banco = '', clabe = '' } = req.body || {};
  db.prepare('UPDATE proveedores SET contacto = ?, telefono = ?, banco = ?, clabe = ? WHERE id = ?')
    .run(contacto, telefono, banco, clabe, req.sesion.refId);
  const p = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(req.sesion.refId);
  ok(res, { proveedor: proveedorPublico(p) });
});

// ---------- documentos ----------
app.post('/api/uploaddocument', requiereSesion('proveedor'), (req, res) => {
  const b = req.body || {};
  const { tipo, fecha, monto } = b;
  const moneda = b.moneda || 'MXN';
  const folio = b.folio || '';
  const uuid = (b.uuid || '').toUpperCase();
  const referencia = b.referencia || '';
  const notas = b.notas || '';
  const files = Array.isArray(b.files) ? b.files : [];
  if (!TIPOS.includes(tipo)) return falla(res, 'Tipo de documento inválido');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || '')) return falla(res, 'Fecha inválida (AAAA-MM-DD)');
  if (!(Number(monto) > 0)) return falla(res, 'El monto debe ser mayor a cero');
  if (files.length < 1 || files.length > 8) return falla(res, 'Adjunta de 1 a 8 archivos');
  for (const f of files) {
    if (!CLASES.includes(f.clase) || !f.nombre || !f.dataBase64) return falla(res, 'Archivo inválido: falta clase, nombre o contenido');
    if (f.dataBase64.length > 14_000_000) return falla(res, `El archivo ${f.nombre} excede el tamaño máximo`);
  }
  // UUID duplicado capturado: se bloquea la subida (igual que en el Space).
  const dupCapturado = uuidDuplicado(uuid, null);
  if (dupCapturado) {
    return falla(res, `Ese UUID ya fue subido antes (documento id ${dupCapturado.id}, folio ${dupCapturado.folio || 's/f'}, de ${dupCapturado.razon_social}). No se puede subir dos veces.`);
  }

  const info = db.prepare(`INSERT INTO documentos (proveedor_id, tipo, folio, uuid, fecha, monto, moneda, referencia, notas)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.sesion.refId, tipo, folio, uuid, fecha, Number(monto), moneda, referencia, notas);
  const docId = info.lastInsertRowid;
  const dir = path.join(UPLOAD_DIR, String(docId));
  fs.mkdirSync(dir, { recursive: true });

  let xmlText = null;
  const insArchivo = db.prepare('INSERT INTO archivos (documento_id, clase, nombre, mime, ruta, tamano) VALUES (?, ?, ?, ?, ?, ?)');
  for (const f of files) {
    const buf = Buffer.from(f.dataBase64, 'base64');
    const seguro = f.nombre.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'archivo';
    const ruta = path.join(String(docId), `${Date.now()}-${Math.floor(Math.random() * 1e6)}-${seguro}`);
    fs.writeFileSync(path.join(UPLOAD_DIR, ruta), buf);
    insArchivo.run(docId, f.clase, f.nombre, f.mime || 'application/octet-stream', ruta, buf.length);
    if (f.clase === 'xml' && !xmlText) xmlText = buf.toString('utf8');
  }

  let doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(docId);
  if (xmlText) {
    // UUID duplicado según el XML: también bloquea (se borra lo recién creado).
    const previo = parseCfdi(xmlText);
    if (previo.ok && previo.datos.uuid) {
      const dup = uuidDuplicado(previo.datos.uuid, docId);
      if (dup) {
        db.prepare('DELETE FROM archivos WHERE documento_id = ?').run(docId);
        db.prepare('DELETE FROM documentos WHERE id = ?').run(docId);
        fs.rmSync(dir, { recursive: true, force: true });
        return falla(res, `El UUID del XML ya fue subido antes (documento id ${dup.id}, folio ${dup.folio || 's/f'}, de ${dup.razon_social}). No se puede subir dos veces.`);
      }
    }
    procesarXml(doc, xmlText);
    doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(docId);
  }

  // Aviso al equipo (en la app + correo en cola).
  const prov = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(req.sesion.refId);
  const msg = `Nuevo documento de ${prov.razon_social} (${prov.rfc}): ${tipo} folio ${doc.folio || 's/f'} por ${doc.moneda} $${Number(doc.monto).toLocaleString('es-MX', { minimumFractionDigits: 2 })} (documento id ${docId}).`;
  db.prepare('INSERT INTO notificaciones_equipo (documento_id, proveedor_id, mensaje) VALUES (?, ?, ?)')
    .run(docId, prov.id, msg);

  ok(res, { documento: documentoPublico(doc) });
});

// El proveedor corrige los datos capturados de SU documento mientras sigue
// 'en_proceso' (p. ej. el folio o el tipo) y el XML se vuelve a validar.
app.post('/api/editdocument', requiereSesion('proveedor'), (req, res) => {
  const b = req.body || {};
  const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(b.id || -1);
  if (!doc || doc.proveedor_id !== req.sesion.refId) return falla(res, 'Documento no encontrado', 404);
  if (doc.estatus !== 'en_proceso') return falla(res, 'Solo puedes corregir un documento que sigue en proceso (aún no cotejado)');
  const tipo = b.tipo !== undefined ? b.tipo : doc.tipo;
  if (!TIPOS.includes(tipo)) return falla(res, 'Tipo de documento inválido');
  const fecha = b.fecha !== undefined ? b.fecha : doc.fecha;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || '')) return falla(res, 'Fecha inválida (AAAA-MM-DD)');
  const monto = b.monto !== undefined ? Number(b.monto) : doc.monto;
  if (!(monto > 0)) return falla(res, 'El monto debe ser mayor a cero');
  const moneda = b.moneda !== undefined ? b.moneda : doc.moneda;
  if (!['MXN', 'USD'].includes(moneda)) return falla(res, 'Moneda inválida');
  db.prepare(`UPDATE documentos SET tipo = ?, folio = ?, fecha = ?, monto = ?, moneda = ?, referencia = ?, notas = ?,
              actualizado_en = datetime('now') WHERE id = ?`)
    .run(tipo,
      b.folio !== undefined ? String(b.folio).slice(0, 40) : doc.folio,
      fecha, monto, moneda,
      b.referencia !== undefined ? String(b.referencia).slice(0, 120) : doc.referencia,
      b.notas !== undefined ? String(b.notas).slice(0, 500) : doc.notas,
      doc.id);
  // Re-validación: si el documento trae XML, se vuelve a leer y comparar
  // contra los datos ya corregidos.
  let actualizado = db.prepare('SELECT * FROM documentos WHERE id = ?').get(doc.id);
  const arch = db.prepare(`SELECT * FROM archivos WHERE documento_id = ? AND clase = 'xml' ORDER BY id LIMIT 1`).get(doc.id);
  if (arch) {
    try {
      const xmlText = fs.readFileSync(path.join(UPLOAD_DIR, arch.ruta), 'utf8');
      procesarXml(actualizado, xmlText);
      actualizado = db.prepare('SELECT * FROM documentos WHERE id = ?').get(doc.id);
    } catch { /* sin XML legible: se quedan los datos corregidos */ }
  }
  ok(res, { documento: documentoPublico(actualizado) });
});

app.post('/api/listmydocuments', requiereSesion('proveedor'), (req, res) => {
  const rows = db.prepare('SELECT * FROM documentos WHERE proveedor_id = ? ORDER BY id DESC').all(req.sesion.refId);
  const noLeidos = db.prepare('SELECT COUNT(*) AS n FROM notificaciones_proveedor WHERE proveedor_id = ? AND leida = 0').get(req.sesion.refId).n;
  ok(res, { documentos: rows.map((d) => documentoPublico(d)), avisosNoLeidos: noLeidos });
});

app.post('/api/listalldocuments', requiereSesion('equipo'), (req, res) => {
  const { estatus } = req.body || {};
  const rows = estatus
    ? db.prepare('SELECT * FROM documentos WHERE estatus = ? ORDER BY id DESC').all(estatus)
    : db.prepare('SELECT * FROM documentos ORDER BY id DESC').all();
  const out = rows.map((d) => {
    const p = db.prepare('SELECT razon_social, rfc, email FROM proveedores WHERE id = ?').get(d.proveedor_id);
    return { ...documentoPublico(d), proveedor: p };
  });
  ok(res, { documentos: out });
});

app.post('/api/listproviders', requiereSesion('equipo'), (req, res) => {
  const rows = db.prepare('SELECT * FROM proveedores ORDER BY id').all();
  ok(res, { proveedores: rows.map(proveedorPublico) });
});

// El equipo Lavluj puede corregir el correo de acceso de un proveedor
// (el proveedor no puede cambiarlo él mismo: el correo es su usuario).
app.post('/api/updateprovideremail', requiereSesion('equipo'), (req, res) => {
  const { proveedorId, email } = req.body || {};
  const nuevo = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nuevo)) return falla(res, 'El correo nuevo no es válido');
  const p = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(proveedorId || -1);
  if (!p) return falla(res, 'Proveedor no encontrado', 404);
  if (nuevo === String(p.email).toLowerCase()) return falla(res, 'Ese ya es el correo actual del proveedor');
  const usadoProv = db.prepare('SELECT id FROM proveedores WHERE LOWER(email) = ? AND id <> ?').get(nuevo, p.id);
  const usadoEq = db.prepare('SELECT id FROM equipo WHERE LOWER(email) = ?').get(nuevo);
  if (usadoProv || usadoEq) return falla(res, 'Ese correo ya está registrado en otra cuenta');
  db.prepare('UPDATE proveedores SET email = ? WHERE id = ?').run(nuevo, p.id);
  const actualizado = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(p.id);
  ok(res, { proveedor: proveedorPublico(actualizado), anterior: p.email });
});

// ---------- restablecimiento de contraseña de proveedor ----------
// Solo el equipo autenticado genera el enlace. Como el portal no tiene SMTP,
// el enlace se muestra únicamente a quien lo genera, para copiarlo y enviarlo
// desde administracion@ al correo registrado. El token viaja en el fragmento
// (#) de la dirección, que el navegador no manda al servidor ni a sus logs,
// y en la base solo queda su SHA-256. Nadie pide, ve ni comparte contraseñas:
// el proveedor pone la suya.
app.post('/api/generateproviderresetlink', requiereSesion('equipo'), (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { proveedorId } = req.body || {};
  const p = db.prepare('SELECT * FROM proveedores WHERE id = ?').get(proveedorId || -1);
  if (!p) return falla(res, 'Proveedor no encontrado', 404);
  const token = crypto.randomBytes(32).toString('base64url');
  const ahora = Date.now();
  const vence = ahora + 60 * 60 * 1000;
  enTransaccion(() => {
    // Solo el enlace más nuevo sirve: los anteriores sin usar quedan inválidos.
    db.prepare(`UPDATE restablecimientos_proveedor SET invalidado_en_ms = ?
                WHERE proveedor_id = ? AND usado_en_ms IS NULL AND invalidado_en_ms IS NULL`)
      .run(ahora, p.id);
    db.prepare(`INSERT INTO restablecimientos_proveedor (proveedor_id, token_hash, creado_por, creado_en_ms, vence_en_ms)
                VALUES (?, ?, ?, ?, ?)`)
      .run(p.id, hashTokenRestablecimiento(token), req.sesion.refId, ahora, vence);
  });
  ok(res, {
    // Ruta propia: si el portal ya estaba abierto, esto carga página nueva
    // (y nunca estuvo en caché). El token sigue solo en el fragmento (#),
    // que el navegador no manda al servidor ni queda en sus registros.
    enlaceRuta: `/restablecer#restablecer=${token}`,
    venceEn: new Date(vence).toISOString(),
    proveedor: { id: p.id, razonSocial: p.razon_social, email: p.email },
  });
});

// Uso del enlace: un solo uso, con vencimiento, y consumo atómico dentro de
// una transacción. El error es el mismo para enlace inexistente, vencido,
// usado o invalidado, y no dice de qué correo o cuenta se trata.
app.post('/api/resetproviderpassword', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { resetToken, password } = req.body || {};
  if (typeof password !== 'string' || password.length < 6) return falla(res, 'Contraseña (mín. 6) requerida');
  const token = typeof resetToken === 'string' ? resetToken.trim() : '';
  const invalido = () => falla(res, 'El enlace no es válido o ya venció. Pide uno nuevo al equipo Lavluj.');
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return invalido();
  // El hash de la contraseña se calcula antes de abrir la transacción, para
  // que revisar y consumir el enlace no deje hueco a un segundo uso.
  const hash = await bcrypt.hash(password, 10);
  const ahora = Date.now();
  const consumido = enTransaccion(() => {
    const fila = db.prepare(`SELECT id, proveedor_id FROM restablecimientos_proveedor
                             WHERE token_hash = ? AND usado_en_ms IS NULL
                               AND invalidado_en_ms IS NULL AND vence_en_ms > ?`)
      .get(hashTokenRestablecimiento(token), ahora);
    if (!fila) return false;
    const uso = db.prepare(`UPDATE restablecimientos_proveedor SET usado_en_ms = ?
                            WHERE id = ? AND usado_en_ms IS NULL
                              AND invalidado_en_ms IS NULL AND vence_en_ms > ?`)
      .run(ahora, fila.id, ahora);
    if (Number(uso.changes) !== 1) return false;
    db.prepare('UPDATE proveedores SET password_hash = ? WHERE id = ?').run(hash, fila.proveedor_id);
    db.prepare(`UPDATE restablecimientos_proveedor SET invalidado_en_ms = ?
                WHERE proveedor_id = ? AND usado_en_ms IS NULL AND invalidado_en_ms IS NULL`)
      .run(ahora, fila.proveedor_id);
    // Las sesiones abiertas del proveedor dejan de servir.
    db.prepare("DELETE FROM sesiones WHERE rol = 'proveedor' AND ref_id = ?").run(fila.proveedor_id);
    return true;
  });
  if (!consumido) return invalido();
  ok(res, {});
});

app.post('/api/reviewdocument', requiereSesion('equipo'), (req, res) => {
  const { id, accion, montoCotejado = null, comentario = '' } = req.body || {};
  const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(id || -1);
  if (!doc) return falla(res, 'Documento no encontrado', 404);
  let estatus = doc.estatus;
  if (accion === 'en_cotejo') estatus = 'en_cotejo';
  else if (accion === 'cotejar') estatus = 'aceptada';
  else if (accion === 'rechazar') estatus = 'rechazada';
  else if (accion === 'reabrir') estatus = 'en_proceso';
  else return falla(res, 'Acción inválida');
  db.prepare(`UPDATE documentos SET estatus = ?, monto_cotejado = ?, comentario_equipo = ?, actualizado_en = datetime('now') WHERE id = ?`)
    .run(estatus, montoCotejado === null ? doc.monto_cotejado : montoCotejado, comentario, doc.id);

  if (accion === 'cotejar' || accion === 'rechazar') {
    const tipoNotif = accion === 'cotejar' ? 'aceptada' : 'rechazada';
    const texto = accion === 'cotejar'
      ? `Tu documento ${doc.tipo} folio ${doc.folio || 's/f'} fue ACEPTADO por Lavluj Logistics.${comentario ? ` Comentario: ${comentario}` : ''}`
      : `Tu documento ${doc.tipo} folio ${doc.folio || 's/f'} fue RECHAZADO por Lavluj Logistics.${comentario ? ` Motivo: ${comentario}` : ''}`;
    db.prepare('INSERT INTO notificaciones_proveedor (proveedor_id, documento_id, tipo, mensaje) VALUES (?, ?, ?, ?)')
      .run(doc.proveedor_id, doc.id, tipoNotif, texto);
  }
  const actualizado = db.prepare('SELECT * FROM documentos WHERE id = ?').get(doc.id);
  ok(res, { documento: documentoPublico(actualizado) });
});

app.post('/api/schedulepayment', requiereSesion('equipo'), (req, res) => {
  const { id, fechaPago } = req.body || {};
  const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(id || -1);
  if (!doc) return falla(res, 'Documento no encontrado', 404);
  if (doc.estatus !== 'aceptada' && doc.estatus !== 'programada') return falla(res, 'Solo se programa pago de documentos aceptados');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaPago || '')) return falla(res, 'Fecha de pago inválida');
  db.prepare(`UPDATE documentos SET estatus = 'programada', fecha_pago = ?, actualizado_en = datetime('now') WHERE id = ?`).run(fechaPago, doc.id);
  ok(res, { documento: documentoPublico(db.prepare('SELECT * FROM documentos WHERE id = ?').get(doc.id)) });
});

app.post('/api/markpaid', requiereSesion('equipo'), (req, res) => {
  const { id } = req.body || {};
  const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(id || -1);
  if (!doc) return falla(res, 'Documento no encontrado', 404);
  if (doc.estatus !== 'programada') return falla(res, 'Solo se marca pagado un documento con pago programado');
  const hoy = new Date().toISOString().slice(0, 10);
  db.prepare(`UPDATE documentos SET estatus = 'pagada', fecha_pagado = ?, actualizado_en = datetime('now') WHERE id = ?`).run(hoy, doc.id);
  ok(res, { documento: documentoPublico(db.prepare('SELECT * FROM documentos WHERE id = ?').get(doc.id)) });
});

app.post('/api/reparsedocumentxml', requiereSesion('equipo'), (req, res) => {
  const { id, xmlBase64 } = req.body || {};
  const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(id || -1);
  if (!doc) return falla(res, 'Documento no encontrado', 404);
  let xmlText = null;
  if (xmlBase64) {
    xmlText = Buffer.from(xmlBase64, 'base64').toString('utf8');
  } else {
    const arch = db.prepare(`SELECT * FROM archivos WHERE documento_id = ? AND clase = 'xml' ORDER BY id LIMIT 1`).get(doc.id);
    if (!arch) return falla(res, 'El documento no tiene XML adjunto');
    xmlText = fs.readFileSync(path.join(UPLOAD_DIR, arch.ruta), 'utf8');
  }
  const r = procesarXml(doc, xmlText);
  const actualizado = db.prepare('SELECT * FROM documentos WHERE id = ?').get(doc.id);
  ok(res, { resultado: r, documento: documentoPublico(actualizado) });
});

// Descarga de adjuntos validando sesión y propiedad (equivale a getdocumentfileurl).
app.get('/api/files/:archivoId', (req, res) => {
  const s = sesion(req);
  if (!s) return res.status(401).send('Sesión inválida');
  const arch = db.prepare('SELECT * FROM archivos WHERE id = ?').get(req.params.archivoId);
  if (!arch) return res.status(404).send('Archivo no encontrado');
  if (s.rol === 'proveedor') {
    const doc = db.prepare('SELECT * FROM documentos WHERE id = ?').get(arch.documento_id);
    if (!doc || doc.proveedor_id !== s.refId) return res.status(403).send('Sin permiso');
  }
  const rutaAbs = path.join(UPLOAD_DIR, arch.ruta);
  if (!fs.existsSync(rutaAbs)) return res.status(404).send('Archivo no encontrado en disco');
  res.setHeader('Content-Type', arch.mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(arch.nombre)}"`);
  fs.createReadStream(rutaAbs).pipe(res);
});

app.post('/api/getdocumentfileurl', requiereSesion(), (req, res) => {
  const { archivoId } = req.body || {};
  ok(res, { url: `/api/files/${archivoId}?token=${req.sesion.token}` });
});

// ---------- notificaciones ----------
app.post('/api/listmynotifications', requiereSesion('proveedor'), (req, res) => {
  const rows = db.prepare('SELECT * FROM notificaciones_proveedor WHERE proveedor_id = ? ORDER BY id DESC').all(req.sesion.refId);
  ok(res, {
    notificaciones: rows.map((n) => ({
      id: n.id, documentoId: n.documento_id, tipo: n.tipo, mensaje: n.mensaje,
      leida: n.leida === 1, emailEstado: n.email_estado, creadoEn: n.creado_en,
    })),
    noLeidos: rows.filter((n) => n.leida === 0).length,
  });
});

app.post('/api/marknotificationsread', requiereSesion('proveedor'), (req, res) => {
  db.prepare('UPDATE notificaciones_proveedor SET leida = 1 WHERE proveedor_id = ?').run(req.sesion.refId);
  ok(res, {});
});

app.post('/api/listteamnotifications', requiereSesion('equipo'), (req, res) => {
  const rows = db.prepare('SELECT * FROM notificaciones_equipo ORDER BY id DESC').all();
  ok(res, {
    notificaciones: rows.map((n) => ({
      id: n.id, documentoId: n.documento_id, proveedorId: n.proveedor_id, mensaje: n.mensaje,
      leida: n.leida === 1, emailEstado: n.email_estado, creadoEn: n.creado_en,
    })),
    noLeidos: rows.filter((n) => n.leida === 0).length,
  });
});

app.post('/api/markteamnotificationsread', requiereSesion('equipo'), (req, res) => {
  db.prepare('UPDATE notificaciones_equipo SET leida = 1').run();
  ok(res, {});
});

// Relación general de documentos para el equipo: simplifica la revisión y
// el control de vencimientos (fecha de pago programada).
app.post('/api/relacion', requiereSesion('equipo'), (req, res) => {
  const rows = db.prepare(
    `SELECT d.*, p.razon_social, p.rfc FROM documentos d
     JOIN proveedores p ON p.id = d.proveedor_id ORDER BY d.id DESC`
  ).all();
  ok(res, {
    documentos: rows.map((d) => ({
      id: d.id, proveedor: d.razon_social, rfc: d.rfc, tipo: d.tipo, folio: d.folio,
      uuid: d.uuid, fecha: d.fecha, monto: d.monto, moneda: d.moneda, estatus: d.estatus,
      fechaPago: d.fecha_pago, fechaPagado: d.fecha_pagado,
      numAlertas: JSON.parse(d.alertas || '[]').length, creadoEn: d.creado_en,
    })),
  });
});

// Lista de avisos por correo pendientes (la usa el relevo externo que envía
// los correos vía Muse Mail cuando no hay SMTP). Requiere la clave RELAY_KEY.
app.post('/api/pendingemailnotifications', (req, res) => {
  const { key } = req.body || {};
  if (!process.env.RELAY_KEY || key !== process.env.RELAY_KEY) {
    return falla(res, 'Clave inválida', 403);
  }
  const equipo = db.prepare(
    `SELECT id, mensaje, creado_en FROM notificaciones_equipo WHERE email_estado = 'pendiente' ORDER BY id LIMIT 50`
  ).all();
  const proveedores = db.prepare(
    `SELECT n.id, n.mensaje, n.tipo, n.creado_en, p.email FROM notificaciones_proveedor n
     JOIN proveedores p ON p.id = n.proveedor_id WHERE n.email_estado = 'pendiente' ORDER BY n.id LIMIT 50`
  ).all();
  ok(res, {
    equipoPara: process.env.TEAM_NOTIFY_EMAIL || 'proveedores@lavlujlogistics.com',
    equipo: equipo.map((n) => ({ id: n.id, mensaje: n.mensaje, creadoEn: n.creado_en })),
    proveedores: proveedores.map((n) => ({ id: n.id, mensaje: n.mensaje, tipo: n.tipo, email: n.email, creadoEn: n.creado_en })),
  });
});

// Registro del resultado del envío por correo (lo usa el proceso que envía los correos).
app.post('/api/marknotificationemail', (req, res) => {
  const { notificationId, estado } = req.body || {};
  if (!['enviado', 'error'].includes(estado)) return falla(res, 'Estado inválido');
  db.prepare('UPDATE notificaciones_proveedor SET email_estado = ? WHERE id = ?').run(estado, notificationId || -1);
  ok(res, {});
});

app.post('/api/markteamnotificationemail', (req, res) => {
  const { notificationId, estado } = req.body || {};
  if (!['enviado', 'error'].includes(estado)) return falla(res, 'Estado inválido');
  db.prepare('UPDATE notificaciones_equipo SET email_estado = ? WHERE id = ?').run(estado, notificationId || -1);
  ok(res, {});
});

// SPA: cualquier ruta no-API devuelve la app.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Portal de Proveedores Lavluj escuchando en http://localhost:${PORT}`);
  iniciarTrabajador();
});
