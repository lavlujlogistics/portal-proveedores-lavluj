'use strict';
/**
 * Base de datos SQLite del Portal de Proveedores Lavluj.
 * Un solo archivo (data/portal.db). Sin servicios externos.
 */
const path = require('path');
const fs = require('fs');

// better-sqlite3 (nativo, rápido) con respaldo al SQLite integrado de Node
// (node:sqlite, Node >= 22) por si el binario nativo no está disponible.
function abrirDb(ruta) {
  try {
    const Better = require('better-sqlite3');
    return new Better(ruta);
  } catch {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(ruta);
  }
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = abrirDb(path.join(DATA_DIR, 'portal.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS proveedores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  razon_social TEXT NOT NULL,
  rfc TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  contacto TEXT NOT NULL DEFAULT '',
  telefono TEXT NOT NULL DEFAULT '',
  banco TEXT NOT NULL DEFAULT '',
  clabe TEXT NOT NULL DEFAULT '',
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS equipo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sesiones (
  token TEXT PRIMARY KEY,
  rol TEXT NOT NULL CHECK (rol IN ('proveedor','equipo')),
  ref_id INTEGER NOT NULL,
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Enlaces de restablecimiento de contraseña de proveedor (2026-12-17).
-- Solo se guarda el SHA-256 del token, nunca el token en claro. Un solo uso,
-- vencimiento corto y marcas de uso/invalidación en milisegundos (sin zonas).
CREATE TABLE IF NOT EXISTS restablecimientos_proveedor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  creado_por INTEGER REFERENCES equipo(id),
  creado_en_ms INTEGER NOT NULL,
  vence_en_ms INTEGER NOT NULL,
  usado_en_ms INTEGER,
  invalidado_en_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_restablecimiento_proveedor ON restablecimientos_proveedor(proveedor_id);

CREATE TABLE IF NOT EXISTS documentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('factura','carta_porte','nota_credito','complemento_pago')),
  folio TEXT NOT NULL DEFAULT '',
  uuid TEXT NOT NULL DEFAULT '',
  fecha TEXT NOT NULL,
  monto REAL NOT NULL,
  moneda TEXT NOT NULL DEFAULT 'MXN' CHECK (moneda IN ('MXN','USD')),
  referencia TEXT NOT NULL DEFAULT '',
  notas TEXT NOT NULL DEFAULT '',
  estatus TEXT NOT NULL DEFAULT 'en_proceso'
    CHECK (estatus IN ('en_proceso','en_cotejo','aceptada','rechazada','programada','pagada')),
  monto_cotejado REAL,
  comentario_equipo TEXT NOT NULL DEFAULT '',
  fecha_pago TEXT,
  fecha_pagado TEXT,
  xml_estado TEXT NOT NULL DEFAULT 'sin_xml' CHECK (xml_estado IN ('sin_xml','leido','error')),
  xml_datos TEXT NOT NULL DEFAULT '',
  alertas TEXT NOT NULL DEFAULT '[]',
  creado_en TEXT NOT NULL DEFAULT (datetime('now')),
  actualizado_en TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_doc_uuid ON documentos(uuid);
CREATE INDEX IF NOT EXISTS idx_doc_proveedor ON documentos(proveedor_id);
CREATE INDEX IF NOT EXISTS idx_doc_estatus ON documentos(estatus);

CREATE TABLE IF NOT EXISTS archivos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  documento_id INTEGER NOT NULL REFERENCES documentos(id) ON DELETE CASCADE,
  clase TEXT NOT NULL CHECK (clase IN ('documento','xml','respaldo_entrega','recibo_firmado','gps','otro')),
  nombre TEXT NOT NULL,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  ruta TEXT NOT NULL,
  tamano INTEGER NOT NULL DEFAULT 0,
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notificaciones_proveedor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  documento_id INTEGER REFERENCES documentos(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('aceptada','rechazada')),
  mensaje TEXT NOT NULL DEFAULT '',
  leida INTEGER NOT NULL DEFAULT 0,
  email_estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (email_estado IN ('pendiente','enviado','error','sin_smtp')),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notificaciones_equipo (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  documento_id INTEGER REFERENCES documentos(id),
  proveedor_id INTEGER REFERENCES proveedores(id),
  mensaje TEXT NOT NULL DEFAULT '',
  leida INTEGER NOT NULL DEFAULT 0,
  email_estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (email_estado IN ('pendiente','enviado','error','sin_smtp')),
  creado_en TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Migración 2026-12-03: agregar la clase 'gps' (historial GPS del viaje) a la
// tabla archivos. El CHECK no se puede alterar en SQLite: si la tabla ya
// existía con el CHECK anterior, se reconstruye conservando los datos.
(() => {
  const fila = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'archivos'").get();
  if (fila && fila.sql && !fila.sql.includes("'gps'")) {
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec(`
      BEGIN;
      CREATE TABLE archivos_nueva (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        documento_id INTEGER NOT NULL REFERENCES documentos(id) ON DELETE CASCADE,
        clase TEXT NOT NULL CHECK (clase IN ('documento','xml','respaldo_entrega','recibo_firmado','gps','otro')),
        nombre TEXT NOT NULL,
        mime TEXT NOT NULL DEFAULT 'application/octet-stream',
        ruta TEXT NOT NULL,
        tamano INTEGER NOT NULL DEFAULT 0,
        creado_en TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO archivos_nueva (id, documento_id, clase, nombre, mime, ruta, tamano, creado_en)
        SELECT id, documento_id, clase, nombre, mime, ruta, tamano, creado_en FROM archivos;
      DROP TABLE archivos;
      ALTER TABLE archivos_nueva RENAME TO archivos;
      COMMIT;`);
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
})();

module.exports = { db, DATA_DIR, UPLOAD_DIR };
