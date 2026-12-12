# Revisión de pantallas de FitApp

21 de noviembre de 2026. Recorrí 26 pantallas y estados del perfil ficticio Atleta QA en Chromium a 320, 390 y 1280 px. Revisé capturas, medí el ancho de la página y comprobé los flujos con la versión publicada en QA. El recorrido no generó errores de JavaScript. La revisión cubre la marca FitApp en navegador emulado.

## Prioridad para el próximo ciclo

1. **Corregir la lectura y el desborde.** El Historial de Dominadas muestra texto claro sobre una tarjeta blanca, con un contraste medido de **1,09:1** en el texto principal y **2,16:1** en el secundario. En 320 px, Calendario mensual ensancha la página a **362 px** y Biblioteca a **336 px**.
2. **Acercar el registro durante la sesión.** En modo enfocado, el video deja los campos de la primera serie fuera de la vista inicial a 390 px. El botón **Terminar y guardar** queda al pie de la página en ambos modos.
3. **Hacer visible la cuenta.** En el perfil móvil, **Crear cuenta** queda debajo del formulario personal, a unos **990 px** del inicio de la página en la muestra. Dar acceso directo a ingreso y alta, y agregar recuperación de contraseña. El caso de recuperación ya está definido en QA-09.

## Pantalla por pantalla

| Pantalla | Lo que observé | Mejora para verificar |
| --- | --- | --- |
| **Inicio** | Una sesión activa aparece en la tarjeta de reanudación, en el acceso flotante y como acción de la rutina de hoy. | Usar **Continuar sesión** como acción principal mientras haya una activa. En descanso, mostrar la próxima sesión planificada. Verificar que los accesos alternativos no tapen controles. |
| **Mis rutinas** | El programa ocupa la primera vista móvil antes de que aparezcan el buscador y la lista. | Mostrar el próximo paso del programa en un resumen compacto. Dejar la búsqueda de rutinas visible antes del primer desplazamiento. |
| **Programa** | La próxima sesión, su técnica y el progreso están disponibles. Las acciones de edición, pausa, eliminación y detalle compiten por el mismo espacio. | Dejar **Empezar siguiente sesión** visible y agrupar las acciones de gestión. Probar que el paso completado se conserve al editar o pausar. |
| **Detalle de rutina** | El botón fijo **Empezar**, la carga inicial y la evolución ya están disponibles. Dentro de la fila, el lastre previsto puede confundirse con el último registrado. | Separar **Carga inicial** y **Última sesión** en la rutina y explicar qué valor se precarga al entrenar. Mantener Técnica y Evolución al alcance. |
| **Editor de rutina** | La estructura permite ajustar series, repeticiones, tiempo y descanso. En una rutina larga, **Guardar rutina** queda abajo. | Mantener el guardado a mano, enfocar la primera fila con error y conservar el aviso de cambios sin guardar. Probar una rutina de ocho ejercicios en celular. |
| **Agendar** | El formulario aparece después del calendario. El contexto del día se entiende al llegar abajo. | Abrir el formulario junto al día elegido o en una hoja con fecha y rutina visibles. Al guardar, volver al día y conservar el modo Semana o Mes. |
| **Calendario semanal** | La semana tipo ocupa la primera sección y desplaza las fechas reales. | Arrancar con la semana que se está consultando y agrupar los cambios recurrentes bajo **Editar semana tipo**. Distinguir los cambios de un solo día. |
| **Calendario mensual** | La grilla no entra en 320 px. Parte de la última columna se extiende fuera de la tarjeta. | Hacer que entren los siete días, conservar fecha seleccionada y verificar estados de entrenamiento, planificación y descanso con alternativas al color. |
| **Sesión en curso** | Las dos vistas comparten valores y progreso. En modo enfocado, el video y los controles previos ocupan el área donde se necesita editar la primera serie. | Mostrar la primera serie antes de la demostración, ofrecer la técnica bajo demanda y dejar el guardado accesible. Probar carga decimal, descanso, recarga y cambios de vista. |
| **Cambiar ejercicio** | Las alternativas se agrupan por movimiento y músculo. El cambio se aplica al tocar una fila. | Identificar en cada alternativa qué serie quedará pendiente y destacar **Deshacer** tras aplicar el cambio. Verificar que la primera serie completada conserve ejercicio y carga. |
| **Mi progreso** | Los totales, el volumen, el peso y el mapa se muestran antes del historial. | Agregar accesos visibles a **Historial** y **Peso corporal**. Permitir consultar sesiones por período sin cambiar la definición de las métricas. |
| **Mapa muscular semanal** | La figura y la tabla de series principales y de apoyo ya se complementan. | Mantener las etiquetas de la tabla y mostrar desde el encabezado la cantidad de sesiones del período. Cuando el período esté vacío, ofrecer volver a la semana actual. |
| **Sesión guardada** | El detalle tiene récords, series, comentarios y hora. El nombre del ejercicio es texto de tabla. | Abrir **Evolución** desde el ejercicio y devolver al mismo registro al cerrar. Para las sesiones con cardio y fuerza, mostrar tiempo registrado y volumen con sus etiquetas. |
| **Biblioteca** | Algunas filas crecen más que el ancho disponible a 320 px. Buscar `triceps` devuelve cero resultados. Desde una ficha, Atrás del navegador saltó a Calendario, que era la sección previa. | Ajustar texto en filas largas, aceptar búsquedas sin tildes y devolver a la lista con sus filtros, desplazamiento y foco tanto desde el botón como con Atrás. |
| **Ficha de ejercicio** | Resumen y Técnica muestran la demostración. Evolución ya ofrece lastre, repeticiones y una tabla con valores. En Historial hay texto claro sobre fondo claro. | Corregir el fondo y el texto del historial. Diferenciar Resumen y Técnica, conservar datos accesibles en Evolución y ampliar el botón de retorno móvil, medido en 36 × 36 px. |
| **Perfil y cuenta** | En escritorio la cuenta se ve junto al perfil. En móvil queda detrás de los cinco campos de perfil. | Agregar **Ingresar** y **Crear cuenta** en la primera vista y mostrar con claridad cuándo el progreso está guardado en el dispositivo o sincronizado. |
| **Tus datos e instalación** | Copia, importación e instalación ya están agrupadas en el perfil. | Indicar fecha de última sincronización o cambios pendientes. Al importar, mostrar cuántas sesiones y mediciones contiene la copia antes de confirmar. |

## Pantallas nuevas propuestas

| Pantalla | Para qué sirve | Criterio de aceptación |
| --- | --- | --- |
| **Recuperar contraseña** | Volver a entrar con el correo cuando se olvidó la contraseña. | Solicitar enlace, mostrar confirmación y manejar enlace usado o vencido. Ingresar con la nueva contraseña y recuperar el historial original. Vincular con QA-09. |
| **Peso corporal** | Consultar el historial completo de mediciones y su evolución por fecha. | Entrar desde Mi progreso, elegir 4 o 12 semanas, ver las cinco mediciones de QA y corregir una fecha manteniendo una medición por día. Diferenciar kg corporales y kg de lastre. |
| **Entrenamiento rápido** | Registrar lo que se hace en el gimnasio cuando no hay una rutina preparada. | Empezar desde Inicio, agregar ejercicios, registrar series y retomar tras recargar. Guardar el entrenamiento en el historial y ofrecer convertirlo en rutina como acción aparte. |

## Tarjetas en Asana

- [B-36 · Legibilidad del historial en la ficha de ejercicio](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765494951174)
- [B-37 · Calendario mensual sin desborde y edición por día](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765570501325)
- [B-38 · Biblioteca a 320 px y regreso a los resultados](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765570529251)
- [B-39 · Registrar series y terminar la sesión a un toque](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765159403451)
- [B-40 · Acceso visible a la cuenta y recuperación de contraseña](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765220090586)
- [B-41 · Una acción principal en Inicio](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765285976112)
- [B-42 · Encontrar una rutina sin perder de vista el programa](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765570529187)
- [B-43 · Guardar rutinas largas desde cualquier fila](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765286069084)
- [B-44 · Historial y evolución desde Mi progreso](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765570361933)
- [B-45 · Nueva pantalla de evolución del peso corporal](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765159403387)
- [B-46 · Nueva pantalla para entrenamiento rápido](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765495071230)
- [B-47 · Estado de sincronización y vista previa de una copia](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765159378579)
- [B-48 · Sustitución de ejercicio con contexto y deshacer](https://app.asana.com/1/1218158297074103/project/1220742089470114/task/1220765570492158)

## Implementación y verificación, 22 de noviembre de 2026

- **B-36.** Historial verificado en Biblioteca y sesión a 320 y 390 px. El contraste mínimo medido fue 7,70:1 en FitApp, 9,01:1 en Qivox y 7,20:1 en Fitness Group. Los retornos alcanzan 44 × 44 px.
- **B-37.** Mes mantiene las siete columnas a 320 px. Guardar un descanso desde Mes y volver a asignar una rutina desde Semana conservó la fecha, el modo y la semana tipo.
- **B-38.** Biblioteca mantiene 320 px y reconoce `  TRICEPS  `. Atrás del navegador y el botón de la ficha devuelven a la consulta, los filtros, el scroll y el foco anteriores.
- **B-39.** El primer campo y Terminar y guardar están visibles a 320 y 390 px en lista y modo enfocado. Probé técnica bajo demanda, recarga durante descanso y guardado de una sola serie con 7,5 kg de lastre.

Las 121 pruebas de la app y el build de producción pasaron. Las verificaciones de pantalla usaron el túnel temporal de QA y su perfil ficticio.

- **B-44.** Mi progreso incorpora un acceso directo al Historial y filtros de 4 semanas, 12 semanas y Todo. En QA una sesión mixta mostró 430 kg de volumen y 20 min registrados. La ficha de Evolución volvió al ejercicio de la sesión guardada con foco, también usando Atrás del navegador.
- **B-45.** Peso corporal incorpora gráfico y mediciones por fecha. En QA editar a 74,95 kg conservó el ID y la fecha y se recuperó desde un segundo navegador mediante la cuenta. Verifiqué las cinco mediciones, el rango ampliado y los estados vacío y de una sola medición en móvil y escritorio. Pasaron las 122 pruebas de la app y el build.
