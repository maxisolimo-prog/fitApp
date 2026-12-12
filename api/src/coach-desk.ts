import { Router, type Request } from 'express';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {rateLimit,requireAuth,sessionUser,type AuthedRequest} from './auth.ts';
import {transaction} from './db.ts';
import {loadState} from './state-repo.ts';
import {coachEnabled,hasClinicalRequest,interpretCoach,coachProvider,type CoachConfig} from './ai-coach.ts';
import {loadCoachUsage,reserveCoachUsage} from './coach-usage.ts';
import {seedExercises} from '../../src/app/core/seed.ts';
import {validSetValues} from '../../src/app/core/workout-utils.ts';
import {allowed,artDate,shift,weekly,evidence,progression,comparable,planFor,RULE,type Policy,type Feedback} from '../../src/app/core/coach-engine.ts';

const today=()=>artDate(new Date().toISOString());
const user=(req:Request)=>(req as AuthedRequest).userId!;
const exercise=(id:unknown)=>seedExercises.find(e=>e.id===id);
async function rows(db:Pool|PoolConnection,sql:string,params:unknown[]){
  return (await db.query<RowDataPacket[]>(sql,params))[0];
}
async function feedback(db:Pool|PoolConnection,id:number){
  return await rows(db,'SELECT CAST(workout_id AS CHAR) workoutId,day date,effort,minutes FROM coach_feedback WHERE user_id=? AND day>=? ORDER BY day DESC LIMIT 90',[id,shift(today(),-90)]) as unknown as Feedback[];
}
// Older deployments stored one policy per plan. Keep independent versions for each exercise.
function planPolicies(definition:string):Policy[]{
  const value=JSON.parse(definition);
  return Array.isArray(value)?value:[value];
}
const conflict='El registro cambió. Actualizá antes de continuar.';
class DeskError extends Error { constructor(readonly code:number,message:string){super(message);} }
function check(ok:unknown,code=422,msg='Revisá los datos de la propuesta.'):asserts ok {if(!ok)throw new DeskError(code,msg);}

export function coachDesk(pool:Pool,ai:CoachConfig,fetcher:typeof fetch=fetch,scale:number,reviewed:boolean){
  const router=Router();
  const owner=(req:Request)=>String(user(req));
  router.use(requireAuth(pool),rateLimit(90*scale,60000,owner),(req,res,next)=>{
    if(req.get('X-FitBox-Brand')!=='fitapp'||(req.body?.brand!==undefined&&req.body.brand!=='fitapp')){
      res.status(403).json({error:'Esta operación pertenece a FitBox.'});return;
    }
    next();
  });
  router.get('/memory',async(req,res)=>{
    const id=user(req);
    await pool.query('UPDATE coach_memory SET content=NULL,expires=NULL,version=version+1 WHERE expires<=UTC_TIMESTAMP(3) AND content IS NOT NULL LIMIT 100');
    const [row]=await rows(pool,'SELECT version, IF(expires>UTC_TIMESTAMP(3),content,NULL) content FROM coach_memory WHERE user_id=?',[id]);
    res.json({version:row?.version??0,content:row?.content?JSON.parse(row.content):null,feedback:await feedback(pool,id)});
  });
  router.put('/memory',async(req,res)=>{
    const id=user(req),{version,content}=req.body;
    check(Number.isSafeInteger(version)&&version>=0);
    check(content===null||(content && Array.isArray(content.messages)&&content.messages.length<=24 &&
      content.messages.every((x:any)=>x&&['coach','user'].includes(x.from)&&typeof x.text==='string'&&x.text.length<=4000)));
    const value=content===null?null:JSON.stringify(content);
    await pool.execute('INSERT IGNORE INTO coach_memory(user_id) VALUES(?)',[id]);
    const [result]=await pool.execute('UPDATE coach_memory SET version=version+1,content=?,expires=UTC_TIMESTAMP(3)+INTERVAL 30 DAY WHERE user_id=? AND version=?',[value,id,version]);
    check((result as {affectedRows:number}).affectedRows,409,conflict);
    res.json({version:version+1});
  });
  router.post('/feedback',async(req,res)=>{
    const {workoutId,effort,minutes}=req.body,id=user(req);
    check(typeof workoutId==='string'&&['normal','facil','dificil','molestia','baja'].includes(effort));
    check(minutes==null||(Number.isInteger(minutes)&&minutes>0&&minutes<=600));
    const [w]=await rows(pool,'SELECT id FROM workouts WHERE user_id=? AND id=?',[id,workoutId]);
    check(w,409,'Primero sincronizá la sesión.');
    await pool.execute('INSERT INTO coach_feedback(user_id,workout_id,day,effort,minutes) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE day=VALUES(day),effort=VALUES(effort),minutes=VALUES(minutes)',[id,workoutId,today(),effort,minutes??null]);
    res.status(204).end();
  });

  // The provider can only select a read or a draft. No provider text is used as a number or as a write authorization.
  router.post('/interpret',rateLimit(20*scale,3600000,owner),async(req,res)=>{
    const id=user(req),{prompt}=req.body;
    check(typeof prompt==='string'&&prompt.trim().length>=3&&prompt.length<=1000&&!hasClinicalRequest(prompt));
    check(req.body.studentId===undefined,403,'La consulta externa solo admite tu propia cuenta.');
    check(coachEnabled(ai,'fitapp'),503,'Modo local. La IA externa está desactivada.');
    const {state}=await loadState(pool,id);
    const [roles]=await rows(pool,'SELECT EXISTS(SELECT 1 FROM training_links WHERE student_id=?) learner, EXISTS(SELECT 1 FROM training_links WHERE trainer_id=?) trainer',[id,id]);
    const context=state?{level:state.profile.level,focus:state.profile.focus,place:state.profile.place,
      active:[...new Set(state.activeWorkout?.sets.map(s=>s.exerciseId))].slice(0,12),
      today:state.routines.find(r=>r.id===planFor(state,today()))?.exercises.slice(0,10).map(e=>e.exerciseId),
      recent:state.history.slice(0,3).map(w=>[...new Set(w.sets.map(s=>s.exerciseId))].slice(0,10))}:null;
    const controller=new AbortController();
    res.on('close',()=>{if(!res.writableEnded)controller.abort();});
    check(await reserveCoachUsage(pool,id,ai.monthlyLimit)==='ok',429,'Cupo agotado. Podés seguir en modo local.');
    try{
      const result=await interpretCoach(ai,fetcher,prompt,{learner:Number(roles.learner),trainer:Number(roles.trainer)},context,controller.signal);
      const ex=exercise(result.exerciseId);
      check(await sessionUser(pool,req)===id,401,'Ingresá de nuevo.');
      const snapshot=await loadState(pool,id);
      const report=result.action==='weekly'&&snapshot.state?weekly(snapshot.state,today(),await feedback(pool,id)):null;
      const facts=result.action==='history'&&ex?evidence(snapshot.state?.history??[],ex).text:
        report?report.completed+' de '+report.planned.length+' sesiones planificadas completas. '+report.next:'';
      res.json({action:result.action,exerciseId:result.exerciseId,facts});
    }catch(e){if(e instanceof DeskError)throw e;if(!controller.signal.aborted)res.status(502).json({error:'La IA externa no devolvió una acción válida. Se conserva el borrador.'});}
  });
  router.get('/mode',async(req,res)=>{
    if(!coachEnabled(ai,'fitapp')){res.json({mode:'local'});return;}
    const u=await loadCoachUsage(pool,user(req),ai.monthlyLimit);
    res.json({mode:u.daily.remaining&&u.monthly.remaining?'external':'exhausted',provider:coachProvider(ai),usage:u});
  });

  router.get('/team',async(req,res)=>{
    const actor=user(req);
    const data=await transaction(pool,async db=>{
      const links=await rows(db,'SELECT trainer_id,student_id FROM training_links WHERE trainer_id=? OR student_id=? FOR UPDATE',[actor,actor]);
      const result=[];
      for(const link of links){
        const trainer=Number(link.trainer_id),student=Number(link.student_id);
        const {revision,state}=await loadState(db,student);
        if(!state)continue;
        const assignments=await rows(db,'SELECT id FROM training_assignments WHERE trainer_id=? AND student_id=? AND accepted_at IS NOT NULL',[trainer,student]);
        const plans=state.routines.filter(r=>assignments.some(a=>r.id.startsWith('asignada-'+a.id+'-')));
        const ids=new Set(plans.map(r=>r.id));
        const records=state.history.filter(w=>ids.has(w.routineId)&&w.finishedAt&&Date.parse(w.finishedAt)<=Date.now());
        const report=weekly(state,today(),await feedback(db,student),ids);
        const metrics=plans.flatMap(plan=>plan.exercises.map(e=>{
          const ex=exercise(e.exerciseId)!;
          const stats=evidence(records.filter(w=>w.routineId===plan.id),ex);
          return {routineId:plan.id,exerciseId:ex.id,timed:!!e.durationSeconds,weight:e.weight,...stats};
        }));
        const reviews=await rows(db,'SELECT id,version,state,revision,proposal,audit FROM coach_reviews WHERE trainer_id=? AND student_id=? ORDER BY changed DESC LIMIT 30',[trainer,student]);
        const policies=await rows(db,'SELECT definition FROM coach_policies WHERE trainer_id=? AND student_id=?',[trainer,student]);
        const alerts=[];
        if(plans.length&&!records.some(w=>artDate(w.finishedAt!)>=shift(today(),-6)))alerts.push('Sin sesiones del plan registradas en 7 días');
        if(report.difficult)alerts.push('Dificultad informada');
        if(report.planned.some(p=>p.date<today()&&!report.sessions.some(w=>w.date===p.date&&p.id===w.routineId&&!w.partial)))alerts.push('Revisar cumplimiento semanal');
        if(metrics.some(m=>m.plateau))alerts.push('Misma marca en tres fechas. Revisar contexto');
        result.push({student,trainer,revision,alerts,plans:plans.map(r=>({id:r.id,name:r.name})),metrics,report,
          reviews:reviews.map(r=>({...r,proposal:JSON.parse(r.proposal),audit:JSON.parse(r.audit)})),policies:policies.flatMap(p=>planPolicies(p.definition))});
      }
      return result;
    });
    res.json({groups:data,auto:reviewed});
  });

  router.post('/decision',async(req,res)=>{
    const actor=user(req),{trainer,student,routineId,exerciseId,action,version,revision,id}=req.body;
    check(Number.isSafeInteger(student)&&Number.isSafeInteger(trainer)&&student!==trainer&&[trainer,student].includes(actor),403,'Sin permiso.');
    check(Number.isSafeInteger(revision)&&revision>=0&&Number.isSafeInteger(version)&&version>=0);
    check(typeof routineId==='string'&&/^asignada-[a-f0-9-]{32,36}-[1-7]$/.test(routineId)&&typeof exerciseId==='string'&&exercise(exerciseId)&&typeof id==='string'&&/^[a-f0-9-]{32,36}$/.test(id));
    const result=await transaction(pool,async db=>{
      const [link]=await rows(db,'SELECT student_id FROM training_links WHERE trainer_id=? AND student_id=? FOR UPDATE',[trainer,student]);
      check(link,403,'El vínculo ya no está disponible.');
      const [account]=await rows(db,'SELECT revision FROM users WHERE id=? FOR UPDATE',[student]);
      const [assignment]=await rows(db,'SELECT id FROM training_assignments WHERE trainer_id=? AND student_id=? AND accepted_at IS NOT NULL AND ? LIKE CONCAT("asignada-",id,"-%")',[trainer,student,routineId]);
      check(assignment,403,'Ese plan no pertenece a este vínculo.');
      const [target]=await rows(db,'SELECT weight,position FROM routine_exercises WHERE user_id=? AND routine_id=? AND exercise_id=? AND duration_seconds IS NULL FOR UPDATE',[student,routineId,exerciseId]);
      check(target);
      const [stored]=await rows(db,'SELECT version,definition FROM coach_policies WHERE trainer_id=? AND student_id=? AND routine_id=? FOR UPDATE',[trainer,student,routineId]);
      const rules=stored?planPolicies(stored.definition):[];
      const policy=rules.find(p=>p.exerciseId===exerciseId);
      if(action==='policy'){
        check(actor===trainer,403,'Solo el profesor define permisos.');
        check((policy?.version??0)===version&&account.revision===revision,409,conflict);
        check(req.body.mode!=='auto'||reviewed,403,'La automatización requiere revisión profesional y piloto.');
        const {min,max,mode,step,until}=req.body;
        check(['suggest','auto','review'].includes(mode)&&validSetValues(1,min)&&validSetValues(1,max)&&min<=max&&[0.5,1,1.25,2,2.5,5].includes(step));
        check(typeof until==='string'&&/^\d{4}-\d\d-\d\d$/.test(until)&&Number.isFinite(Date.parse(until+'T12:00Z'))&&until>=today()&&until<=shift(today(),90)&&shift(until,0)===until);
        const value={mode,exerciseId,routineId,min,max,step,until,version:version+1};
        await db.execute('INSERT INTO coach_policies VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE version=VALUES(version),definition=VALUES(definition)',[trainer,student,routineId,(stored?.version??0)+1,JSON.stringify([...rules.filter(p=>p.exerciseId!==exerciseId),value])]);
        return value;
      }
      const [existing]=await rows(db,'SELECT * FROM coach_reviews WHERE trainer_id=? AND student_id=? AND id=? FOR UPDATE',[trainer,student,id]);
      const old=existing&&JSON.parse(existing.proposal);
      const log=existing?JSON.parse(existing.audit):[];
      if(existing){
        check(old.routineId===routineId&&old.exerciseId===exerciseId,409,conflict);
        const retry=log.find((x:any)=>x.actor===actor&&x.action===action&&x.version===version);
        if(retry){
          if(action==='propose'||action==='edit')check(retry.after===req.body.after,409,conflict);
          return {state:existing.state,duplicate:true};
        }
      }
      check(account.revision===revision,409,conflict);
      const before=Number(target.weight),after=req.body.after;
      const sameVersion=existing&&version===existing.version&&existing.revision===revision;
      if(existing&&['approve','edit','accept'].includes(action)){
        check(old.policyVersion===(policy?.version??0),409,'El profesor cambió los permisos. Prepará una propuesta nueva.');
      }
      let status='',proposal=old,write:number|undefined;
      if(action==='propose'){
        check(!existing&&version===0,409,conflict);
        check(validSetValues(1,after)&&after!==before);
        const {state}=await loadState(db,student);
        const records=comparable(state!.history.filter(w=>w.routineId===routineId),exerciseId).slice(0,2);
        const recentFeedback=await feedback(db,student);
        const flags=recentFeedback.some(f=>f.date>=shift(today(),-6)&&['molestia','dificil','baja'].includes(f.effort));
        const safe=records.length===2&&records[0].date!==records[1].date&&records.every(r=>!r.partial&&r.date>=shift(today(),-14)&&r.sets.every(s=>s.weight===before));
        proposal={before,after,routineId,exerciseId,rule:RULE,policyVersion:policy?.version??0,dates:records.map(r=>r.date),
          reason:flags?'Revisar feedback reciente':safe?'Dos sesiones comparables':'Faltan dos sesiones comparables'};
        const plan=state!.routines.find(r=>r.id===routineId);
        const lastEffort=recentFeedback.find(f=>f.workoutId===records[0]?.id)?.effort;
        // A policy delegates only this adjustment. Evaluate the same rules as for a personal plan.
        const suggested=policy&&plan&&progression(state!.history.filter(w=>w.routineId===routineId),
          exercise(exerciseId)!,{...plan,id:'delegated'},lastEffort,policy.step,state!.profile.focus,today());
        const automatic=reviewed&&actor===student&&policy&&req.body.auto===true&&safe&&!flags&&
          suggested&&!suggested.review&&suggested.weight===after&&
          allowed(policy,{before,after,exerciseId,routineId,version:req.body.policyVersion},today());
        if(req.body.auto===true&&actor===student){
          const reason=!reviewed?'La aplicación automática está deshabilitada':
            !policy||policy.mode!=='auto'||policy.version!==req.body.policyVersion?'Permiso ausente o modificado':
            policy.until<today()?'Permiso vencido':
            !allowed(policy,{before,after,exerciseId,routineId,version:req.body.policyVersion},today())?'Fuera del rango o incremento permitido':
            flags||!safe?proposal.reason:suggested?.reason??'Faltan datos para aplicar';
          proposal.reason=automatic?reason:'Requiere revisión. '+reason;
        }
        proposal.automatic=!!automatic;
        proposal.evidence=records.map(r=>({date:r.date,partial:r.partial,sets:r.sets}));
        status=automatic?'applied':actor===trainer?'approved':'pending';
        if(automatic)write=after;
      }else if(['approve','reject','defer','edit'].includes(action)){
        check(actor===trainer,403,'Solo el profesor decide.');
        check(sameVersion&&['pending','deferred'].includes(existing.state),409,conflict);
        if(action==='edit'){check(validSetValues(1,after)&&after!==before);proposal.after=after;}
        status=action==='reject'?'rejected':action==='defer'?'deferred':'approved';
      }else if(action==='accept'){
        check(actor===student&&sameVersion&&existing.state==='approved'&&before===old.before,409,conflict);
        status='applied'; write=old.after;
      }else if(action==='undo'){
        check(sameVersion&&existing.state==='applied'&&before===old.after,409,conflict);
        status='undone';write=old.before;
      }else throw new DeskError(422,'Acción desconocida.');
      let next=revision;
      if(write!==undefined){
        await db.execute('UPDATE routine_exercises SET weight=? WHERE user_id=? AND routine_id=? AND position=?',[write,student,routineId,target.position]);
        await db.execute('UPDATE users SET revision=revision+1 WHERE id=?',[student]);next++;
      }
      log.push({actor,action,version,at:new Date().toISOString(),after:proposal.after,status,source:proposal.automatic&&action==='propose'?'policy':'manual',rule:RULE,policyVersion:policy?.version??0});
      if(existing)await db.execute('UPDATE coach_reviews SET actor_id=?,revision=?,version=version+1,state=?,proposal=?,audit=?,changed=UTC_TIMESTAMP(3) WHERE id=?',[actor,next,status,JSON.stringify(proposal),JSON.stringify(log),id]);
      else await db.execute('INSERT INTO coach_reviews VALUES(?,?,?,?,?,1,?,?,?,UTC_TIMESTAMP(3))',[id,trainer,student,actor,next,status,JSON.stringify(proposal),JSON.stringify(log)]);
      return {state:status};
    });
    res.json(result);
  });
  router.use((err:unknown,_req:Request,res:import('express').Response,next:import('express').NextFunction)=>{
    if(err instanceof DeskError)res.status(err.code).json({error:err.message});else next(err);
  });
  return router;
}
