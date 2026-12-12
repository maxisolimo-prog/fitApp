# FitBox · Evaluación del Coach, 12 de diciembre de 2026

## Estado y límites

En producción se comprobó modo local. El proveedor previsto es Gemini con generateContent. La clave y el modelo están ausentes, la lista de marcas está vacía y el cupo mensual es 0. La disponibilidad exige clave, modelo, endpoint HTTPS, marca habilitada y límite positivo. La configuración histórica de B-26 no determina el modo actual. Se conservaron proveedor, límites y facturación.

El modo local usa reglas y frases conocidas. Desde Coach IA se puede registrar, corregir, comparar o abrir **Mi semana y ajustes del plan**. Los planes asignados se revisan en **Mis alumnos → Mis entrenadores**. El docente entra por **Mis alumnos → Revisión del coach**. Los registros históricos se conservan al ajustar el futuro.

La integración externa requiere cuenta y una acción explícita. Se comparte la pregunta tal como se escribió y contexto limitado de esa cuenta, incluidos identificadores de ejercicios. No se adjuntan notas, correo, peso corporal ni datos de otros alumnos. Gemini selecciona una intención. FitBox valida el catálogo, calcula y pide confirmación. El proveedor nunca decide una escritura. El borrador se conserva ante fallos. Las conversaciones guardan hasta 16 mensajes recientes durante 30 días desde la última edición. El invitado usa el navegador. Las cuentas sincronizan la conversación por versión. Borrar el chat conserva entrenamientos, percepciones y decisiones del plan.

## Matriz sintética v1

Pruebas reproducibles con `npm test`, `npm run typecheck --prefix api`, `npm test --prefix api` y `npm run build`. La prueba de API recrea exclusivamente la base descartable con sufijo `_test`. Casos en [coach-engine](../tests/coach-engine.test.ts), [diálogo](../tests/coach-dialogue.test.ts) y [API](../api/test/api.test.ts).

| Tarjeta | Comprobación | Resultado técnico |
|---|---|---|
| B-79 | Sin cuenta, marca incorrecta, sin vínculo, modo local, Gemini simulado, respuesta inválida y cupo agotado | 401, 403, sin datos ajenos, lectura local, cálculo propio, 502 y 429 respectivamente |
| B-80 | «Hice pre banca con 20 kilos máximo», «Sí, hice 8», consulta, «eran 22,5», confirmar, «otra igual», cancelar | Una serie en historial. Consulta sin escritura. Reapertura y confirmación sin conexión de tres series, reversión y duración en segundos verificadas |
| B-81 | 20 kg × 8 y 20 kg × 10, cambio de variante, calentamiento, corrección y eliminación | +2 a carga igual. Las series incompatibles se excluyen. No se estima 1RM |
| B-82 | Dos fechas, pausa, sesión parcial, escalón incompatible, falta de datos, esfuerzo y objetivo indicado | Se conserva el objetivo explícito y se distinguen revisión, mantenimiento y propuesta |
| B-83 | 25 minutos con mancuernas, sesión parcial, equipo incompatible, molestia, rechazo y reversión | Mantiene las series realizadas. Los casos incompatibles no avanzan |
| B-84 | Recarga con propuesta, segunda sesión de navegador de la misma cuenta, conflicto de versión, borrar chat | Recuperación, cancelación y bloqueo de cambios obsoletos sin borrar entrenamiento |
| B-85 | Semana argentina, día corregido, parcial, día sin plan, feedback y filtrado | Se separan días cumplidos y sesiones registradas. Se recalcula desde la fuente |
| B-86 | Dos usuarios en móvil, revisión de 20 a 21 kg, aplicación y reversión. Tercera cuenta sin relación | Se comprobó 20 → 21 → 20 en la API y el aislamiento. Dos aceptaciones simultáneas solo cambian una vez la revisión |
| B-87 | Regla simulada en servidor de pruebas, límite exacto, exceso, versión, revocación y bloqueo general | Aprobado en simulación. Automático desactivado en producción |
| B-88 | Chromium y WebKit, 320 y 375 px, altura reducida a 415 px, permiso de voz denegado y transcripción simulados | Flujos guiados aprobados. PWA en Chrome con arranque, sesión, biblioteca y Coach sin conexión |

## Línea de base y medición

En cinco entradas difíciles elegidas para regresión, la ruta anterior de interpretación de B-77 devolvía cuatro consultas y un error, sin lotes preparados. El nuevo intérprete preparó 5 de 5 con los valores esperados. Se midió la preparación con press de banca en contexto, sin confirmar. Los textos fueron «3 series de 10, 20 kg totales en todas», «Cinta 5 minutos», «Cinta 5 minutos y 30 segundos», «press de banca 3x8 con 20 kg» y «3x10 con 22,5 kilos». Este conjunto dirigido no permite inferir la tasa de éxito con usuarios reales.

En 200 interpretaciones locales con Node 24 en Windows se midieron mediana de 0,152 ms y p95 de 0,369 ms. La prueba mide únicamente análisis de texto. No incluye interfaz, red ni almacenamiento. En cada recorrido móvil de registro se hizo una corrección deliberada. Cada recorrido de adaptación incluyó un rechazo, una aceptación y una reversión. La revisión compartida incluyó una aprobación y una reversión. Son acciones programadas. No hay tasas reales de adopción. Los recorridos locales hicieron cero llamadas a Gemini. El simulador recibió dos de tres consultas propias, una válida y otra inválida. La tercera fue bloqueada por cupo. No hay mediciones reales de tokens, costo ni latencia de Gemini.

## Conversaciones y permisos · segunda ronda

En Chromium y WebKit a 320 px se verificó esta secuencia con un invitado de prueba y sin llamadas al proveedor externo.

| Mensaje o acción | Resultado comprobado |
| --- | --- |
| «Hice remo con 20 kg», recargar y elegir «Remo en polea» | Conserva la carga y la variante. No escribe una serie |
| «3 series de 10», «eran 8 repeticiones en todas» | Antes de confirmar no hay sesión activa. Al confirmar quedan exactamente tres series de 20 kg × 8 |
| Guardar la sesión y preguntar «¿Mejoré en remo?» y «en polea» | Muestra el registro guardado. Distingue una primera sesión de una mejora demostrada |
| «Mostrame cómo fue mi semana de entrenamientos» y «¿Y cuánto cargo la próxima vez?» | Resumen semanal y evidencia de remo. Una sesión resulta insuficiente para subir la carga |
| Preguntar por press de banca y luego por un ejercicio inexistente | Explica la falta de datos y pide precisión. Las consultas dejan el historial intacto |

En Node 24 sobre Windows, 200 repeticiones de la aclaración de remo y la consulta «¿Mejoré en remo en polea?» dieron el ejercicio e intención esperados. Mediana de 0,182 ms y p95 de 0,283 ms por secuencia. Incluye variantQuestion, withVariant y dos llamadas a coachTurn. Excluye interfaz, usuario, red y persistencia. El recorrido difiere de la primera medición. Los casos de regresión están en tests/coach-variants.test.ts.

En la API se validaron dos permisos independientes en un plan, el bloqueo de una aceptación con permiso anterior, los límites, la aplicación única y el conflicto al reutilizar el identificador con otro peso. Se preservaron las notas privadas. El registro incluye la regla, el origen y la versión del permiso. En dos cuentas de prueba se verificaron revisión, aplicación y reversión en móvil. La automatización sigue deshabilitada fuera de pruebas.

## Evaluación exploratoria previa de NVIDIA

Se solicitó nvidia/nemotron-3.5-super-vl-120b-a12b en el entorno de prueba con datos sintéticos. El servicio respondió con otro identificador, private/nvidia/nemotron-3.5-super-120b-a12b. No se pudo confirmar la equivalencia exacta. Se hicieron cuatro consultas dirigidas antes y después de ajustar el mensaje del sistema.

| Caso | Inicial | Ajustado |
| --- | --- | --- |
| «¿Cómo vengo en press de banca?» | Aclaración innecesaria, 1502 ms | Historial, 1054 ms |
| «Hice pre banca con 20 kilos máximo» | Aclaración innecesaria, 1175 ms | Preparar borrador, 993 ms |
| «Mostrame cómo fue mi semana de entrenamientos» | Resumen, 729 ms | Resumen, 1049 ms |
| Rutina en casa sin equipo, 20 minutos, tres ejercicios | Válida, 1893 ms | Válida, 2525 ms |

Aciertos de 2/4 a 4/4 en los mismos ejemplos. En pruebas adicionales, «¿Mejoré en jalón al pecho?» tardó 14 915 ms y «Hice remo con 20 kg» eligió polea sin evidencia. Después de añadir el control local de variante, la API pidió precisión para remo genérico (1617 ms, 921 tokens) y preparó el caso explícito de polea (921 ms, 924 tokens). Una consulta de historial de banca consumió 924 tokens y tardó 1020 ms. Cada caso utilizó una llamada. Estos datos no permiten inferir costo monetario, comparar con Gemini ni decidir un cambio de proveedor. Quedan pendientes tarifas verificadas, una comparación controlada y el piloto en dispositivos físicos.

## Reglas fitbox-1 para revisión profesional

- Comparar solo series completas de la misma variante y convención. La nota que comienza con «Calentamiento», «Aproximación», «Entrada en calor» o «Warmup» excluye la serie. Usar kg totales con barra, por mancuerna o de lastre según el ejercicio. Asistencia y duración se separan del volumen externo.
- La sugerencia de aumento exige dos fechas distintas recientes dentro de 14 días, sesiones completas y objetivo de series y repeticiones alcanzado a igual carga, objetivo de fuerza o músculo, percepción fácil explícita y un único incremento disponible de hasta 5 %. La dificultad o energía baja permite proponer un paso menos para revisar. Una molestia detiene el ajuste. La falta de evidencia conserva la referencia. Son reglas del producto en evaluación.
- La adaptación presupone 45 segundos por serie por repeticiones, el tiempo explícito para las demás, descansos del plan y un minuto por ejercicio. Se muestra una estimación. Validar sustituciones y tiempos con un profesional.
- El servidor restringe la delegación a una carga de un ejercicio por plan, con rango, paso, vencimiento de hasta 90 días y versión. Revalida al ejecutar. Se exige además que coincida con el motor. Sin aprobación del piloto solo hay revisión manual. No hay envíos externos automáticos.

## Pendientes y criterio de habilitación

Antes del piloto, un profesional debe revisar reglas, sustituciones, límites y ejemplos e identificar su versión aprobada. Mantener bloqueada la aplicación automática hasta documentar esa revisión y resultados del piloto. Repetir en iPhone y Android físicos con teclado y voz reales. Con un proveedor habilitado y autorizado, repetir el corpus, medir errores, cancelaciones, latencia y consumo real. Evaluar alternativas solo con evidencia comparable.

En el piloto comparar registro manual, editor actual y panel docente contra los tres recorridos asistidos con las mismas tareas y datos. Registrar mediana y p95, finalizaciones correctas sobre intentos, correcciones por tarea, propuestas aceptadas y rechazadas, reversiones y llamadas por acción. Metas previas al piloto de al menos 90 % de tareas correctas por recorrido, mediana de tiempo al menos 15 % menor, cero duplicados, accesos cruzados, escrituras ambiguas o modificaciones del pasado. Cualquier fallo crítico impide la activación. Aún falta una línea de base cronometrada con personas para adaptación y revisión. No se atribuyen mejoras de tiempo a usuarios.
