# Evaluación de NVIDIA Nemotron en FitBox

Modelo [nvidia/nemotron-3.5-super-vl-120b-a12b](https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b/modelcard). El nombre se puede definir en NVIDIA_MODEL y se usa el modelo indicado arriba si se omite. La prueba de compatibilidad se hizo con ese modelo. El adaptador usa [Chat Completions de NVIDIA](https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3_5-super-vl-120b-a12b-infer), autorización Bearer y respuestas con esquema JSON para intenciones y rutinas. Se usa texto. El cliente nunca recibe la clave.

## Prueba aislada

1. Guardá una clave de prueba en la variable NVIDIA_API_KEY del entorno local o de `api/.env`. Ese archivo está excluido de Git. No pegues la clave en capturas, comandos ni tickets.
2. Desde la raíz ejecutá `npm run test:nvidia --prefix api`. No hace falta cambiar el proveedor de la app. Hace hasta cuatro solicitudes al servicio con datos ficticios. No abre la base de FitBox ni usa su contador de solicitudes. Se aplican los límites de la cuenta de pruebas de NVIDIA.
3. Revisá los resultados por caso. Se espera que identifique una consulta de historial de press de banca, un borrador del mismo ejercicio a partir del dictado «pre banca», un informe semanal y una rutina de tres ejercicios sin equipo. Una respuesta HTTP exitosa por sí sola no aprueba el caso.

## Prueba local de la interfaz

Usá una cuenta de prueba en un entorno local. Para elegir el proveedor definí `AI_PROVIDER=nvidia` al iniciar la API. Se conservan los límites y las marcas existentes. Es necesario que AI_BRANDS incluya fitapp y que AI_MONTHLY_REQUEST_LIMIT sea positivo. En producción o con COOKIE_SECURE=true, el adaptador de evaluación queda bloqueado. Quitá AI_PROVIDER y reiniciá la API para volver a la configuración previa.

En Coach IA, las frases reconocidas por FitBox siguen siendo locales. Si una pregunta necesita interpretación, se identifica al proveedor y se pide confirmación antes de enviarla. El servidor valida la acción y calcula las métricas. En el generador, la rutina devuelta se valida contra el catálogo, el lugar, las cargas y el tiempo. Los errores o una respuesta incompleta no dan permiso para guardar datos.

Las pruebas de `npm test --prefix api` simulan el proveedor. No consumen solicitudes de NVIDIA. Para la evaluación con credenciales usá únicamente el comando explícito de prueba aislada.