'use strict';
/* Portal de Proveedores Lavluj — cliente web (sin frameworks). */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const state = { token: localStorage.getItem('portal_token') || '', rol: '', proveedor: null, usuario: null };

const ETIQUETA_ESTATUS = {
  en_proceso: 'En proceso', en_cotejo: 'En cotejo', aceptada: 'Aceptada',
  rechazada: 'Rechazada', programada: 'Pago programado', pagada: 'Pagada',
};
const ETIQUETA_TIPO = { factura: 'Factura', carta_porte: 'Carta porte', nota_credito: 'Nota de crédito', complemento_pago: 'Complemento de pago' };
const dinero = (m, moneda) => `${moneda || 'MXN'} $${Number(m || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}`;

async function api(action, body = {}) {
  const r = await fetch(`/api/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: state.token, ...body }),
  });
  const data = await r.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor' }));
  if (!data.ok) throw new Error(data.error || 'Error desconocido');
  return data;
}

function mostrarError(form, msg) {
  const el = $('.error', form);
  if (el) { el.textContent = msg; el.hidden = !msg; }
}
function formData(form) { return Object.fromEntries(new FormData(form).entries()); }

// ---------- acceso ----------
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.remove('activa'));
  t.classList.add('activa');
  $('#panel-proveedor').hidden = t.dataset.tab !== 'proveedor';
  $('#panel-equipo').hidden = t.dataset.tab !== 'equipo';
}));

$('#form-login-prov').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = await api('loginprovider', formData(e.target));
    entrar(d.token);
  } catch (err) { mostrarError(e.target, err.message); }
});

$('#form-registro-prov').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = await api('registerprovider', formData(e.target));
    entrar(d.token);
  } catch (err) { mostrarError(e.target, err.message); }
});

$('#form-login-equipo').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = await api('loginlavluj', formData(e.target));
    entrar(d.token);
  } catch (err) { mostrarError(e.target, err.message); }
});

$('#form-registro-equipo').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = await api('registerteamuser', formData(e.target));
    entrar(d.token);
  } catch (err) { mostrarError(e.target, err.message); }
});

async function revisarEquipo() {
  try {
    const d = await fetch('/api/teamstatus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
    $('#form-registro-equipo').hidden = d.existeEquipo;
  } catch { /* sin conexión: se queda el login */ }
}

function entrar(token) {
  state.token = token;
  localStorage.setItem('portal_token', token);
  cargarSesion();
}

async function cargarSesion() {
  if (vistaRestablecerActiva) return; // el enlace de restablecimiento manda
  if (!state.token) { $('#vista-acceso').hidden = false; $('#vista-portal').hidden = true; revisarEquipo(); return; }
  try {
    const d = await api('me');
    if (vistaRestablecerActiva) return; // llegó el enlace mientras cargaba
    state.rol = d.rol;
    state.proveedor = d.proveedor || null;
    state.usuario = d.usuario || null;
    $('#vista-acceso').hidden = true;
    $('#vista-portal').hidden = false;
    $('#panel-prov-main').hidden = d.rol !== 'proveedor';
    $('#panel-equipo-main').hidden = d.rol !== 'equipo';
    $('#usuario-nombre').textContent = d.rol === 'proveedor' ? d.proveedor.razonSocial : (d.usuario.nombre || d.usuario.email);
    $('#usuario-rol').textContent = d.rol === 'proveedor' ? 'Proveedor' : 'Equipo Lavluj';
    if (d.rol === 'proveedor') { llenarPerfil(); await Promise.all([cargarMisDocumentos(), cargarAvisosProv()]); }
    else { await Promise.all([cargarCotejo(), cargarProveedores(), cargarAvisosEquipo()]); }
  } catch {
    state.token = ''; localStorage.removeItem('portal_token');
    $('#vista-acceso').hidden = false; $('#vista-portal').hidden = true; revisarEquipo();
  }
}

$('#btn-salir').addEventListener('click', async () => {
  try { await api('logout'); } catch { /* nada */ }
  state.token = ''; localStorage.removeItem('portal_token');
  location.reload();
});

// ---------- navegación interna ----------
$$('.tab-main').forEach((t) => t.addEventListener('click', () => {
  const main = t.closest('main');
  $$('.tab-main', main).forEach((x) => x.classList.remove('activa'));
  t.classList.add('activa');
  $$('.vista-main', main).forEach((v) => { v.hidden = v.id !== t.dataset.vista; });
  if (t.dataset.vista === 'eq-relacion') cargarRelacion();
}));

// ---------- proveedor ----------
function filaDocumento(d, conProveedor = false, esMio = false) {
  const alertas = (d.alertas && d.alertas.length)
    ? `<div class="alerta">⚠ ${d.alertas.join('<br>⚠ ')}</div>` : '';
  const archivos = (d.archivos || []).map((a) =>
    `${a.clase === 'gps' ? '🛰️ <strong>GPS:</strong> ' : ''}<a href="/api/files/${a.id}?token=${state.token}" target="_blank" rel="noopener">${a.nombre}</a>`).join('<br>');
  const notaCp = (d.xmlDatos && d.xmlDatos.conCartaPorte && d.tipo === 'factura')
    ? '<br><small>con complemento de Carta Porte</small>' : '';
  return `<tr>
    <td>${d.id}</td>
    ${conProveedor ? `<td>${d.proveedor ? `${d.proveedor.razonSocial}<br><small>${d.proveedor.rfc}</small>` : ''}</td>` : ''}
    <td>${ETIQUETA_TIPO[d.tipo] || d.tipo}${notaCp}<br><small>Folio: ${d.folio || '—'}<br>${d.fecha}</small></td>
    <td>${dinero(d.monto, d.moneda)}${d.montoCotejado != null ? `<br><small>Cotejado: ${dinero(d.montoCotejado, d.moneda)}</small>` : ''}<br><small>UUID: ${d.uuid || '—'}</small>${alertas}</td>
    <td><span class="estatus ${d.estatus}">${ETIQUETA_ESTATUS[d.estatus] || d.estatus}</span>
      ${d.fechaPago ? `<br><small>Pago: ${d.fechaPago}</small>` : ''}
      ${d.fechaPagado ? `<br><small>Pagado: ${d.fechaPagado}</small>` : ''}
      ${d.comentarioEquipo ? `<br><small>${d.comentarioEquipo}</small>` : ''}</td>
    <td>${archivos || '—'}</td>
    ${esMio ? `<td>${d.estatus === 'en_proceso' ? `<button class="btn chico" onclick="corregirDoc(${d.id})">Corregir datos</button>` : ''}</td>` : ''}
  </tr>`;
}

async function cargarMisDocumentos() {
  const d = await api('listmydocuments');
  const tabla = $('#tabla-mis-documentos');
  tabla.innerHTML = `<tr><th>#</th><th>Documento</th><th>Monto</th><th>Estatus</th><th>Archivos</th><th></th></tr>` +
    d.documentos.map((x) => filaDocumento(x, false, true)).join('');
  $('#prov-documentos .vacio').hidden = d.documentos.length > 0;
  const badge = $('#badge-avisos');
  badge.hidden = !d.avisosNoLeidos; badge.textContent = d.avisosNoLeidos || '';
  window._misDocs = d.documentos;
}

// Corregir los datos capturados de un documento propio (en proceso) y
// re-validar contra su XML.
window.corregirDoc = (id) => {
  const d = (window._misDocs || []).find((x) => x.id === id);
  if (!d) return;
  const f = $('#form-editar');
  f.id.value = d.id; f.tipo.value = d.tipo; f.folio.value = d.folio || '';
  f.fecha.value = d.fecha; f.monto.value = d.monto; f.moneda.value = d.moneda;
  f.referencia.value = d.referencia || ''; f.notas.value = d.notas || '';
  mostrarError(f, '');
  $('#editar-doc').hidden = false;
  $('#editar-doc').scrollIntoView({ behavior: 'smooth' });
};
$('#btn-cancelar-editar').addEventListener('click', () => { $('#editar-doc').hidden = true; });
$('#form-editar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  try {
    const datos = formData(form);
    datos.id = Number(datos.id); datos.monto = Number(datos.monto);
    const d = await api('editdocument', datos);
    $('#editar-doc').hidden = true;
    await cargarMisDocumentos();
    const quedan = (d.documento.alertas || []).length;
    alert(quedan ? `Datos corregidos. Aún quedan ${quedan} diferencia(s) contra el XML; revísalas en la lista.` : 'Datos corregidos y re-validados: ya no hay diferencias contra el XML.');
  } catch (err) { mostrarError(form, err.message); }
});

const CLASES_ARCHIVO = [
  ['documento', 'Documento (PDF)'], ['xml', 'XML (CFDI)'], ['respaldo_entrega', 'Respaldo de entrega'],
  ['recibo_firmado', 'Recibo firmado'], ['gps', 'Historial GPS'], ['otro', 'Otro'],
];
function agregarFilaArchivo() {
  const cont = $('#archivos-lista');
  if (cont.children.length >= 6) return;
  const div = document.createElement('div');
  div.className = 'archivo-fila';
  div.innerHTML = `<select>${CLASES_ARCHIVO.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
    <input type="file" required>
    <button type="button" class="btn chico peligro">Quitar</button>`;
  $('button', div).addEventListener('click', () => div.remove());
  cont.appendChild(div);
}
$('#btn-agregar-archivo').addEventListener('click', agregarFilaArchivo);

function archivoABase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

$('#form-subir').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  mostrarError(form, '');
  $('.exito', form).hidden = true;
  try {
    const filas = $$('#archivos-lista .archivo-fila');
    if (!filas.length) throw new Error('Agrega al menos un archivo');
    const files = [];
    for (const fila of filas) {
      const input = $('input[type=file]', fila);
      if (!input.files.length) throw new Error('Falta elegir un archivo');
      const f = input.files[0];
      files.push({ clase: $('select', fila).value, nombre: f.name, mime: f.type || 'application/octet-stream', dataBase64: await archivoABase64(f) });
    }
    const gpsInput = $('#archivo-gps');
    if (gpsInput && gpsInput.files.length) {
      const gf = gpsInput.files[0];
      files.push({ clase: 'gps', nombre: gf.name, mime: gf.type || 'application/octet-stream', dataBase64: await archivoABase64(gf) });
    }
    const datos = formData(form);
    datos.monto = Number(datos.monto);
    const d = await api('uploaddocument', { ...datos, files });
    const exito = $('.exito', form);
    exito.textContent = `Documento subido (id ${d.documento.id})${d.documento.xmlEstado === 'leido' ? ' — XML leído y comparado' : ''}. El equipo Lavluj fue avisado.`;
    exito.hidden = false;
    form.reset();
    $('#archivos-lista').innerHTML = ''; agregarFilaArchivo();
    await cargarMisDocumentos();
  } catch (err) { mostrarError(form, err.message); }
});

async function cargarAvisosProv() {
  const d = await api('listmynotifications');
  const ul = $('#lista-avisos');
  ul.innerHTML = d.notificaciones.map((n) =>
    `<li class="${n.leida ? 'leida' : ''}">${n.mensaje}<span class="fecha">${n.creadoEn} · correo: ${n.emailEstado}</span></li>`).join('');
  $('#prov-avisos .vacio').hidden = d.notificaciones.length > 0;
  const badge = $('#badge-avisos');
  badge.hidden = !d.noLeidos; badge.textContent = d.noLeidos || '';
}
$('#btn-marcar-leidos').addEventListener('click', async () => { await api('marknotificationsread'); cargarAvisosProv(); cargarMisDocumentos(); });

function llenarPerfil() {
  const p = state.proveedor;
  if (!p) return;
  $('#perfil-datos').innerHTML = `
    <dt>Razón social</dt><dd>${p.razonSocial}</dd>
    <dt>RFC</dt><dd>${p.rfc}</dd>
    <dt>Correo</dt><dd>${p.email}</dd>`;
  const f = $('#form-perfil');
  f.contacto.value = p.contacto || ''; f.telefono.value = p.telefono || '';
  f.banco.value = p.banco || ''; f.clabe.value = p.clabe || '';
}
$('#form-perfil').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const d = await api('updateproviderprofile', formData(e.target));
    state.proveedor = d.proveedor;
    $('.exito', e.target).hidden = false;
  } catch (err) { mostrarError(e.target, err.message); }
});

// ---------- equipo Lavluj ----------
async function cargarCotejo() {
  const estatus = $('#filtro-estatus').value;
  const d = await api('listalldocuments', estatus ? { estatus } : {});
  const tabla = $('#tabla-cotejo');
  tabla.innerHTML = `<tr><th>#</th><th>Proveedor</th><th>Documento</th><th>Monto</th><th>Estatus</th><th>Archivos</th><th></th></tr>` +
    d.documentos.map((x) => filaDocumento(x, true).replace('</tr>', `<td><button class="btn chico" onclick="verDetalle(${x.id})">Cotejar</button></td></tr>`)).join('');
  $('#eq-cotejo .vacio').hidden = d.documentos.length > 0;
  window._docs = d.documentos;
}
$('#filtro-estatus').addEventListener('change', cargarCotejo);

window.verDetalle = (id) => {
  const d = (window._docs || []).find((x) => x.id === id);
  if (!d) return;
  const cont = $('#detalle-doc');
  const xml = d.xmlDatos ? `<p><strong>Datos del XML:</strong> folio ${d.xmlDatos.folio || '—'} · UUID ${d.xmlDatos.uuid || '—'} · ${dinero(d.xmlDatos.monto, d.xmlDatos.moneda)} · ${d.xmlDatos.fecha} · RFC emisor ${d.xmlDatos.rfcEmisor || '—'}${d.xmlDatos.conCartaPorte ? ' · trae complemento de Carta Porte' : ''}</p>` : '';
  const alertas = (d.alertas || []).length ? `<p class="alerta">⚠ ${d.alertas.join('<br>⚠ ')}</p>` : '<p>Sin diferencias contra lo capturado.</p>';
  cont.innerHTML = `<h3>Documento ${d.id} — ${ETIQUETA_TIPO[d.tipo]} folio ${d.folio || 's/f'} (${d.proveedor ? d.proveedor.razonSocial : ''})</h3>
    ${xml}${alertas}
    <div class="acciones-doc">
      <label>Monto cotejado <input type="number" step="0.01" id="det-monto" value="${d.montoCotejado != null ? d.montoCotejado : d.monto}"></label>
      <label>Comentario <input type="text" id="det-comentario" maxlength="500" value=""></label>
      <button class="btn chico" onclick="accionDoc(${d.id},'en_cotejo')">En cotejo</button>
      <button class="btn chico primario" onclick="accionDoc(${d.id},'cotejar')">Aceptar (cotejar)</button>
      <button class="btn chico peligro" onclick="accionDoc(${d.id},'rechazar')">Rechazar</button>
      <button class="btn chico" onclick="accionDoc(${d.id},'reabrir')">Reabrir</button>
      <button class="btn chico" onclick="releerXml(${d.id})">Re-leer XML</button>
    </div>
    <div class="acciones-doc">
      <label>Fecha de pago <input type="date" id="det-fecha-pago" value="${d.fechaPago || ''}"></label>
      <button class="btn chico" onclick="programarPago(${d.id})">Programar pago</button>
      <button class="btn chico primario" onclick="marcarPagado(${d.id})">Marcar pagada</button>
      <button class="btn chico" onclick="document.querySelector('#detalle-doc').hidden = true">Cerrar</button>
    </div>
    <p class="error" id="det-error" hidden></p>`;
  cont.hidden = false;
  cont.scrollIntoView({ behavior: 'smooth' });
};

async function detalleError(msg) { const el = $('#det-error'); if (el) { el.textContent = msg; el.hidden = false; } }
window.accionDoc = async (id, accion) => {
  try {
    await api('reviewdocument', { id, accion, montoCotejado: Number($('#det-monto').value), comentario: $('#det-comentario').value });
    $('#detalle-doc').hidden = true; await cargarCotejo();
  } catch (err) { detalleError(err.message); }
};
window.programarPago = async (id) => {
  try { await api('schedulepayment', { id, fechaPago: $('#det-fecha-pago').value }); $('#detalle-doc').hidden = true; await cargarCotejo(); }
  catch (err) { detalleError(err.message); }
};
window.marcarPagado = async (id) => {
  try { await api('markpaid', { id }); $('#detalle-doc').hidden = true; await cargarCotejo(); }
  catch (err) { detalleError(err.message); }
};
window.releerXml = async (id) => {
  try { await api('reparsedocumentxml', { id }); await cargarCotejo(); const d = (window._docs || []).find((x) => x.id === id); if (d) window.verDetalle(id); }
  catch (err) { detalleError(err.message); }
};

window.cambiarCorreo = async (id, actual) => {
  const nuevo = prompt(`Correo actual: ${actual}\nEscribe el correo nuevo del proveedor:`);
  if (!nuevo) return;
  try {
    const r = await api('updateprovideremail', { proveedorId: id, email: nuevo });
    alert(`Correo actualizado: ${r.anterior} → ${r.proveedor.email}\nEl proveedor ya puede entrar con el correo nuevo (su contraseña no cambia).`);
    await cargarProveedores();
  } catch (err) { alert(err.message); }
};

// Confirmación dentro de la página, no confirm() nativo: la automatización
// del navegador descarta los diálogos nativos y nunca se generaba el enlace.
let restablecimientoProveedorId = null;

function cerrarRestablecimiento() {
  restablecimientoProveedorId = null;
  $('#restablecimiento-enlace').value = '';
  $('#restablecimiento-confirmacion').hidden = true;
  $('#restablecimiento-resultado').hidden = true;
  $('#restablecimiento-error').hidden = true;
  $('#restablecimiento-exito').hidden = true;
  $('#restablecimiento-panel').hidden = true;
}

window.restablecerContrasena = (id) => {
  const p = (window._proveedores || []).find((x) => x.id === id);
  if (!p) return;
  restablecimientoProveedorId = id;
  $('#restablecimiento-texto').textContent = `¿Generar un enlace de restablecimiento para ${p.razonSocial} (${p.email})?`;
  $('#restablecimiento-enlace').value = '';
  $('#restablecimiento-confirmacion').hidden = false;
  $('#restablecimiento-resultado').hidden = true;
  $('#restablecimiento-error').hidden = true;
  $('#restablecimiento-exito').hidden = true;
  $('#btn-confirmar-restablecimiento').disabled = false;
  $('#restablecimiento-panel').hidden = false;
  $('#restablecimiento-panel').scrollIntoView({ behavior: 'smooth' });
  $('#btn-confirmar-restablecimiento').focus();
};

$('#btn-cancelar-restablecimiento').addEventListener('click', cerrarRestablecimiento);

$('#btn-confirmar-restablecimiento').addEventListener('click', async () => {
  if (restablecimientoProveedorId === null) return;
  const id = restablecimientoProveedorId;
  const boton = $('#btn-confirmar-restablecimiento');
  boton.disabled = true;
  $('#restablecimiento-error').hidden = true;
  try {
    const r = await api('generateproviderresetlink', { proveedorId: id });
    restablecimientoProveedorId = null;
    $('#restablecimiento-texto').textContent = `Para ${r.proveedor.razonSocial} (${r.proveedor.email}). Vence: ${new Date(r.venceEn).toLocaleString('es-MX')}.`;
    $('#restablecimiento-enlace').value = `${location.origin}${r.enlaceRuta}`;
    $('#restablecimiento-confirmacion').hidden = true;
    $('#restablecimiento-resultado').hidden = false;
    $('#restablecimiento-exito').hidden = true;
    $('#restablecimiento-panel').hidden = false;
    $('#restablecimiento-panel').scrollIntoView({ behavior: 'smooth' });
    $('#restablecimiento-enlace').select();
  } catch (err) {
    const error = $('#restablecimiento-error');
    error.textContent = err.message;
    error.hidden = false;
  } finally { boton.disabled = false; }
});

$('#btn-copiar-restablecimiento').addEventListener('click', async () => {
  const input = $('#restablecimiento-enlace');
  input.select();
  try { await navigator.clipboard.writeText(input.value); }
  catch { document.execCommand('copy'); }
  $('#restablecimiento-exito').hidden = false;
});
$('#btn-cerrar-restablecimiento').addEventListener('click', cerrarRestablecimiento);

async function cargarProveedores() {
  const d = await api('listproviders');
  window._proveedores = d.proveedores;
  $('#tabla-proveedores').innerHTML = `<tr><th>#</th><th>Razón social</th><th>RFC</th><th>Correo</th><th>Contacto</th><th>Teléfono</th><th>Banco</th><th>CLABE</th><th>Acciones</th></tr>` +
    d.proveedores.map((p) => `<tr><td>${p.id}</td><td>${p.razonSocial}</td><td>${p.rfc}</td><td>${p.email}</td><td>${p.contacto || '—'}</td><td>${p.telefono || '—'}</td><td>${p.banco || '—'}</td><td>${p.clabe || '—'}</td><td><button class="btn chico" onclick="cambiarCorreo(${p.id}, '${p.email}')">Cambiar correo</button> <button class="btn chico" onclick="restablecerContrasena(${p.id})">Restablecer contraseña</button></td></tr>`).join('');
  $('#eq-proveedores .vacio').hidden = d.proveedores.length > 0;
}

// ---------- usuarios del equipo ----------
$('#form-nuevo-usuario').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  mostrarError(form, '');
  $('.exito', form).hidden = true;
  try {
    const d = await api('addteamuser', formData(form));
    const exito = $('.exito', form);
    exito.textContent = `Usuario creado: ${d.usuario.nombre} (${d.usuario.email}). Ya puede entrar con su correo y contraseña.`;
    exito.hidden = false;
    form.reset();
  } catch (err) { mostrarError(form, err.message); }
});

// ---------- relación y vencimientos (equipo) ----------
function diasPara(fechaPago) {
  if (!fechaPago) return null;
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const f = new Date(`${fechaPago}T00:00:00`);
  return Math.round((f - hoy) / 86400000);
}

function filaRelacion(d, conDias) {
  const dias = diasPara(d.fechaPago);
  const diasTxt = conDias && dias !== null
    ? (dias < 0 ? `<strong style="color:#b00020">vencida hace ${-dias} d</strong>`
      : dias === 0 ? '<strong style="color:#b00020">vence HOY</strong>'
      : `en ${dias} d`) : '';
  return `<tr><td>${d.id}</td><td>${d.proveedor}<br><small>${d.rfc}</small></td>` +
    `<td>${ETIQUETA_TIPO[d.tipo] || d.tipo}<br><small>Folio: ${d.folio || '—'} · ${d.fecha}</small></td>` +
    `<td>${dinero(d.monto, d.moneda)}${d.numAlertas ? `<br><small>⚠ ${d.numAlertas} alerta(s)</small>` : ''}</td>` +
    `<td><span class="estatus ${d.estatus}">${ETIQUETA_ESTATUS[d.estatus] || d.estatus}</span></td>` +
    `<td>${d.fechaPago || '—'}${diasTxt ? `<br>${diasTxt}` : ''}${d.fechaPagado ? `<br><small>Pagado: ${d.fechaPagado}</small>` : ''}</td>` +
    `<td><small>${(d.creadoEn || '').slice(0, 10)}</small></td></tr>`;
}

async function cargarRelacion() {
  const d = await api('relacion');
  const docs = d.documentos || [];
  window._relacion = docs;
  const porEstatus = {};
  for (const x of docs) {
    if (!porEstatus[x.estatus]) porEstatus[x.estatus] = { n: 0, mxn: 0, usd: 0 };
    porEstatus[x.estatus].n += 1;
    if (x.moneda === 'USD') porEstatus[x.estatus].usd += Number(x.monto) || 0;
    else porEstatus[x.estatus].mxn += Number(x.monto) || 0;
  }
  $('#relacion-resumen').innerHTML = Object.entries(porEstatus).map(([e, t]) =>
    `<span class="estatus ${e}">${ETIQUETA_ESTATUS[e] || e}: ${t.n} · ${dinero(t.mxn, 'MXN')}${t.usd ? ` + ${dinero(t.usd, 'USD')}` : ''}</span>`
  ).join(' ') || 'Sin documentos.';
  const cab = `<tr><th>#</th><th>Proveedor</th><th>Documento</th><th>Monto</th><th>Estatus</th><th>Fecha de pago</th><th>Subido</th></tr>`;
  const porVencer = docs.filter((x) => x.fechaPago && x.estatus !== 'pagada' && x.estatus !== 'rechazada' && diasPara(x.fechaPago) <= 7)
    .sort((a, b) => a.fechaPago.localeCompare(b.fechaPago));
  $('#tabla-por-vencer').innerHTML = cab + porVencer.map((x) => filaRelacion(x, true)).join('');
  $('#sin-por-vencer').hidden = porVencer.length > 0;
  const ordenados = [...docs].sort((a, b) => (a.fechaPago || '9999').localeCompare(b.fechaPago || '9999') || b.id - a.id);
  $('#tabla-relacion').innerHTML = cab + ordenados.map((x) => filaRelacion(x, false)).join('');
  $('#eq-relacion .vacio:last-of-type').hidden = docs.length > 0;
}

$('#btn-exportar-csv').addEventListener('click', () => {
  const docs = window._relacion || [];
  const esc = (v) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  const filas = [['ID', 'Proveedor', 'RFC', 'Tipo', 'Folio', 'UUID', 'Fecha', 'Monto', 'Moneda', 'Estatus', 'Fecha de pago', 'Fecha pagado', 'Alertas', 'Subido'].join(',')];
  for (const d of docs) {
    filas.push([d.id, d.proveedor, d.rfc, d.tipo, d.folio, d.uuid, d.fecha, d.monto, d.moneda, d.estatus, d.fechaPago || '', d.fechaPagado || '', d.numAlertas, d.creadoEn].map(esc).join(','));
  }
  const blob = new Blob(['\ufeff' + filas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'relacion-portal-lavluj.csv';
  a.click();
  URL.revokeObjectURL(a.href);
});

async function cargarAvisosEquipo() {
  const d = await api('listteamnotifications');
  $('#lista-avisos-eq').innerHTML = d.notificaciones.map((n) =>
    `<li class="${n.leida ? 'leida' : ''}">${n.mensaje}<span class="fecha">${n.creadoEn} · correo: ${n.emailEstado}</span></li>`).join('');
  $('#eq-avisos .vacio').hidden = d.notificaciones.length > 0;
  const badge = $('#badge-avisos-eq');
  badge.hidden = !d.noLeidos; badge.textContent = d.noLeidos || '';
}
$('#btn-marcar-leidos-eq').addEventListener('click', async () => { await api('markteamnotificationsread'); cargarAvisosEquipo(); });

// ---------- restablecer contraseña (enlace de un solo uso) ----------
// El token viene en el fragmento (#) de la dirección: no se manda al servidor
// al abrir la página y solo viaja en el cuerpo al guardar la contraseña nueva.
let tokenRestablecimiento = '';
let vistaRestablecerActiva = false;
function revisarEnlaceRestablecimiento() {
  // Tolerante a lo que un cliente de correo le pegue o codifique al fragmento,
  // sin aflojar el token: 43 caracteres base64url exactos, ni uno más.
  let fragmento = location.hash || '';
  try { fragmento = decodeURIComponent(fragmento); } catch { /* se usa tal cual */ }
  const m = fragmento.match(/[#&]restablecer=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/);
  const esRuta = /^\/restablecer\/?$/.test(location.pathname);
  if (!m && !esRuta) return false;
  vistaRestablecerActiva = true;
  tokenRestablecimiento = m ? m[1] : '';
  $('#vista-acceso').hidden = true;
  $('#vista-portal').hidden = true;
  $('#vista-restablecer').hidden = false;
  const form = $('#form-restablecer');
  $$('input, button[type="submit"]', form).forEach((el) => { el.disabled = !m; });
  // Si el correo recortó el enlace, se dice aquí; nunca se cae en el login.
  mostrarError(form, m ? '' : 'El enlace llegó incompleto. Pide uno nuevo al equipo Lavluj.');
  return true;
}
// El portal puede ya estar abierto en el teléfono: tocar el enlace del correo
// a veces solo cambia el fragmento (o restaura la página de la caché) sin
// recargar, y antes eso dejaba el login en pantalla.
window.addEventListener('hashchange', revisarEnlaceRestablecimiento);
window.addEventListener('pageshow', revisarEnlaceRestablecimiento);

$('#form-restablecer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  mostrarError(form, '');
  const datos = formData(form);
  if (datos.password !== datos.confirmacion) { mostrarError(form, 'Las contraseñas no coinciden'); return; }
  try {
    const r = await fetch('/api/resetproviderpassword', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetToken: tokenRestablecimiento, password: datos.password }),
    });
    const d = await r.json().catch(() => ({ ok: false, error: 'Respuesta inválida del servidor' }));
    if (!d.ok) throw new Error(d.error || 'Error desconocido');
    tokenRestablecimiento = '';
    state.token = ''; localStorage.removeItem('portal_token');
    history.replaceState(null, '', '/');
    form.reset();
    $$('input, button[type="submit"]', form).forEach((el) => { el.disabled = true; });
    const exito = $('.exito', form);
    exito.textContent = 'Contraseña actualizada. Ya puedes iniciar sesión con tu correo y tu contraseña nueva.';
    exito.hidden = false;
    $('#btn-ir-acceso').hidden = false;
  } catch (err) { mostrarError(form, err.message); }
});
$('#btn-ir-acceso').addEventListener('click', () => location.reload());

// ---------- arranque ----------
agregarFilaArchivo();
if (!revisarEnlaceRestablecimiento()) cargarSesion();
