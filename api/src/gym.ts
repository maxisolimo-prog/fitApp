import {groups,groupAction} from './gym-groups.ts';
import {score} from './gym-scores.ts';
import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { requireAuth, rateLimit, type AuthedRequest } from './auth.ts';
import { transaction } from './db.ts';
import { loadState } from './state-repo.ts';
import { seedExercises } from '../../src/app/core/seed.ts';

const id=()=>randomBytes(16).toString('hex');
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
class Invalid extends Error {}
function check(value:unknown,message='La solicitud ya no está disponible. Actualizá e intentá de nuevo.'):asserts value {
  if(!value)throw new Invalid(message);
}
async function rows(db:PoolConnection,sql:string,...args:unknown[]){
  return (await db.query<RowDataPacket[]>(sql,args))[0];
}
export function gymRoutes(pool:Pool,scale:number){
  const router=Router();
  router.post('/',requireAuth(pool),rateLimit(45*scale,60000,r=>String((r as AuthedRequest).userId)),async(req,res)=>{
    res.set('Cache-Control','no-store');
    if(req.get('X-FitBox-Brand')!=='fitapp'){res.sendStatus(403);return;}
    const me=(req as AuthedRequest).userId!;
    const {action,token,link,event,kind,goal,days,routineId}=req.body??{};
    try{
      const result=await transaction(pool,async db=>{
        if(['createGroup','cancelGroup','joinGroup'].includes(action)){
          check(await groupAction(db,me,req.body),'Revisá participantes, permisos y plazo. Podés organizar hasta 5 retos simultáneos.');return {};
        }
        if(action==='pref'){
          const {key,enabled}=req.body;
          check(typeof key==='string'&&/^(?:[a-f0-9]{32})?(?:Invitación|Aceptación|Sesión completa|Cierre|Grupo|Cancelado)?$/.test(key)&&key.length&&typeof enabled==='boolean');
          await db.query(enabled?'INSERT IGNORE INTO gym_settings VALUES(?,?)':'DELETE FROM gym_settings WHERE user_id=? AND pref=?',[me,key]);return {};
        }
        if(action==='live'){
          check(typeof event==='string'&&typeof req.body.paused==='boolean');
          const [e]=await rows(db,`SELECT e.*,IF(l.a=?,l.b,l.a) peer FROM gym_events e JOIN gym_links l ON e.link_id=l.id
             WHERE (l.a=? OR l.b=?) AND l.blocked_by IS NULL AND e.id=? AND e.kind='session' AND e.started IS NOT NULL AND e.ends>UTC_TIMESTAMP(3)`,me,me,me,event);
          check(e);
          await db.query('INSERT INTO gym_presence VALUES(?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE paused=VALUES(paused),seen=VALUES(seen)',[event,me,req.body.paused]);
          const [presence]=await rows(db,'SELECT paused,TIMESTAMPDIFF(SECOND,seen,UTC_TIMESTAMP(3)) age FROM gym_presence WHERE event_id=? AND user_id=?',event,e.peer);
          return {partner:await score(db,e.peer,e),age:presence?.age??null,paused:!!presence?.paused};
        }
        if(action==='invite'){
          const value=id();
          await db.query('INSERT INTO gym_invites VALUES(?,?,UTC_TIMESTAMP(3)+INTERVAL 48 HOUR) ON DUPLICATE KEY UPDATE digest=VALUES(digest),expires=VALUES(expires)',[me,digest(value)]);
          return {token:value};
        }
        if(action==='revoke'){await db.query('DELETE FROM gym_invites WHERE owner_id=?',[me]);return {};}
        if(action==='preview'||action==='join'){
          check(typeof token==='string'&&/^[a-f0-9]{32}$/.test(token));
          const [inv]=await rows(db,'SELECT owner_id,name FROM gym_invites JOIN users ON owner_id=users.id WHERE digest=? AND expires>UTC_TIMESTAMP(3) FOR UPDATE',digest(token));
          check(inv&&inv.owner_id!==me,'El enlace venció, ya se usó o es tuyo.');
          const a=Math.min(me,inv.owner_id),b=Math.max(me,inv.owner_id);
          check(!(await rows(db,'SELECT id FROM gym_links WHERE a=? AND b=?',a,b)).length,'El vínculo ya existe o no está disponible.');
          if(action==='preview')return {name:inv.name||'Atleta'};
          await db.query('INSERT INTO gym_links (id,a,b) VALUES(?,?,?)',[id(),a,b]);
          await db.query('DELETE FROM gym_invites WHERE owner_id=?',[inv.owner_id]);
          return {};
        }
        if(action==='list'){
          const partners=await rows(db,`SELECT l.id,IF(l.a=?,l.rank_a,l.rank_b) opted,l.rank_a AND l.rank_b AS ranking,u.name,u.id peer,l.blocked_by FROM gym_links l JOIN users u ON u.id=IF(l.a=?,l.b,l.a)
            WHERE (l.a=? OR l.b=?) AND (blocked_by IS NULL OR blocked_by=?) ORDER BY u.name`,me,me,me,me,me);
          const list=[];
          for(const p of partners){
            const events=[];
            if(!p.blocked_by)for(const e of await rows(db,`SELECT *,ends<=UTC_TIMESTAMP(3) done FROM gym_events WHERE link_id=? ORDER BY ends DESC LIMIT 100`,p.id)){
              let scores;
              if(e.started){
                scores=e.final_scores?JSON.parse(e.final_scores):{[me]:await score(db,me,e),[p.peer]:await score(db,p.peer,e)};
                if(e.done&&!e.final_scores)await db.query('UPDATE gym_events SET final_scores=? WHERE id=? AND final_scores IS NULL',[JSON.stringify(scores),e.id]);
              }
              events.push({id:e.id,kind:e.kind,own:e.author===me,active:!!e.started,done:!!e.done,
                ends:e.ends.replace(' ','T')+'Z',details:JSON.parse(e.details),mine:scores?.[me],other:scores?{...scores[p.peer],log:undefined}:undefined});
            }
            const choices=await rows(db,'SELECT user_id,objective,available FROM gym_choices WHERE link_id=?',p.id);
            const own=choices.find(c=>c.user_id===me),other=choices.find(c=>c.user_id!==me);
            const common=own&&other?{days:own.available&other.available,objective:own.objective===other.objective?own.objective:'mixed'}:null;
            list.push({common,choice:own?{objective:own.objective,available:own.available}:null,opted:!!p.opted,ranking:!!p.ranking,id:p.id,name:p.name||'Atleta',blocked:!!p.blocked_by,events});
          }
          const settings=await rows(db,'SELECT pref FROM gym_settings WHERE user_id=?',me);
          const notices=await rows(db,'SELECT activity,happened FROM gym_notices WHERE user_id=? ORDER BY happened DESC LIMIT 50',me);
          return {list,notices,groups:await groups(db,me),prefs:Object.fromEntries(settings.map(s=>[s.pref,true])),invited:!!(await rows(db,'SELECT owner_id FROM gym_invites WHERE owner_id=? AND expires>UTC_TIMESTAMP(3)',me)).length};
        }
        check(typeof link==='string');
        const [pair]=await rows(db,'SELECT * FROM gym_links WHERE id=? AND (a=? OR b=?) FOR UPDATE',link,me,me);
        check(pair);
        if(action==='unlink'||action==='block'){
          check(!pair.blocked_by||pair.blocked_by===me);
          await db.query('DELETE g FROM gym_groups g JOIN gym_members x ON g.id=x.group_id JOIN gym_members y ON g.id=y.group_id WHERE x.user_id=? AND y.user_id=?',[pair.a,pair.b]);
        }
        if(action==='unlink'){
          check(!pair.blocked_by||pair.blocked_by===me);
          await db.query('DELETE FROM gym_links WHERE id=?',[link]);return {};
        }
        check(!pair.blocked_by);
        if(action==='block'){
          await db.query('DELETE FROM gym_events WHERE link_id=?',[link]);
          await db.query('DELETE FROM gym_choices WHERE link_id=?',[link]);
          await db.query('UPDATE gym_links SET blocked_by=? WHERE id=?',[me,link]);return {};
        }
        if(action==='choice'){
          const {objective,available}=req.body;
          if(objective===null)await db.query('DELETE FROM gym_choices WHERE link_id=? AND user_id=?',[link,me]);
          else{
            check(typeof objective==='string'&&['routine','habit','progress'].includes(objective)&&Number.isInteger(available)&&available>=1&&available<=127,'Elegí al menos un día.');
            await db.query('INSERT INTO gym_choices VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE objective=VALUES(objective),available=VALUES(available)',[link,me,objective,available]);
          }
          return {};
        }
        if(action==='rank'){
          check(typeof req.body.enabled==='boolean');
          await db.query('UPDATE gym_links SET '+(pair.a===me?'rank_a':'rank_b')+'=? WHERE id=?',[req.body.enabled,link]);
          return {};
        }
        if(action==='offer'){
          check(['session','duel','team','gain','reps','streak'].includes(kind));
          check(!(await rows(db,'SELECT id FROM gym_events WHERE link_id=? AND kind=? AND ends>UTC_TIMESTAMP(3)',link,kind)).length,'Ya tienen una invitación o actividad de ese tipo.');
          const key=id();
          let details;
          if(kind==='session'){
            const r=(await loadState(db,me)).state?.routines.find(r=>r.id===routineId);
            check(r,'Sincronizá la rutina antes de compartirla.');
            details={days:1,routine:{...r,id:'gym-'+key,custom:true,description:'',exercises:r.exercises.map(s=>({...s,weight:0}))}};
          }else if(kind==='reps'||kind==='gain'){
            const movement=seedExercises.find(x=>x.id===req.body.exerciseId);
            check(movement&&movement.tracking!=='duration'&&Number.isInteger(days)&&days>=1&&days<=90);
            details={days,exerciseId:movement.id};
          }else if(kind==='streak'){
            check(Number.isInteger(days)&&days%7===0&&days>=7&&days<=84&&Number.isInteger(goal)&&goal>=1&&goal<=7,'Elegí semanas completas y de 1 a 7 días por semana.');
            details={days,goal};
          }else{
            check(Number.isInteger(days)&&days>=1&&days<=90&&Number.isInteger(goal)&&goal>=1&&goal<=days*(kind==='team'?2:1),'Revisá la meta y los días disponibles.');
            details={days,goal};
          }
          await db.query('INSERT INTO gym_events (id,link_id,author,kind,details,ends) VALUES(?,?,?,?,?,UTC_TIMESTAMP(3)+INTERVAL 2 DAY)',[key,link,me,kind,JSON.stringify(details)]);
          return {};
        }
        check(typeof event==='string');
        const [e]=await rows(db,'SELECT * FROM gym_events WHERE id=? AND link_id=? AND ends>UTC_TIMESTAMP(3) FOR UPDATE',event,link);
        check(e);
        if(action==='cancel'){
          await db.query('INSERT IGNORE INTO gym_notices VALUES (?,?,UTC_TIMESTAMP(3)),(?,?,UTC_TIMESTAMP(3))',[pair.a,event,pair.b,event]);
          await db.query('DELETE FROM gym_events WHERE id=?',[event]);return {};
        }
        check(action==='accept'&&!e.started&&e.author!==me);
        await db.query('UPDATE gym_events SET started=UTC_TIMESTAMP(3),ends=UTC_TIMESTAMP(3)+INTERVAL ? DAY WHERE id=?',[JSON.parse(e.details).days,event]);
        return {};
      });
      res.json(result);
    }catch(err){
      if(err instanceof Invalid){res.status(409).json({error:err.message});return;}
      throw err;
    }
  });
  return router;
}
