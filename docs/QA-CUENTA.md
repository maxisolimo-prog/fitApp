# Cuenta y persistencia del progreso

Revisión del 21 de noviembre de 2026. La comparación se basa en documentación pública y capturas de producto. La verificación de FitApp usa cuentas ficticias y MariaDB de pruebas.

## Benchmarking

| Producto | Cuenta y continuidad | Progreso |
| --- | --- | --- |
| Strong | Registro por correo y sincronización del historial entre dispositivos. Ofrece recuperación de contraseña. [Strong Cloud](https://help.strongapp.io/article/143-strong-account) · [Recuperación](https://help.strongapp.io/article/119-manage-strong-account) | Historial y gráficos por ejercicio. Permite consultar mediciones corporales a lo largo del tiempo. [Ficha del ejercicio](https://help.strongapp.io/article/237-about-exercise-detail) · [Mediciones](https://help.strongapp.io/article/238-add-measurements) |
| Hevy | Correo o usuario y contraseña. Al entrar en otro dispositivo recupera entrenamientos, rutinas y perfil. Ofrece recuperación por correo. [Acceso](https://help.hevyapp.com/hc/en-us/articles/34462203494679-Login-Options-Explained-Email-Password-Google-and-Apple-Sign-In) · [Recuperación](https://help.hevyapp.com/hc/en-us/articles/34895051242903-Forgot-my-password-How-to-recover-or-change-a-password) | Estadísticas por períodos, sesiones, duración, volumen, series y récords. Registra peso corporal por separado. [Estadísticas](https://help.hevyapp.com/hc/en-us/articles/35702030346903-Hevy-Statistics-Explained-Track-Your-Training-Progress-and-Muscle-Growth) · [Mediciones](https://help.hevyapp.com/hc/en-us/articles/34462134138775-How-to-Record-Body-Measurements-and-Progress-Photos) |
| Fitness Online | El diario almacena resultados de los entrenamientos. [Sitio oficial](https://fitnessonline.app/en/) | Las capturas del producto muestran evolución del peso corporal y distribución muscular. [Captura de progreso](competencia/fitness-online-09-peso-y-distribucion-muscular.png) |
| FitApp | Cuenta opcional con correo y contraseña en **Perfil y datos → Cuenta**. El estado se sincroniza con MariaDB por cuenta y revisión. [Contrato de API](API.md) | Evolución por ejercicio, lastre separado del peso corporal, historial, tiempo de cardio, volumen y mapa muscular semanal. El peso corporal tiene un registro por fecha. [Recorrido de QA](PLAN-2026-11-21.md#recorrido-de-qa) |

En FitApp se guardan las series, sesiones y mediciones. El cliente calcula el progreso a partir de esos registros, por lo que leer la misma revisión en otro dispositivo debe reconstruir los mismos valores. La prioridad propuesta es recuperar la contraseña por correo antes de publicar cuentas de producción. Después conviene graficar el peso corporal por fecha y mostrar la evolución de cada ejercicio desde la sesión guardada.

## Casos de prueba

Abrir la demo con el perfil **Atleta QA** y usar correos únicos de `example.com`. Para simular un segundo dispositivo sin datos, abrir la raíz del mismo dominio de QA en otro perfil de navegador. La API automatizada requiere una base descartable terminada en `_test`.

| Caso | Pasos | Resultado esperado |
| --- | --- | --- |
| QA-01 · Alta e ingreso | Crear una cuenta por email y contraseña. Cerrar sesión, ingresar con el correo en mayúsculas y recargar. | Una sola cuenta guarda el correo normalizado. La sesión válida devuelve acceso al mismo perfil. |
| QA-02 · Errores de acceso | Probar correo inválido, contraseña corta, alta duplicada y contraseña incorrecta. Repetir intentos fallidos en el servidor de pruebas. | Alta inválida 400, duplicada 409, credenciales incorrectas 401 y límite 429. |
| QA-03 · Estadísticas en otro dispositivo | Sincronizar la muestra. Abrir la misma cuenta desde un navegador nuevo. Consultar Dominadas, Cinta y Peso corporal. | Se restauran tres sesiones de dominadas con 0, 2,5 y 6,25 kg de lastre, 24 repeticiones y 150 kg de volumen con lastre en la última. Cardio conserva 20 minutos y la última medición corporal es 75,2 kg. |
| QA-04 · Aislamiento entre cuentas | Guardar historial con la cuenta A. Ingresar con la cuenta B usando los mismos IDs locales de rutina. Volver a A. | B solo ve sus registros y A conserva su historial. El API exige sesión para leer o guardar. |
| QA-05 · Dos dispositivos guardan a la vez | Abrir la misma cuenta en dos clientes y modificar la misma medición desde la misma revisión. Enviar ambos cambios en paralelo. | Una actualización se confirma. La otra recibe 409 y la copia vigente. La base conserva una sola revisión completa. |
| QA-06 · Sin conexión y reconexión | Con una cuenta sincronizada, simular pérdida de red, guardar un cambio local y restablecer la conexión. | El cambio sigue en el dispositivo, queda pendiente y se sube al volver la conexión. |
| QA-07 · Sesión persistente | Ingresar, cerrar y reabrir el navegador. Cerrar sesión desde Cuenta e intentar usar la cookie anterior. | Al volver se conserva el acceso. Después de salir, la cookie anterior recibe 401. |
| QA-08 · Baja de una cuenta de QA | Solicitar la baja con contraseña incorrecta y luego con la correcta. Verificar la cuenta y sus registros asociados. | La primera solicitud se rechaza. La segunda elimina la cuenta y las relaciones del servidor. |
| QA-09 · Recuperación de contraseña | Pedir recuperación con un correo de prueba, usar el enlace e ingresar con la nueva contraseña. | Verificado con buzón local y MariaDB 10.11.19. El enlace vence, se consume una sola vez y la cuenta conserva sus estadísticas. Pendiente comprobar la entrega desde el proveedor con un remitente verificado. |
| QA-10 · Cargar peso por chat | Abrir **Inicio → Coach IA**, escribir `peso 62kilos` y tocar **Ver evolución del peso**. | La medición de hoy muestra 62 kg. Si ya había una medición de hoy, se actualiza la misma fila. |
| QA-11 · Cargar y guardar una sesión por chat | Escribir `dominadas 3 serian 10 5 4`, recargar y guardar con **Guardar sesión**. Repetir con otro entrenamiento y escribir `Guardá mi sesión`. | Las tres series conservan 10, 5 y 4 repeticiones al recargar. Ambas formas de guardar pasan la sesión al historial. Si la cantidad de series anunciada difiere, el chat pide los valores que faltan. |
| QA-12 · Recuperar sesión y peso en otro navegador | Crear una cuenta ficticia con los registros de QA-10 y QA-11. Ingresar en un perfil nuevo y escribir `¿Cómo voy?` en el chat. | La sesión aparece en Historial, la última medición muestra 62 kg y el resumen usa los registros de la cuenta. |
| QA-13 · Completar repeticiones por chat | Escribir `hice press banca 3 series de 30kilos`. Responder primero `8 y 6` y después `8, 8 y 6`. Guardar sesión. | El chat reconoce press de banca y los 30 kg, pide las tres repeticiones y deja la sesión intacta con una respuesta incompleta. El historial muestra tres series de 8, 8 y 6 repeticiones con 30 kg cada una. |
| QA-14 · Revisar y guardar dictado | Usar **Dictar mensaje** y decir «hice tres series de press banca con treinta kilos». Revisar y enviar el borrador. Dictar «ocho, ocho y seis», enviar y guardar. | El campo muestra el nombre y los números normalizados. El dictado queda editable hasta tocar **Enviar**. El historial recibe las tres series con 30 kg. Si se deniega el micrófono, se conserva el texto que ya estaba escrito. |

QA-01 a QA-08 quedaron verificados. Pasaron 121 pruebas de la app y 23 de la API con MariaDB 10.11.19. En el recorrido con dos navegadores, el segundo mostró la serie de 7,5 kg registrada en el primero y las cinco mediciones de peso. La reconexión se comprobó con red simulada. QA-09 quedó en Próximas mejoras. [Tablero de FitApp](https://app.asana.com/1/1218158297074103/project/1220742089470114)

QA-10 a QA-12 se verificaron el 22 de noviembre en la demo de Cloudflare, con un navegador móvil simulado y un segundo perfil de escritorio. Pasaron 127 pruebas de la app y 25 de la API.

QA-13 y QA-14 se verificaron en la demo de Cloudflare. En QA-14 el navegador recibió transcripciones simuladas y se comprobaron la revisión del texto, el permiso denegado y el guardado. Pasaron 130 pruebas de la app.
