import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import {randomBytes} from 'node:crypto';
import {score} from './gym-scores.ts';

async function query(db:PoolConnection,sql:string,...args:unknown[]){
 return (await db.query<RowDataPacket[]>(sql,args))[0];
}

export async function groupAction(db:PoolConnection,me:number,body:Record<string,unknown>){
 const {action,links,days,group}=body;
 if(action==='createGroup'){
   if(!Array.isArray(links)||links.length<2||links.length>7||new Set(links).size!==links.length||
      !links.every(x=>typeof x==='string'&&/^[0-9a-f]{32}$/.test(x))||
      typeof days!=='number'||!Number.isInteger(days)||days<1||days>90)return false;
   const pairs=await query(db,'SELECT id,IF(a=?,b,a) peer FROM gym_links WHERE (a=? OR b=?) AND blocked_by IS NULL AND id IN (?) ORDER BY id FOR UPDATE',me,me,me,links);
   if(pairs.length!==links.length)return false;
   const users=[me,...pairs.map(p=>p.peer)];
   if((await query(db,'SELECT id FROM gym_links WHERE blocked_by IS NOT NULL AND a IN (?) AND b IN (?)',users,users)).length)return false;
   const open=await query(db,'SELECT id FROM gym_groups WHERE owner_id=? AND ends>UTC_TIMESTAMP(3)',me);
   if(open.length>=5)return false;
   const key=randomBytes(16).toString('hex');
   await db.query('INSERT INTO gym_groups VALUES(?,?,?,NULL,UTC_TIMESTAMP(3)+INTERVAL 2 DAY,NULL)',[key,me,days]);
   await db.query('INSERT INTO gym_members VALUES ?',[[[key,me,null,1],...pairs.map(p=>[key,p.peer,p.id,0])]]);
   return true;
 }
 if(typeof group!=='string')return false;
 const [g]=await query(db,'SELECT g.* FROM gym_groups g JOIN gym_members m ON g.id=m.group_id WHERE g.id=? AND m.user_id=? AND g.ends>UTC_TIMESTAMP(3) FOR UPDATE',group,me);
 if(!g)return false;
 if(action==='cancelGroup'){
   await db.query('DELETE FROM gym_groups WHERE id=?',[group]);return true;
 }
 if(action!=='joinGroup'||g.started||g.owner_id===me)return false;
 await db.query('UPDATE gym_members SET accepted=1 WHERE group_id=? AND user_id=?',[group,me]);
 const pending=await query(db,'SELECT user_id FROM gym_members WHERE group_id=? AND accepted=0',group);
 if(!pending.length)await db.query('UPDATE gym_groups SET started=UTC_TIMESTAMP(3),ends=UTC_TIMESTAMP(3)+INTERVAL days_count DAY WHERE id=?',[group]);
 return true;
}

export async function groups(db:PoolConnection,me:number,closing=false){
 const entries=await query(db,`SELECT g.*,u.name,m.accepted,g.ends<=UTC_TIMESTAMP(3) done FROM gym_groups g
   JOIN gym_members m ON g.id=m.group_id JOIN users u ON g.owner_id=u.id
   WHERE m.user_id=? AND (g.started IS NOT NULL OR g.ends>UTC_TIMESTAMP(3)) `+
   (closing?'AND g.started IS NOT NULL AND g.ends<=UTC_TIMESTAMP(3) AND final_scores IS NULL':'ORDER BY g.ends DESC LIMIT 30'),me);
 const result=[];
 for(const g of entries){
   const members=await query(db,'SELECT m.user_id,m.accepted,u.name FROM gym_members m JOIN users u ON m.user_id=u.id WHERE group_id=? ORDER BY m.user_id',g.id);
   const scores:Record<string,number>=g.final_scores?JSON.parse(g.final_scores):{};
   if(g.started&&!g.final_scores){
     for(const m of members)scores[m.user_id]=(await score(db,m.user_id,g)).count;
     if(g.done)await db.query('UPDATE gym_groups SET final_scores=? WHERE id=? AND final_scores IS NULL',[JSON.stringify(scores),g.id]);
   }
   result.push({id:g.id,host:g.name||'Atleta',days:g.days_count,own:g.owner_id===me,accepted:!!g.accepted,
     ends:g.ends.replace(' ','T')+'Z',active:!!g.started,done:!!g.done,total:members.length,
     ready:members.filter(x=>x.accepted).length,
     board:g.started?members.map(m=>({name:m.user_id===me?'Vos':m.name||'Atleta',count:scores[m.user_id]})).sort((a,b)=>b.count-a.count):[]});
 }
 return result;
}
