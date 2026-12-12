import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {coachConfig, generateCoachRoutine, interpretCoach, NVIDIA_MODEL} from './ai-coach.ts';

// Independent evaluation: no connection to FitBox accounts or database.
const envFile=fileURLToPath(new URL('../.env',import.meta.url));
if(existsSync(envFile))process.loadEnvFile(envFile);
const config=coachConfig({...process.env,AI_PROVIDER:'nvidia'});
if(!config.apiKey || !config.apiKey.startsWith('nvapi-')){
  console.error('Falta NVIDIA_API_KEY válida en api/.env o el entorno no es de pruebas.');
  process.exitCode=1;
}else{
  const roles={learner:0,trainer:0};
  const context={level:'Principiante',place:'gimnasio',focus:'fuerza',recent:[['bench-press']]};
  const cases=[
    ['historial','¿Cómo vengo en press de banca?', 'history','bench-press'],
    ['borrador','Hice pre banca con 20 kilos máximo', 'prepare','bench-press'],
    ['semana','Mostrame cómo fue mi semana de entrenamientos', 'weekly',''],
  ] as const;
  let calls=0,passed=0;
  const probe:typeof fetch=async(url,options)=>{
    calls++;
    const response=await fetch(url,options);
    const result=await response.clone().json().catch(()=>null) as {model?:unknown;usage?:{total_tokens?:number}}|null;
    const model=typeof result?.model==='string'&&/^[a-z0-9./_-]{1,100}$/i.test(result.model)?result.model:'sin identificar';
    console.log('HTTP',response.status,'· modelo informado',model,'· tokens',result?.usage?.total_tokens??'sin dato');
    return response;
  };
  console.log('Evaluación con datos sintéticos · '+NVIDIA_MODEL);
  try{
    for(const [name,text,expected,id] of cases){
      const start=performance.now();
      const result=await interpretCoach(config,probe,text,roles,context);
      const ok=result.action===expected&&result.exerciseId===id;
      if(ok)passed++;
      console.log(name,ok?'OK':'REVISAR',result.action,result.exerciseId,Math.round(performance.now()-start)+' ms');
    }
    const start=performance.now();
    const routine=await generateCoachRoutine({
      brand:'fitapp',prompt:'Armá una rutina de cuerpo completo sin equipo para hacer en casa. Usá tres ejercicios por repeticiones.',
      place:'casa-sin-equipo',minutes:20,level:'Principiante'
    },config,probe);
    const ok=routine.exercises.length===3&&routine.exercises.every(e=>!e.durationSeconds&&e.weight===0)&&routine.duration<=20;
    if(ok)passed++;
    console.log('rutina',ok?'OK':'REVISAR',routine.exercises.map(e=>e.exerciseId).join(', '),routine.duration+' min',Math.round(performance.now()-start)+' ms');
  }catch(error){
    const code=error instanceof Error?error.message:'';
    console.error('Prueba interrumpida',/^(provider-\d{3}|provider-result|invalid-intent|invalid-routine|invalid-exercise)$/.test(code)?code:
      error instanceof SyntaxError?'JSON inválido':error instanceof Error&&error.name==='TimeoutError'?'tiempo agotado':'red o respuesta inválida');
  }
  console.log(passed+'/4 casos aprobados · '+calls+' solicitudes');
  if(passed!==4)process.exitCode=1;
}