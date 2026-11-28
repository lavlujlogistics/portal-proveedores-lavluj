'use strict';
/**
 * Envío de correos de aviso del portal.
 *
 * Replica el flujo actual (avisos en cola "pendiente"): si hay SMTP
 * configurado (variables SMTP_* en .env), un trabajador interno envía los
 * correos pendientes cada minuto y marca el resultado. Sin SMTP, los avisos
 * quedan en "sin_smtp"/"pendiente" y un proceso externo puede enviarlos y
 * registrar el resultado con los endpoints marknotificationemail /
 * markteamnotificationemail (igual que hoy lo hace el agente vía Muse Mail).
 *
 * Buzón del proyecto: proveedores@lavlujlogistics.com (variable MAIL_FROM /
 * TEAM_NOTIFY_EMAIL).
 */
const nodemailer = require('nodemailer');
const { db } = require('./db');

const TEAM_EMAIL = process.env.TEAM_NOTIFY_EMAIL || 'proveedores@lavlujlogistics.com';
const FROM = process.env.MAIL_FROM || TEAM_EMAIL;

function smtpConfigurado() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function transporter() {
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

async function enviarUno(mail) {
  const t = transporter();
  await t.sendMail({ from: FROM, to: mail.to, subject: mail.subject, text: mail.text });
}

async function procesarCola() {
  if (!smtpConfigurado()) return;
  // Avisos al equipo (subidas nuevas)
  const delEquipo = db.prepare(
    `SELECT n.id, n.mensaje FROM notificaciones_equipo n WHERE n.email_estado = 'pendiente' LIMIT 20`
  ).all();
  for (const n of delEquipo) {
    try {
      await enviarUno({ to: TEAM_EMAIL, subject: 'Portal Lavluj: nuevo documento de proveedor', text: n.mensaje });
      db.prepare(`UPDATE notificaciones_equipo SET email_estado = 'enviado' WHERE id = ?`).run(n.id);
    } catch (e) {
      db.prepare(`UPDATE notificaciones_equipo SET email_estado = 'error' WHERE id = ?`).run(n.id);
      console.error('SMTP equipo:', e.message);
    }
  }
  // Avisos al proveedor (aceptada / rechazada)
  const delProveedor = db.prepare(
    `SELECT n.id, n.tipo, n.mensaje, p.email, d.tipo AS doc_tipo, d.folio
       FROM notificaciones_proveedor n
       JOIN proveedores p ON p.id = n.proveedor_id
       LEFT JOIN documentos d ON d.id = n.documento_id
      WHERE n.email_estado = 'pendiente' LIMIT 20`
  ).all();
  for (const n of delProveedor) {
    try {
      const asunto = n.tipo === 'aceptada'
        ? `Lavluj: tu documento ${n.doc_tipo || ''} folio ${n.folio || ''} fue aceptado`.trim()
        : `Lavluj: tu documento ${n.doc_tipo || ''} folio ${n.folio || ''} fue rechazado`.trim();
      await enviarUno({ to: n.email, subject: asunto, text: n.mensaje });
      db.prepare(`UPDATE notificaciones_proveedor SET email_estado = 'enviado' WHERE id = ?`).run(n.id);
    } catch (e) {
      db.prepare(`UPDATE notificaciones_proveedor SET email_estado = 'error' WHERE id = ?`).run(n.id);
      console.error('SMTP proveedor:', e.message);
    }
  }
}

function iniciarTrabajador() {
  if (!smtpConfigurado()) {
    db.prepare(`UPDATE notificaciones_equipo SET email_estado = 'sin_smtp' WHERE email_estado = 'pendiente'`).run();
    db.prepare(`UPDATE notificaciones_proveedor SET email_estado = 'sin_smtp' WHERE email_estado = 'pendiente'`).run();
    console.log('SMTP no configurado: los avisos por correo quedan en cola (sin_smtp).');
    return;
  }
  setInterval(() => { procesarCola().catch((e) => console.error('Cola de correo:', e.message)); }, 60_000);
  procesarCola().catch(() => {});
  console.log('Trabajador de correo activo (SMTP configurado).');
}

module.exports = { iniciarTrabajador, smtpConfigurado, TEAM_EMAIL };
