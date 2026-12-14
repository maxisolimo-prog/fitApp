import {computed, HostListener, Component, OnDestroy, afterNextRender, input, inject, output, signal} from '@angular/core';
import {title} from '../core/coach-actions';
import {FormsModule} from '@angular/forms';
import {WorkoutStore} from '../core/workout-store';
import {SyncService} from '../core/sync.service';
import type {Routine} from '../core/models';

interface Score {log?:string[];count:number;status?:string;exercise?:string}
interface Match {
 id:string;kind:string;own:boolean;active:boolean;done:boolean;ends:string;
 details:{exerciseId?:string;goal:number;days:number;routine?:Routine};mine:Score;other:Score;
}
interface Friend {choice?:{objective:string;available:number};common?:{objective:string;days:number};opted:boolean;ranking:boolean;name:string;id:string;blocked:boolean;events:Match[]}

@Component({
 selector:'app-gym',imports:[FormsModule],templateUrl:'./gym.html',
 styles:[`

 :host{display:block;overflow-wrap:anywhere}
 .page,article,section,details[open]{display:grid;gap:14px;min-width:0}
 .row,.heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}
 .heading{background:var(--dark);color:var(--on-dark);border-radius:20px;padding:clamp(16px,3vw,28px)}
 .heading h1{font-size:clamp(28px,4vw,38px);margin:0 0 6px;color:inherit}
 .heading small{color:var(--accent);font-weight:600}
 nav{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;background:var(--bg-tint);padding:5px;border-radius:16px}
 nav button{min-height:46px;border:0;border-radius:12px;background:transparent;color:var(--ink);font:inherit;font-weight:600}
 nav button[aria-pressed=true]{background:var(--dark);color:var(--accent)}
 @media(max-width:640px){nav{grid-template-columns:1fr 1fr;font-size:14px}}
 .page>details,.page>label{padding:12px 16px;border-radius:15px;background:var(--surface);border:1px solid var(--line)}
 .page>article{scroll-margin-top:85px}
 .page>button.btn{justify-self:start}
 article{padding:14px;background:var(--surface);border:1px solid var(--line);border-radius:16px}
 section{padding:12px;background:var(--bg-tint);border-radius:12px}
 h2,h3,p{margin:0}summary{cursor:pointer;padding:10px 0;font-weight:700}
 input,select{width:100%;min-width:0;padding:10px;border:1px solid var(--line);border-radius:10px;background:var(--surface);color:var(--ink)}
 progress{width:100%;accent-color:var(--strong)}
 button{cursor:pointer}small{line-height:1.5}img{margin:auto;width:190px;max-width:100%}
 .identity{display:grid;gap:2px;min-width:0}
 .identity small,.friend small{color:var(--muted)}
 .friend{display:grid;grid-template-columns:40px minmax(0,1fr) auto;align-items:center;gap:2px 10px;padding:12px;border:1px solid var(--line);background:var(--surface);border-radius:14px;text-align:left;color:inherit;font:inherit;overflow-wrap:anywhere}
 .friend strong,.friend small{display:block}
 .avatar{display:grid;place-items:center;border-radius:50%;background:var(--ink);color:var(--bg);width:40px;height:40px;font-weight:700;text-transform:uppercase;grid-row:1/3}
 .friend .action{grid-column:2;color:inherit;text-decoration:underline;text-underline-offset:3px}
 .arrow{font-size:22px;grid-column:3;grid-row:1/3}
 .invite{border-left:4px solid var(--strong)}
 .alert{padding:10px;background:var(--accent);color:var(--on-accent);z-index:1}
 `]
})
export class GymComponent implements OnDestroy {
 readonly initial=input('');
 readonly groups=signal<{log?:string[];target:number;metric:string;cooperative:boolean;id:string;host:string;days:number;ends:string;accepted:boolean;active:boolean;done:boolean;total:number;ready:number;board:{name:string;count:number}[]}[]>([]);
 readonly notices=signal<{activity:string;happened:string}[]>([]);
 period=0;filter='';metric='days';target=30;cooperative=false;
 readonly weekdays=['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
 readonly drafts:Record<string,{available:number;objective:string}>={};
 draftFor(f:Friend){return this.drafts[f.id]??={...(f.choice??{available:0,objective:'habit'})};}
 day(mask:number,i:number){return !!(mask&(1<<i));}
 changeDay(f:Friend,i:number){this.draftFor(f).available^=1<<i;}
 commonDays(mask:number){return this.weekdays.filter((_,i)=>this.day(mask,i)).join(', ');}
 visible(ends:string){return !this.period||Date.parse(ends)>=Date.now()-this.period*86400000;}
 sum(entries:{count:number}[]){return entries.reduce((s,x)=>s+x.count,0);}
 unread(key:string,type:string){return !this.preferences()[key]&&!this.preferences()[type];}
 groupDays=30;chosen:string[]=[];
 toggle(id:string){this.chosen=this.chosen.includes(id)?this.chosen.filter(x=>x!==id):[...this.chosen,id];}
 countdown(ends:string){
   const m=Math.max(0,Math.ceil((Date.parse(ends)-Date.now())/60000));
   return m>=1440?Math.floor(m/1440)+' d '+Math.floor(m%1440/60)+' h':Math.floor(m/60)+' h '+m%60+' min';
 }
 groupCancel(group:string){if(confirm('¿Cancelar el reto para todo el grupo?'))void this.run('cancelGroup',{group});}
 readonly title=title;
 cancel(link:string,event:string){if(confirm('¿Cancelar esta actividad para ambos?'))void this.run('cancel',{link,event});}
 readonly coach=output<void>();
 readonly pendingTeams=computed(()=>this.groups().filter(g=>!g.done&&!g.accepted).length);
 readonly tabs=['Compañeros','Competencias','Medallas','Avisos'];
 readonly tab=signal('Compañeros');
 top(){document.getElementById('gym-title')?.scrollIntoView({block:'center'});}
 readonly start=output<void>();
 readonly access=output<'login'|'register'>();
 readonly store=inject(WorkoutStore);
 readonly sync=inject(SyncService);
 readonly owner=this.sync.account();
 readonly friends=signal<Friend[]>([]);
 readonly hasEvents=computed(()=>this.friends().some(f=>f.events.some(e=>!e.own||e.active)));
 readonly linked=computed(()=>this.friends().filter(f=>!f.blocked));
 @HostListener('document:visibilitychange')
 @HostListener('window:online')
 refreshVisible(){if(this.owner&&!document.hidden&&!this.running)void this.run(this.pending&&!this.preview()?'preview':'list',{},true);}
 readonly busy=signal(false);
 readonly message=signal('');
 readonly preview=signal('');
 readonly invited=signal(false);
 readonly url=signal('');
 readonly qr=signal('');
 readonly refreshed=signal('');
 readonly preferences=signal<Record<string,boolean>>({});
 mark(key:string,enabled=true){void this.run('pref',{key,enabled});}
 alert(f:Friend,e:Match){
   const what=e.done&&e.active?'Cierre':!e.active&&!e.own&&!e.done?'Invitación':e.active&&e.other?.status==='Finalizó'?'Sesión completa':e.active&&e.own?'Aceptación':'';
   const key=e.id+what;
   return what&&!this.preferences()[key]&&!this.preferences()[f.id]&&!this.preferences()[what]?{what,key}:null;
 }
 readNotice(f:Friend,e:Match){const n=this.alert(f,e);if(n)this.mark(n.key);}
 changeInvite(action:'invite'|'revoke'){
   const prompt=action==='invite'?'¿Crear otro enlace? El anterior dejará de funcionar.':'¿Revocar el enlace? Ya no podrán usarlo para vincularse.';
   if(confirm(prompt))void this.run(action);
 }
 goTo(id:string){
   this.tab.set(this.groups().some(g=>g.id===id)?'Competencias':'Compañeros');
   setTimeout(()=>document.getElementById('gym-'+id)?.scrollIntoView({block:'start'}));
 }
 medals(f:Friend){
   let wins=0,losses=0,teams=0;
   for(const e of f.events){
     if(!this.visible(e.ends)||!e.done||!e.active||e.mine.status||e.other.status)continue;
     if(e.kind==='team'){if(e.mine.count+e.other.count>=e.details.goal)teams++;continue;}
     if(e.mine.count>e.other.count)wins++;
     if(e.other.count>e.mine.count)losses++;
   }
   return {wins,losses,teams};
 }
 pending=sessionStorage.getItem('gymInvite')||'';
 readonly modes:Record<string,string>={session:'Entrenar juntos',duel:'Duelo de constancia',team:'Meta en equipo',streak:'Racha semanal',reps:'Mano a mano',gain:'Superación personal'};
 exerciseId='bench-press';
 moves=this.store.exercises().filter(x=>x.tracking!=='duration');
 kind='duel';days=30;goal=12;routine='';editing='';
 private timer?:ReturnType<typeof setInterval>;
 private running=false;
 private controller=new AbortController();
 constructor(){
   afterNextRender(()=>{


     if(!this.owner)return;
     this.routine=this.initial()||this.store.routines()[0]?.id||'';
     if(this.initial())this.choose('session');
     void this.run(this.pending?'preview':'list');
     this.timer=setInterval(()=>{if(!document.hidden&&!this.running)void this.run('list',{},true);},12000);
   });
 }
 ngOnDestroy(){clearInterval(this.timer);this.controller.abort();}
 private async call(action:string,args:object={}){
   if(this.owner!==this.sync.account())throw Error('Cambió la cuenta.');
   const r=await fetch('/api/gym',{method:'POST',headers:{'Content-Type':'application/json','X-FitBox-Brand':'fitapp'},
     body:JSON.stringify({action,...args}),signal:this.controller.signal});
   const data=await r.json();
   if(!r.ok)throw Error(data.error||'Volvé a ingresar para continuar.');
   return data;
 }
 async run(action:string,args:object={},quiet=false){
   if(this.running||this.owner!==this.sync.account())return;
   this.running=true;
   if(!quiet){this.busy.set(true);this.message.set('');}
   try{
     if(action==='offer'&&this.kind==='session'){
       await this.sync.syncNow();
       if(this.sync.status()!=='synced')throw Error('Sincronizá tu cuenta primero.');
     }
     if(action!=='list'){
       const data=await this.call(action,{...args,...(['join','preview'].includes(action)?{token:this.pending}:{})});
       if(action==='preview'){this.preview.set(data.name);this.message.set('');}
       if(action==='join'){const name=this.preview();this.dismiss();this.tab.set('Compañeros');this.top();this.message.set('¡Listo! '+name+' y vos ya son GymBros.');}
       if(action==='invite'){
         const url=location.origin+'/#gymbro='+data.token;
         this.url.set(url);
         try{this.qr.set(await (await import('qrcode')).default.toDataURL(url,{width:380}));}
         catch{this.message.set('No se pudo crear el QR. Compartí el enlace.');}
       }
       if(action==='revoke'){this.url.set('');this.qr.set('');}
       if(action==='offer')this.editing='';
     }
     const data=await this.call('list');
     if(this.owner!==this.sync.account())return;
     this.preferences.set(data.prefs);
     this.groups.set(data.groups);
     this.notices.set(data.notices);
     if(action==='choice')delete this.drafts[(args as {link:string}).link];
     if(action==='createGroup'){this.chosen=[];this.message.set('Invitación enviada. El reto empieza cuando todos acepten.');this.top();}
     if(this.invited()&&!data.invited&&this.refreshed()&&action==='list'){
       const added=data.list.filter((f:Friend)=>!f.blocked&&!this.friends().some(x=>x.id===f.id));
       if(added.length===1){this.message.set(added[0].name+' y vos ya son GymBros.');this.tab.set('Compañeros');this.top();}
     }
     this.friends.set(data.list);this.invited.set(data.invited);
     if(!data.invited){this.url.set('');this.qr.set('');}
     this.refreshed.set(new Date().toLocaleTimeString('es-AR'));
     if(quiet&&this.message().startsWith('Sin conexión'))this.message.set('');
   }catch(e){
     if(action==='preview'){this.preview.set('');}
     this.friends.set([]);this.groups.set([]);this.notices.set([]);this.refreshed.set('');
     this.message.set(e instanceof Error&&!(e instanceof TypeError)?e.message:'Sin conexión. Volvé a intentar.');
   }finally{this.busy.set(false);this.running=false;}
 }
 dismiss(){this.pending='';sessionStorage.removeItem('gymInvite');this.preview.set('');this.message.set('');}
 async copy(){try{await navigator.clipboard.writeText(this.url());this.message.set('Enlace copiado.');}catch{this.message.set('Seleccioná y copiá el enlace.');}}
 whatsapp(){return 'https://wa.me/?text='+encodeURIComponent('¿Entrenamos juntos? Sumate a mis GymBros en FitBox '+this.url());}
 send(link:string){void this.run('offer',{link,exerciseId:this.exerciseId,kind:this.kind,goal:this.goal,days:this.days,routineId:this.routine});}
 remove(link:string,action:string){
   if(confirm('Se eliminarán sus actividades compartidas. Se conservan los entrenamientos personales. ¿Continuar?'))void this.run(action,{link});
 }
 launch(r:Routine){
   if(this.store.activeWorkout()){this.message.set('Terminá la sesión en curso primero.');return;}
   if(this.store.history().some(w=>w.routineId===r.id)){this.message.set('Ya participaste en esta sesión.');return;}
   if(this.store.startShared(r))this.start.emit();
   else this.message.set(this.store.actionError()||'No se pudo iniciar.');
 }
 date(s:string){return new Date(s).toLocaleString('es-AR',{dateStyle:'short',timeStyle:'short'});}
 rematch(link:string,e:Match){
   this.editing=link;
   this.choose(e.kind);
   this.days=e.details.days;this.goal=e.details.goal;
   this.exerciseId=e.details.exerciseId??'bench-press';
 }
 choose(mode:string){
   this.kind=mode;
   this.days=mode==='streak'?28:30;
   this.goal=mode==='streak'?3:mode==='team'?30:12;
 }
 unit(kind:string,count:number){return kind==='reps'?'rep':kind==='gain'?'%':kind==='streak'?(count===1?'semana':'semanas'):(count===1?'día':'días');}
 rule(kind:string){
   if(kind==='streak')return 'Gana la racha más larga de semanas de 7 días desde la aceptación. Cuenta un día por fecha con sesión completa.';
   if(kind==='gain'||kind==='reps')return 'Cada uno fija su carga con el mayor peso de su primera sesión completa. Se compara la mejor serie con esa misma carga. '+(kind==='gain'?'Gana el mayor porcentaje de mejora en otra sesión.':'Gana quien haga más repeticiones.')+' Los kilos son privados.';
   return 'Un punto por día con sesión completa (Argentina). '+(kind==='team'?'Suman juntos.':'Gana quien sume más días. Puede haber empate.');
 }
 result(e:Match){
   const a=e.mine.count,b=e.other.count,g=e.details.goal;
   if(e.mine.status||e.other.status)return 'Faltan datos para comparar.';
   if(e.kind==='team')return a+b>=g?'¡Meta lograda!':e.done?'Meta incompleta':'Les faltan '+(g-a-b)+' días entre ambos.';
   if(!e.done)return a===b?'Van empatados':a>b?'Vas adelante':'Tu GymBro va adelante';
   return a===b?'Empate':a>b?'Ganaste':'Ganó tu GymBro';
 }
}
