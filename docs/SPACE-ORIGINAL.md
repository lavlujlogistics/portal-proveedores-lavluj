# Inspección del Space original (2026-11-28)

Space: **`portal-de-proveedores-lavluj-prueba`** — tipo `web_fullstack`, dentro de la
cuenta de Muse de Jorge, **sin link público** (`share.shared = false`): solo se abre
desde su cuenta de Muse; los proveedores reales no pueden entrar. Versión viva: **v2**
(v1 = creación del portal; v2 = agregado del lector automático de XML).

## Stack del Space (plataforma Muse)

- Frontend servido por el runtime de Muse (SPA) + capa de datos/acciones del propio
  runtime (base de datos administrada por la plataforma, no exportable directamente).
- Las operaciones se exponen como **acciones** invocables (`artifact.invoke_action`).
- El código fuente del Space no es exportable como proyecto; por eso esta carpeta
  (`portal-proveedores-deploy/`) **reconstruye fielmente** el comportamiento y las
  pantallas con un stack estándar portable: **Node.js 22 + Express + SQLite
  (better-sqlite3) + disco local para adjuntos**, sin servicios externos obligatorios.

## Acciones del Space y su equivalente en la versión portable

Todas se invocan como `POST /api/<acción>` con JSON; la sesión viaja en el campo
`token` (igual que en el Space).

| Acción del Space | Qué hace |
|---|---|
| `teamstatus` | Dice si ya existe al menos una cuenta del equipo (para mostrar crear cuenta o iniciar sesión). |
| `registerteamuser` | Crea una cuenta del equipo Lavluj. **Solo se permite cuando aún no existe ninguna**; después el registro se cierra. |
| `loginlavluj` | Inicia sesión del equipo (correo + contraseña). |
| `registerprovider` | Crea la cuenta del proveedor (razón social, RFC, correo, contraseña; contacto, teléfono, banco y CLABE opcionales) y abre su sesión. |
| `loginprovider` | Inicia sesión del proveedor. |
| `logout` | Cierra la sesión indicada. |
| `me` | Devuelve la sesión actual: rol y, si es proveedor, sus datos de cuenta. |
| `updateproviderprofile` | Actualiza contacto, teléfono, banco y CLABE del proveedor. |
| `uploaddocument` | Sube un documento (factura, carta_porte, nota_credito, complemento_pago) con 1–6 archivos en base64 (clases: documento, xml, respaldo_entrega, recibo_firmado, otro; máx. ~14 MB por archivo). Captura: tipo, fecha, monto, moneda (MXN/USD), folio, UUID, referencia, notas. Al subir con XML: se lee el CFDI y se comparan datos; **UUID duplicado bloquea la subida**. |
| `listmydocuments` | Documentos del proveedor con sesión: estatus y fecha de pago, + conteo de avisos no leídos. |
| `listalldocuments` | Todos los documentos para el equipo, con filtro opcional por estatus. |
| `listproviders` | Cuentas de proveedores registradas (vista del equipo). |
| `reviewdocument` | Cotejo del equipo: registra monto cotejado y comentario; acciones `en_cotejo`, `cotejar` (aceptar), `rechazar`, `reabrir`. Al aceptar/rechazar se genera el aviso al proveedor. |
| `schedulepayment` | Programa la fecha de pago de un documento aceptado. |
| `markpaid` | Marca como pagado un documento con pago programado. |
| `reparsedocumentxml` | Re-lee el XML de un documento: re-extrae datos del CFDI, recalcula diferencias y detecta UUID en otro documento. |
| `getdocumentfileurl` | URL para ver/descargar un adjunto validando la sesión (en la versión portable: `GET /api/files/:id?token=…`, con control de propiedad). |
| `listmynotifications` / `marknotificationsread` | Avisos del proveedor (aceptada/rechazada con el comentario del equipo), recientes primero, con no leídos. |
| `listteamnotifications` / `markteamnotificationsread` | Avisos de subidas nuevas para el equipo, con conteo de no leídos. |
| `marknotificationemail` / `markteamnotificationemail` | Registran el resultado del envío por correo de un aviso (`enviado`/`error`). En el Space los llama la tarea externa que envía el correo vía Muse Mail; en la versión portable los usa el proceso que envíe los correos cuando no hay SMTP propio. |

## Modelo de datos (reconstruido de las acciones y del comportamiento probado)

- **proveedores**: id, razón social, RFC, correo (único), hash de contraseña
  (en el Space, hasheadas por la plataforma; en la portable, bcrypt), contacto,
  teléfono, banco, CLABE.
- **equipo**: id, nombre, correo (único), hash de contraseña. Registro abierto solo
  para la primera cuenta.
- **sesiones**: token opaco, rol (proveedor/equipo), referencia a la cuenta.
- **documentos**: id, proveedor, tipo (factura/carta_porte/nota_credito/
  complemento_pago), folio, UUID, fecha, monto, moneda, referencia, notas,
  estatus (`en_proceso` → `en_cotejo` → `aceptada`/`rechazada` → `programada` →
  `pagada`; `reabrir` regresa a `en_proceso`), monto cotejado, comentario del
  equipo, fecha de pago programada, fecha de pagado, estado del XML
  (sin_xml/leido/error), datos extraídos del XML y lista de **alertas** de cotejo.
- **archivos**: documento, clase (documento/xml/respaldo_entrega/recibo_firmado/
  otro), nombre, MIME, tamaño (en el Space los guarda la plataforma; en la portable,
  disco local bajo `data/uploads/<documentoId>/`).
- **notificaciones_proveedor**: documento, tipo (aceptada/rechazada), mensaje con el
  comentario del equipo, leída, estado del correo (pendiente/enviado/error).
- **notificaciones_equipo**: documento, proveedor, mensaje de subida, leída, estado
  del correo.

## Reglas del lector de XML (verificadas en la prueba del 2026-11-28)

- Extrae folio (Serie+Folio), UUID del timbre, monto (Total; en complementos de
  pago, el **TotalPagos** del complemento Pago 2.0), moneda, fecha y RFC del emisor.
- Compara contra lo capturado por el proveedor y contra el RFC de su cuenta: cada
  diferencia se muestra como **alerta** en la lista, el detalle y la bandeja de cotejo.
- **UUID duplicado bloquea** la subida, nombrando el documento anterior.
- Los datos del XML llenan folio/UUID/monto/moneda/fecha del documento.

## Correos (flujo actual en el Space)

Los avisos nacen con el correo en estado **pendiente**; hoy un agente los envía vía
Muse Mail desde/hacia **proveedores@lavlujlogistics.com** (Grupo de Google creado
el 2026-11-28; miembros: jorge.lavin@ y administracion@) y registra el resultado con
`mark*notificationemail`. Flujo probado en ambos sentidos el 2026-11-28 (aviso de
subida al equipo y aceptación al proveedor de la factura de prueba A1024).

## Datos de prueba existentes en el Space (NO se migran)

- Proveedor de prueba id 1 (JORGE ALBERTO LAVIN MUNOZ, RFC LAMJ7407134V1) con el
  documento id 1 (factura) — **rechazado** (su PDF era la factura A-10313 por
  $66,500 y su XML era VFAC2 por $15,000: no correspondían).
- Proveedor de prueba id 2 (TRANSPORTES DE PRUEBA ALBERT SA DE CV, RFC
  TPR010101AA1) con el documento id 2, folio A1024 — **aceptado** (prueba del lector
  XML y del correo de aceptación).
- La cuenta del equipo es la de Jorge (jorge.lavin@lavlujlogistics.com).

El portal de producción **arranca vacío** (ver plan de migración en el README).
