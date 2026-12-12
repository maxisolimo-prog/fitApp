# Indicadores del superadministrador de FitBox

El panel de lectura se abre desde Perfil y datos o en [Usuarios y actividad](https://cloud.fitbox.temacy.ar/#admin). Las cifras superiores se calculan sobre toda la base de esta instalación, excluyendo administradores e invitados. Cada tarjeta abre su segmento del directorio. La búsqueda filtra la lista y conserva los indicadores generales.

## Qué conviene mirar cada semana

1. **Personas que entrenaron.** Cuentas distintas con una sesión guardada en los últimos siete días, incluido hoy en Buenos Aires. Es el indicador principal porque representa el uso de la función central. Comparar con los siete días anteriores y revisar el total de sesiones.
2. **Retención semanal.** De quienes entrenaron en los siete días anteriores, proporción que volvió a entrenar en los últimos siete. Abrir el segmento para identificar quién volvió. Con pocos casos, mirar los conteos junto al porcentaje.
3. **Primer entrenamiento.** Proporción de cuentas vigentes con alguna sesión guardada. Si aumentan las altas y quedan cuentas sin registros, revisar cómo se elige y completa la primera rutina. Este indicador incluye todo el historial disponible.
4. **Constancia.** De quienes entrenaron en los últimos siete días, proporción que registró sesiones en al menos dos fechas distintas. Dos sesiones el mismo día cuentan como un solo día.
5. **Crecimiento y seguimiento.** Ver altas de los últimos siete días y separar a quienes nunca entrenaron de quienes tienen historial y llevan siete días sin sesiones. Los perfiles de profesor y alumno se derivan de vínculos actuales, de modo que pueden superponerse.

Se incluyen entrenamientos guardados parciales y los importados según fecha de finalización. Se omiten sesiones abiertas y fechas futuras. Son métricas del historial disponible. Importar o eliminar información puede cambiar períodos previos. Un guion indica que falta denominador. Comparar a la misma hora dado que el día en curso todavía está abierto.

## Operación

La app visible informa presencia al abrirse y cada 30 segundos. El panel muestra una cuenta en línea si registra una señal durante los últimos 90 segundos con sesión válida. Entrenando es una aproximación por ejercicio en pantalla con interacción reciente o descanso en curso. Los dispositivos de una misma cuenta se consolidan. Activos hoy usa la última señal desde medianoche, incluso si la persona después cerró sesión. La medición empieza al instalar esta versión. Clientes viejos, invitados y uso sin conexión no generan señal.

El directorio distingue «Sesión iniciada» (alguna sesión vigente sin señal reciente) y «Sin sesión» (ninguna sesión vigente). Solo las señales recientes cuentan para «En línea». La última actividad se conserva al cerrar sesión.

El indicador de IA informa el estado del servicio, la cantidad de solicitudes consumidas, el límite, el saldo y la renovación del cupo mensual compartido. Lee el contador de reservas, incluidas las que fallaron tras iniciar la consulta. Abrir el panel no consume cupo.

## Acceso

La migración 020 agrega permisos por ID de usuario, actividad y registro de aperturas. La API exige cuenta con permiso explícito y confirmación de contraseña válida por 15 minutos en esa sesión. El botón Bloquear panel cancela la autorización de esa sesión. Cerrar sesión también la invalida. La contraseña se vuelve a comprobar, sin segundo factor independiente. El registro de accesos conserva ID y hora de apertura. Eliminar la cuenta borra el permiso y una cuenta nueva con el mismo correo no lo hereda.

El panel nunca necesita leer notas, peso, mensajes ni series individuales. Las consultas de directorio viajan en el cuerpo de la petición. Los permisos se administran en el servidor y no se pueden pedir desde el registro de usuario.
