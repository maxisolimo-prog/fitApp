import test from 'node:test';
import assert from 'node:assert/strict';
import {coachConfig,coachEnabled,coachProvider,interpretCoach,generateCoachRoutine,NVIDIA_ENDPOINT,NVIDIA_MODEL} from '../src/ai-coach.ts';

const env={AI_PROVIDER:'nvidia',NVIDIA_API_KEY:'nvapi-synthetic',AI_API_KEY:'another-test',GEMINI_API_KEY:'gemini-test',
  AI_MODEL:'wrong-model',AI_ENDPOINT:'https://example.invalid',AI_MONTHLY_REQUEST_LIMIT:'5',AI_BRANDS:'fitapp,qivox'};
const config=coachConfig(env);
const roles={learner:0,trainer:0};
const message=(content:object,finish_reason='stop')=>Response.json({choices:[{finish_reason,message:{content:JSON.stringify(content)}}]});

test('NVIDIA Build · configuración local aislada de Gemini y de otras marcas',()=>{
  assert.equal(config.endpoint,NVIDIA_ENDPOINT);
  assert.equal(config.model,NVIDIA_MODEL);
  assert.equal(coachConfig({...env,NVIDIA_MODEL:'  '}).model,NVIDIA_MODEL);
  assert.equal(coachConfig({...env,NVIDIA_MODEL:'nvidia/test-model'}).model,'nvidia/test-model');
  assert.equal(coachEnabled(coachConfig({...env,NVIDIA_MODEL:'https://example.invalid'}),'fitapp'),false);
  assert.equal(config.apiKey,env.NVIDIA_API_KEY);
  assert.match(coachProvider(config),/NVIDIA/);
  assert.ok(coachEnabled(config,'fitapp'));
  assert.equal(coachEnabled(config,'qivox'),false);
  for(const patch of [{NVIDIA_API_KEY:''},{AI_MONTHLY_REQUEST_LIMIT:'0'},{NODE_ENV:'production'},{COOKIE_SECURE:'true'},{AI_PROVIDER:'typo'}]){
    assert.equal(coachEnabled(coachConfig({...env,...patch}),'fitapp'),false);
  }
  assert.equal(coachConfig({AI_ENDPOINT:NVIDIA_ENDPOINT,GEMINI_API_KEY:'gemini-test'}).apiKey,'');
  assert.equal(coachConfig({GEMINI_API_KEY:'gemini-test'}).apiKey,'gemini-test');
});

test('NVIDIA · chat estructurado, respuesta válida y autorización solo en la cabecera',async()=>{
  const expected={action:'history',exerciseId:'bench-press'};
  const result=await interpretCoach(config,async(url,init)=>{
    assert.equal(url,NVIDIA_ENDPOINT);
    assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer nvapi-synthetic');
    const body=JSON.parse(String(init?.body));
    assert.equal(body.model,NVIDIA_MODEL);
    assert.equal(body.chat_template_kwargs.enable_thinking,false);
    assert.equal(body.stream,false);
    assert.equal(body.response_format.type,'json_schema');
    const input=JSON.parse(body.messages[1].content);
    assert.equal(input.catalog['Press de banca'],'bench-press');
    assert.equal(input.prompt,'¿Cómo vengo en press de banca?');
    assert.ok(body.response_format.json_schema.schema.properties.exerciseId.enum.includes('bench-press'));
    assert.deepEqual(body.response_format.json_schema.schema.required,['action','exerciseId']);
    assert.doesNotMatch(String(init?.body),/nvapi-|another-test|gemini-test/);
    return message(expected);
  },'¿Cómo vengo en press de banca?',roles,null);
  assert.deepEqual(result,expected);
});

test('NVIDIA · una carga sin variante sigue pendiente aunque el modelo haya elegido equipo',async()=>{
  const guessed={action:'prepare',exerciseId:'seated-row'};
  const infer=(prompt:string)=>interpretCoach(config,async()=>message(guessed),prompt,roles,null);
  assert.deepEqual(await infer('Hice remo con 20 kg'),{action:'clarify',exerciseId:''});
  assert.deepEqual(await infer('Hice remo en polea con 20 kg'),guessed);
});

test('NVIDIA · rechaza escritura, ejercicio desconocido, salida truncada, cancelación y errores',async()=>{
  for(const invalid of [{action:'write',exerciseId:'bench-press'},{action:'prepare',exerciseId:'fake'},
    {action:'weekly',exerciseId:'bench-press'},{action:'weekly',exerciseId:'',weight:42}]){
    await assert.rejects(interpretCoach(config,async()=>message(invalid),'consulta',roles,null));
  }
  await assert.rejects(interpretCoach(config,async()=>message({},'length'),'consulta',roles,null));
  for(const status of [401,429,503]){
    await assert.rejects(interpretCoach(config,async()=>new Response('privado',{status}),'consulta',roles,null),new RegExp('provider-'+status));
  }
  await assert.rejects(interpretCoach(config,async(_url,init)=>{init?.signal?.throwIfAborted();return message({});},'consulta',roles,null,AbortSignal.abort()),{name:'AbortError'});
});

test('NVIDIA · borrador de rutina compatible con el catálogo y el equipo solicitado',async()=>{
  const routine=await generateCoachRoutine({brand:'fitapp',prompt:'Cuerpo completo sin equipo',place:'casa-sin-equipo',minutes:20,level:'Principiante'},
    config,async(_url,init)=>{
      assert.ok(JSON.parse(String(init?.body)).response_format.json_schema.schema.properties.exercises);
      return message({name:'Demo',description:'Ejemplo',category:'Fuerza',
        exercises:[{exerciseId:'push-up',sets:2,reps:8,weight:0,restSeconds:60,durationSeconds:null}]});
    });
  assert.equal(routine.exercises[0].exerciseId,'push-up');
  assert.ok(routine.duration<=20);
});