import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import { seedExercises } from '../../src/app/core/seed.ts';
async function rows(db:PoolConnection,sql:string,...args:unknown[]){
  return (await db.query<RowDataPacket[]>(sql,args))[0];
}
export async function score(db:PoolConnection,uid:number,e:RowDataPacket){
  if(e.kind==='session'){
    const sets=await rows(db,`SELECT w.is_active,w.is_partial,s.completed,s.exercise_id
      FROM workouts w JOIN workout_sets s ON w.user_id=s.user_id AND w.id=s.workout_id
      WHERE w.user_id=? AND w.routine_id=? AND w.started_at>=? AND w.started_at<?
      ORDER BY w.started_at DESC,s.position`,uid,'gym-'+e.id,e.started,e.ends);
    if(!sets.length)return {status:'Sin empezar',count:0};
    const next=sets.find(s=>!s.completed);
    return {status:sets[0].is_active?'En curso':sets[0].is_partial?'Parcial':'Finalizó',
      count:sets.filter(s=>s.completed).length,
      exercise:sets[0].is_active?seedExercises.find(x=>x.id===next?.exercise_id)?.name:undefined};
  }
  const rules=JSON.parse(e.details??'{}');
  if(e.kind==='streak'){
    const weeks=await rows(db,`SELECT FLOOR(TIMESTAMPDIFF(SECOND,?,w.finished_at)/604800) n,
      COUNT(DISTINCT DATE(DATE_SUB(w.finished_at,INTERVAL 3 HOUR))) AS hits
      FROM workouts w WHERE w.user_id=? AND w.is_active=0 AND w.is_partial=0 AND w.started_at>=?
      AND w.finished_at>=? AND w.finished_at<? AND w.finished_at<=UTC_TIMESTAMP(3)
      AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.user_id=w.user_id AND s.workout_id=w.id AND s.completed=1)
      GROUP BY n ORDER BY n`,e.started,uid,e.started,e.started,e.ends);
    let count=0,run=0,last=-2;
    for(const w of weeks){
      if(w.hits<rules.goal)continue;
      run=Number(w.n)===last+1?run+1:1;
      last=Number(w.n);count=Math.max(count,run);
    }
    return {count,log:weeks.map(w=>'Semana '+(Number(w.n)+1)+' · '+w.hits+' de '+rules.goal+' días')};
  }
  if(e.kind==='reps'||e.kind==='gain'){
    const sets=await rows(db,`SELECT w.id,s.weight,MAX(s.reps) reps FROM workouts w
      JOIN workout_sets s ON s.user_id=w.user_id AND s.workout_id=w.id
      WHERE w.user_id=? AND w.is_active=0 AND w.is_partial=0 AND w.started_at>=?
      AND w.finished_at>=? AND w.finished_at<? AND w.finished_at<=UTC_TIMESTAMP(3)
      AND s.completed=1 AND s.exercise_id=? AND s.reps>0 AND s.duration_seconds IS NULL
      GROUP BY w.id,w.finished_at,s.weight ORDER BY w.finished_at,w.id,s.weight DESC`,
      uid,e.started,e.started,e.ends,rules.exerciseId);
    const reference=sets[0];
    if(!reference)return {count:0,status:'Sin referencia'};
    const comparable=sets.filter(s=>Number(s.weight)===Number(reference.weight));
    const best=Math.max(...comparable.map(s=>Number(s.reps)));
    const log=comparable.map((s,i)=>'Sesión '+(i+1)+' · '+s.reps+' rep');
    if(e.kind==='reps')return {count:best,log};
    if(comparable.length<2)return {count:0,status:'Falta otra sesión comparable'};
    return {log,count:Math.round((best/Number(reference.reps)-1)*100)};
  }
  const entries=await rows(db,`SELECT DATE(DATE_SUB(w.finished_at,INTERVAL 3 HOUR)) AS day_key,COUNT(*) hits
    FROM workouts w WHERE w.user_id=? AND w.is_active=0 AND w.is_partial=0
    AND w.started_at>=? AND w.finished_at>=? AND w.finished_at<? AND w.finished_at<=UTC_TIMESTAMP(3)
    AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.user_id=w.user_id AND s.workout_id=w.id AND s.completed=1) GROUP BY day_key ORDER BY day_key`,
    uid,e.started,e.started,e.ends);
  const points=(row:RowDataPacket)=>e.metric==='sessions'?Number(row.hits):1;
  return {count:entries.reduce((total,row)=>total+points(row),0),log:entries.map(row=>row.day_key+' · '+row.hits+' ses. · +'+points(row))};
}

// Freeze the last synchronized result before replacing a participant's history.
export async function closeGymEvents(db:PoolConnection,user:number){
  const expired=await rows(db,`SELECT e.*,l.a,l.b FROM gym_events e JOIN gym_links l ON e.link_id=l.id
    WHERE (l.a=? OR l.b=?) AND e.started IS NOT NULL AND e.ends<=UTC_TIMESTAMP(3) AND e.final_scores IS NULL`,user,user);
  for(const e of expired){
    const scores={[e.a]:await score(db,e.a,e),[e.b]:await score(db,e.b,e)};
    await db.query('UPDATE gym_events SET final_scores=? WHERE id=? AND final_scores IS NULL',[JSON.stringify(scores),e.id]);
  }
}
