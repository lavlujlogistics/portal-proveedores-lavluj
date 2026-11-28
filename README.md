# Portal de Proveedores Lavluj — paquete portable para hospedaje propio

Versión autocontenida del portal que hoy vive como Space de Muse
(`portal-de-proveedores-lavluj-prueba`, sin acceso público). Mismo comportamiento
y pantallas, lista para desplegarse en un servidor estándar con **link público**
para los proveedores reales. La inspección completa del Space original (stack,
acciones y modelo de datos) está en [`docs/SPACE-ORIGINAL.md`](docs/SPACE-ORIGINAL.md).

> **Estado:** paquete construido y probado localmente (prueba de humo 18/18:
> registro de equipo y proveedor, subida con XML, bloqueo de UUID duplicado,
> cotejo, pago programado/pagado y avisos). **Nada está contratado ni publicado
> todavía**: falta que Jorge elija hospedaje y aporte la cuenta/tarjeta.

---

## 1. Qué contiene

| Pieza | Detalle |
|---|---|
| `server/` | Node.js + Express. API JSON que replica 1:1 las 23 acciones del Space. |
| `public/` | Pantallas (acceso/registro, panel de proveedor, bandeja de cotejo del equipo) en HTML/CSS/JS sin frameworks. |
| `data/` | Se crea sola al arrancar: `portal.db` (SQLite) + `uploads/` (adjuntos por documento). |
| `Dockerfile`, `docker-compose.yml`, `render.yaml` | Despliegue en contenedor / Render. |
| `.env.example` | Variables de entorno documentadas. |

**Funcionalidad conservada íntegra:** registro/login de proveedores (correo +
contraseña), cuentas del equipo con contraseñas hasheadas (bcrypt; el registro del
equipo se cierra tras la primera cuenta), subida de documentos (factura, carta
porte, nota de crédito, complemento de pago) con PDF/XML/respaldos firmados,
**lector de XML CFDI** (llena folio, UUID, monto, moneda y fecha; compara contra lo
capturado y el RFC; diferencias = alertas; **UUID duplicado bloquea la subida**),
bandeja de cotejo (monto cotejado, aceptar/rechazar con comentario, reabrir),
programación de pagos, estatus **En proceso / En cotejo / Aceptada / Rechazada /
Pago programado / Pagada** con fecha de pago, registro de proveedores con datos
bancarios (banco y CLABE), y **avisos en la app** (proveedor: aceptada/rechazada
con el comentario; equipo: cada subida) con correos en cola.

## 2. Logo oficial (pedido de Jorge, 2026-11-28)

El logo oficial de Lavluj (`LAVLUJ LOGISTICS — SINCE 2013`, fondo rojo) quedó como
asset del paquete en **`public/lavluj-logo.jpg`** (copia de
`~/workspace/user/files/lavluj-logo.jpg`) y se muestra visible en:

- **Pantalla de acceso/registro**: grande (150 px, centrado) sobre el título
  "Portal de Proveedores" — es lo primero que ve el proveedor al entrar.
- **Encabezado dentro del portal**: junto al título, visible en todas las vistas
  (48 px), tanto para proveedores como para el equipo.
- También es el **favicon** de la página.

## 3. Requisitos

- **Runtime:** Node.js 22 (o Docker, cualquier host). Sin build: `npm install && npm start`.
- **Base de datos:** SQLite en un solo archivo (`data/portal.db`) — sin servidor de BD.
- **Almacenamiento:** disco local persistente para `data/` (BD + adjuntos).
  ⚠️ El disco debe ser **persistente**: si el host usa disco efímero, los datos se pierden en cada despliegue.
- **Puerto:** el de la variable `PORT` (las plataformas lo inyectan).
- **Variables de entorno:** ver `.env.example` (`PORT`, `DATA_DIR`, correos y SMTP opcional).

### Correos: cómo se enviarían

Los avisos nacen en la app con el correo en estado **pendiente** (mismo flujo que
hoy). Dos formas de despacharlos:

1. **SMTP propio (recomendado a la larga):** si se llenan `SMTP_HOST/PORT/USER/PASS`,
   el portal envía solo los correos (subidas → `proveedores@lavlujlogistics.com`;
   aceptada/rechazada → correo del proveedor) y marca el resultado. Ojo:
   `proveedores@…` es un **Grupo de Google** (recibe, no envía); para enviar se usa
   una cuenta real del Workspace (p. ej. `administracion@…`) con **contraseña de
   aplicación**, o un servicio transaccional (Amazon SES, SendGrid, Mailgun).
2. **Proceso externo (como hoy):** sin SMTP, los avisos quedan en `sin_smtp` y un
   proceso externo (el agente vía Muse Mail) los envía y registra el resultado con
   los endpoints `marknotificationemail` / `markteamnotificationemail`.

## 4. Opciones de hospedaje (precios revisados el 2026-11-28)

Tipo de cambio de referencia: **≈ $17.5 MXN por USD**.

| Opción | Costo mensual | Qué incluye / notas | Qué se necesita para contratar |
|---|---|---|---|
| **Render (recomendada)** | **≈ US$7.25** (≈ $127 MXN): instancia Starter US$7 (siempre encendida) + disco persistente 1 GB US$0.25 | Despliegue desde el repo/Docker en minutos, HTTPS automático, dominio propio gratis, casi cero administración. El `render.yaml` de esta carpeta ya trae la configuración. | Cuenta en render.com (correo o GitHub) + tarjeta. Subir esta carpeta a un repo (GitHub) o desplegar el Docker. |
| **Railway** | **≈ US$5–8** (≈ $90–140 MXN): plan Hobby US$5 mínimo (incluye US$5 de uso) + consumo por RAM/CPU/volumen (volumen US$0.15/GB) | Igual de sencillo que Render; cobra por uso real, ideal con poco tráfico. Volumen persistente para `data/`. | Cuenta en railway.app + tarjeta (pago post-pago). |
| **VPS Hetzner (el más barato)** | **≈ US$4.60** (≈ $80 MXN): CX22 — 2 vCPU, 4 GB RAM, 40 GB SSD, centros en EE. UU. (Ashburn/Hillsboro) | Control total con `docker-compose.yml` (incluido), pero **hay que administrar el servidor** (actualizaciones, HTTPS con Caddy/Nginx, respaldos). | Cuenta en hetzner.com + tarjeta; puede pedir verificación de identidad. Conocimientos de servidor o que Albert lo administre por SSH. |

**Dominio propio — sí conviene:** `proveedores.lavlujlogistics.com`. El dominio
`lavlujlogistics.com` ya es de Lavluj (Google Workspace): solo hay que crear un
registro DNS (CNAME) apuntando al host elegido — **sin costo extra** — y el portal
queda con dirección profesional y correo alineado. Render y Railway permiten
dominio propio gratis en los planes citados; en VPS se configura en el servidor.

## 5. Despliegue paso a paso (opción recomendada: Render)

1. Jorge crea la cuenta en **render.com** y registra su tarjeta (plan Hobby de
   workspace es $0; se paga solo la instancia).
2. Subir esta carpeta a un repositorio de GitHub (o usar "Deploy a Docker image"
   con el `Dockerfile` incluido).
3. En Render: **New → Blueprint** y seleccionar el repo — el `render.yaml` crea el
   servicio `portal-proveedores-lavluj` (Docker, plan Starter) con el disco
   `portal-data` de 1 GB montado en `/app/data`.
4. Revisar variables de entorno (ya vienen en el `render.yaml`): correos del
   proyecto; SMTP solo si ya se tiene la contraseña de aplicación.
5. Desplegar y abrir la URL `*.onrender.com` que asigne Render: debe verse la
   pantalla de acceso con el logo.
6. **Crear la primera cuenta del equipo** desde la pestaña "Equipo Lavluj" (ese
   registro se cierra solo después de la primera cuenta) — hacerlo de inmediato,
   antes de compartir el link.
7. En Google Admin / DNS de `lavlujlogistics.com`: crear el CNAME
   `proveedores` → el destino que indique Render, y agregarlo en Render como
   dominio personalizado. El link final queda:
   **https://proveedores.lavlujlogistics.com**
8. (Cuando se quiera) Llenar las variables SMTP y reiniciar para que los correos
   salgan solos.

En Railway el flujo es equivalente (New Project → Deploy from repo/Dockerfile →
agregar Volume en `/app/data` → dominio personalizado). En VPS Hetzner:
`docker compose up -d` con esta carpeta y un proxy (Caddy) para HTTPS.

## 6. Qué debe decidir / aportar Jorge

1. **Elegir hospedaje** (recomendado: Render, ≈ US$7.25/mes) y crear la cuenta con
   **su tarjeta** — nadie más debe pagar ni registrar cuentas por él.
2. **Autorizar el registro DNS** del subdominio `proveedores.lavlujlogistics.com`
   (o hacerlo él en su panel de dominio/Google Admin).
3. Decidir el **envío de correos**: empezar con el flujo actual (cola + agente) o
   generar desde ya la **contraseña de aplicación** de una cuenta del Workspace
   para el SMTP.
4. Crear (él o Albert con su visto bueno) la **primera cuenta del equipo** en
   cuanto el portal quede en línea.

## 7. Plan de migración de datos

- **El portal de producción arranca VACÍO.** Los datos del Space son solo de
  prueba y **NO se migran**: proveedor de prueba id 1 (documento rechazado),
  proveedor de prueba id 2 / factura A1024 (aceptada, fue prueba del lector y del
  correo) y la cuenta de equipo de prueba.
- No hay nada que exportar del Space: su base vive en la plataforma de Muse y el
  histórico de pruebas queda documentado en `docs/SPACE-ORIGINAL.md`.
- Arranque real: (1) crear la primera cuenta del equipo, (2) compartir el link a
  los proveedores para que **cada quien cree su cuenta** y suba sus documentos,
  (3) el Space de prueba se queda como respaldo histórico dentro de Muse (no se
  borra sin orden de Jorge).

## 8. Correr localmente (para revisar antes de contratar)

```bash
npm install
npm start          # http://localhost:3000
```

Sin SMTP, el servidor avisa que los correos quedan en cola (`sin_smtp`), igual
que el flujo actual con el agente.
