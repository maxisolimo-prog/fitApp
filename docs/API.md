# API de FitApp

Express 5 + MySQL/MariaDB, en `api/`. Corre en `127.0.0.1:3401` y el front la llama por el mismo origen bajo
`/api` (proxy de `ng serve` con `proxy.conf.json`, y de `scripts/preview.mjs` en el preview y por ngrok).

## Puesta en marcha

```powershell
$env:PATH = 'C:\Users\Usuario\AppData\Roaming\nvm\v24.22.2;' + $env:PATH
cd api
copy .env.example .env   # completar DB_PASSWORD
npm ci
npm run migrate          # también corre solo al iniciar
npm start                # http://127.0.0.1:3401/api/health
npm test                 # usa DB_NAME_TEST y la borra entera antes de empezar
npm run typecheck
```

En esta PC la base es la MariaDB 10.4 de XAMPP, con bases `fitapp` y `fitapp_test` y usuario `fitapp`@`localhost`
(contraseña en `api/.env`, que no se versiona).

## Endpoints

Escrituras sólo con `Content-Type: application/json` (si no, 415): junto con `SameSite=Lax` evita CSRF.

| Método | Ruta | Cuerpo | Respuesta |
| --- | --- | --- | --- |
| GET | `/api/health` | | `{ ok: true }` |
| POST | `/api/auth/register` | `{ email, password }` (6–200 caracteres) | 201 `{ email, revision: 0 }` + cookie · 409 email existente |
| POST | `/api/auth/login` | `{ email, password }` | 200 `{ email, revision }` + cookie · 401 |
| POST | `/api/auth/recovery` | `{ email }` desde un origen HTTPS configurado | 202 para cualquier email válido · 503 si falta configurar la entrega |
| POST | `/api/auth/reset` | `{ token, password }` (6–200 caracteres) | 204 · 422 si el enlace venció o ya se usó |
| POST | `/api/auth/logout` | `{}` | 204; invalida la sesión del navegador |
| GET | `/api/auth/me` | | `{ email, revision }` · 401 |
| GET | `/api/state` | | `{ revision, state }`; `state: null` si la cuenta no tiene datos |
| PUT | `/api/state` | `{ baseRevision, state }` | 200 `{ revision }` · 409 `{ revision, state }` · 422 inválido |
| DELETE | `/api/account` | `{ password }` | 204 · 401 |

`state` usa `FitAppState` v11, definido en `src/app/core/workout-utils.ts`. La migración 014 guarda la altura
opcional y el avance de la configuración del perfil por cuenta. El peso inicial forma parte de `weights`.
El entrenamiento rápido puede sincronizarse como sesión activa vacía hasta que se agrega el primer ejercicio.
Las copias v1–v10 se actualizan al importar. La migración 017 conserva las semanas anteriores en
`previousWeeks` con una fecha de fin exclusiva. El calendario aplica primero las excepciones de fecha.
`partial: true` identifica una sesión que se guardó con series pendientes.
La migración 018 agrega cuatro plantillas por su identificador a bibliotecas que ya existen. Conserva las rutinas propias, el calendario y el historial, y respeta el límite de 200 rutinas.

Al subir la versión hay que reiniciar la API: la que sigue corriendo con el código anterior responde 422 a los
datos nuevos. Conviene publicar primero el front y reiniciar la API después: en el medio, lo peor que pasa es ese
422, sin pérdida, y los cambios se envían cuando la API vuelve.

Una app que todavía no se actualizó manda el estado en una versión anterior. La API lo rechaza con 422 y el
mensaje "Actualizá la app": esa app no puede leer los datos de la versión actual, así que tampoco puede pisarlos.

## Decisiones

- **Sesiones opacas**: token aleatorio de 32 bytes en cookie `fitapp_session` (HttpOnly, `SameSite=Lax`,
  `Path=/api`), con SHA-256 en la base. La sesión y la cookie vencen 30 días después del ingreso. La migración 015
  aplica el plazo a las sesiones anteriores desde su fecha de creación. Cerrar sesión, restablecer la contraseña
  o eliminar la cuenta revoca el acceso antes del vencimiento.
- **Contraseñas** con `crypto.scrypt` (N=16384, r=8, p=1, sal de 16 bytes); los parámetros quedan en el hash para
  poder subirlos. Un email inexistente cuesta lo mismo que una contraseña errónea.
- **Límites**: login 10 intentos por email+IP y 50 por IP cada 15 min; registro 5 por IP por hora; `PUT /api/state`
  120 por usuario cada 10 min; borrar cuenta 5 por usuario cada 15 min. Cuerpos de 16 KB salvo `/api/state` (6 MB,
  coherente con el límite de 5 MB de las copias del front). En memoria, con tope de claves (un
  solo proceso). `trust proxy` sólo para loopback (preview/ngrok).
- **Sincronización por foto completa**: `PUT /api/state` reemplaza los datos del usuario en una transacción con
  `SELECT … FOR UPDATE` sobre su fila, sólo si `baseRevision` coincide. Simple y suficiente para un alumno con
  pocos dispositivos; si crece, pasar a cambios por entidad.
- **Ids exactos**: los ids generados por el cliente son `VARBINARY` (mayúsculas, acentos y espacios cuentan, como en
  el front); el email es `utf8mb4_bin` y se guarda en minúsculas. `sql_mode` estricto en cada conexión.
- **Front**: datos y metadatos de sincronización viven en una sola entrada de `localStorage`; cerrar sesión envía lo
  pendiente y limpia el dispositivo.
- **Catálogo de ejercicios** en código (`seed.ts`), no en tabla: los `exercise_id` se validan contra él.
- **Fechas**: `DATE` para calendario y peso (sin zona horaria, `dateStrings`), `DATETIME(3)` en UTC para sesiones.

## Pendiente para producción

`COOKIE_SECURE=true` bajo HTTPS, usuario de base con permisos mínimos, copias de seguridad, límites compartidos
si hay más de un proceso y registro de errores.

## Recuperación por email

La migración 011 guarda el hash del enlace, que vence en 30 minutos. El cambio consume el enlace,
invalida los otros enlaces y sesiones de la cuenta, y conserva la revisión de sincronización y el historial.

En el servidor, configurar `PASSWORD_RESET_MAIL_KEY` con una clave de envío de Resend, `PASSWORD_RESET_MAIL_FROM`
con un remitente de dominio verificado y `PASSWORD_RESET_ORIGINS` con los orígenes HTTPS separados por coma,
sin barra final. Después del reinicio, comprobar la recepción y el ingreso con una cuenta de QA en ese origen.
Las pruebas automatizadas usan un buzón local y prescinden de credenciales del proveedor.

## Acceso con Google

Configurar un cliente OAuth de tipo aplicación web en Google Cloud. Registrar como URI de redirección cada
origen seguido de `/api/auth/google/callback`. En el servidor, completar `GOOGLE_OAUTH_CLIENT_ID`,
`GOOGLE_OAUTH_CLIENT_SECRET` y `GOOGLE_OAUTH_ORIGINS`. La última variable acepta una lista de orígenes HTTPS
separados por coma. Para desarrollo también admite `http://localhost` o loopback con puerto.

El botón se muestra en los orígenes habilitados. El flujo usa autorización con código, PKCE, estado y nonce,
y solicita solo identidad y email. El identificador de Google se guarda en la migración 013. Si el email ya
pertenece a una cuenta, la vinculación se hace desde esa sesión para conservar su historial.

Los endpoints son `POST /api/auth/google/status`, `POST /api/auth/google/start` con `{ intent }` y
`GET /api/auth/google/callback`. Para una cuenta creada solo con Google, eliminarla requiere confirmar
con la misma identidad. La configuración de producción debe usar un dominio autorizado por el cliente de
[Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect).

## Alumnos y entrenadores

Las migraciones 016 y 019 permiten invitar a un alumno desde Mis alumnos. `POST /api/training/invites` recibe `{"email":"alumno@example.com"}` para restringir el destinatario o `{"mode":"link"}` para crear un enlace de un solo uso sin email. Ambas opciones vencen a los siete días. Solo se almacena el hash del token. Un enlace nuevo dirigido al mismo email reemplaza al anterior. Los enlaces sin email son independientes y se deben enviar en privado.

El enlace abre `#invitacion=…` y ofrece crear cuenta o ingresar. El destinatario autenticado revisa la invitación y confirma el vínculo mediante `POST /api/training/invites/accept`. El primer alumno que acepta consume el enlace en una transacción. El entrenador no puede aceptar su propia invitación. La vinculación no comparte el peso corporal por defecto.

`GET /api/training` devuelve los vínculos de la cuenta y sus asignaciones recientes. El entrenador puede consultar las últimas sesiones completadas de un alumno vinculado y asignarle una rutina, una rutina fija en los días elegidos o su semana tipo. El alumno incorpora las copias cuando las guarda en su panel. Una rutina fija se repite cada semana y modifica únicamente los días elegidos. Las mediciones de peso permanecen privadas hasta que el alumno comparte su medición más reciente con ese entrenador. Al desvincularse se revoca el acceso y se conservan las sesiones y las rutinas que el alumno ya añadió a su cuenta.


### Seguimiento y consultas

La migración 017 registra la aceptación cuando se sincroniza la copia asignada por primera vez.
En planes ya guardados se toma el momento de la migración como inicio del seguimiento porque se desconoce
la fecha de aceptación original. El historial de sesiones se conserva.

- `GET /api/training` incluye en `students[].weekly` las sesiones previstas, completas y parciales de la semana, la próxima fecha y la cantidad de propuestas pendientes. Se cuenta una vez por fecha, con horario de Argentina y desde la aceptación. `?inbox=1` omite la lista de alumnos.
- `POST /api/training/students/:id/assignments` admite una lista opcional `exercises` para adaptar la copia de una rutina individual o recurrente. En un envío grupal cada destinatario tiene su propio `requestId` para reintentos independientes.
- `POST /api/training/trainers/:id/questions` recibe `workoutId` y `question`. Requiere una sesión terminada de esa cuenta y un vínculo activo. Las notas privadas quedan fuera de la consulta.
- `PUT /api/training/questions/:id/reply` recibe `reply`. Solo el profe destinatario puede responder. Cada texto admite hasta 1000 caracteres. Al cortar el vínculo se eliminan sus consultas y respuestas.

## Programa y coach opcional

La versión 7 introdujo el programa opcional y el enlace de sesión a su paso. La migración 008 agrega `training_programs` y columnas del paso en `workouts`. Copias v1–v6 migran sin programa. Programa, avance, pausas y sesión activa se exportan y sincronizan juntos.

La migración 009 agrega el contador mensual de solicitudes de IA. Endpoints y configuración en [COACH-IA.md](COACH-IA.md). El contador no guarda pedidos ni claves. El servicio permanece desactivado sin configuración completa y presupuesto definido.

Configuración de publicación por marca en [PUBLICACION.md](PUBLICACION.md); aún no hay despliegue de producción.


## Cupos persistentes del coach

SQL 010 agrega `ai_daily_usage`, por usuario y fecha UTC. `GET /api/coach/usage` exige cuenta. `POST /api/coach/routine` devuelve saldo actualizado al completar o fallar la llamada al proveedor; errores de cupo son HTTP 429 con `code: daily` o `monthly`. La reserva es atómica y está probada con solicitudes concurrentes. No cambia FitAppState v7.

## Instalaciones nuevas y CI

El runner declara `utf8mb4_unicode_ci` para los CREATE pendientes que no fijan charset. Así las claves VARCHAR de migraciones históricas no heredan un default incompatible de una base nueva. Si la migración 002 está pendiente, retira las dos claves foráneas que usan los IDs, convierte las columnas a `VARBINARY` y restaura ambas relaciones con `ON DELETE CASCADE` antes de registrar la migración. Las migraciones registradas se omiten al reiniciar.

La prueba de integración instala todas las migraciones en una base terminada en `_test`, con default `utf8mb4_general_ci`, y verifica que ambas relaciones queden activas. La instalación limpia y las 20 pruebas de API pasaron en MariaDB 10.11.19 y en MariaDB 10.4 de XAMPP.

La API se prueba con una base descartable y proveedores simulados; CI no recibe claves reales de Gemini. La preparación y el cierre tienen límites de tiempo y liberan el pool incluso si falla una migración.
