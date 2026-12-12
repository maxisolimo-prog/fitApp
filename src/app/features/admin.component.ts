import { Component, HostListener, OnDestroy, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

interface DirectoryEntry {
  id:number; name:string; email:string; created:string; seen:string|null; last:string|null;
  signedIn:boolean; online:boolean; training:boolean; learner:boolean; students:number; sessions:number; week:number;
}
interface Overview {
  updated:string; count:number; page:number; users:DirectoryEntry[];
  monthly:{used:number;limit:number;remaining:number;resetsAt:string}|null;
  metrics:{total:number;online:number;today:number;training:number;newUsers:number;
    trained:number;previous:number;repeated:number;regular:number;activated:number;
    workouts:number;coaches:number;students:number;inactive:number};
}

@Component({
  selector:'app-admin',
  imports:[FormsModule],
  templateUrl:'./admin.component.html',
  styleUrl:'./admin.component.css'
})
export class AdminComponent implements OnDestroy {
  readonly data = signal<Overview|null>(null);
  readonly busy = signal(false);
  readonly locked = signal(false);
  readonly error = signal('');
  readonly filters = [
    ['all','Todas las cuentas'],['online','En línea'],['training','Entrenando ahora'],
    ['today','Activos hoy'],['new','Altas en 7 días'],['trained','Entrenaron en 7 días'],
    ['previous','Entrenaron en los 7 días previos'],['activated','Con entrenamientos'],
    ['repeated','Entrenaron en ambos períodos'],['regular','Dos días o más'],
    ['never','Sin primer entrenamiento'],['inactive','Sin entrenar en 7 días, con historial'],
    ['coaches','Profesores vinculados'],['students','Alumnos vinculados']
  ];
  private request?:AbortController;
  private readonly timer=setInterval(()=>this.refresh(),30000);
  filter='all';
  query='';
  search='';
  password='';
  private readonly format = new Intl.DateTimeFormat('es-AR',{timeZone:'America/Argentina/Buenos_Aires',dateStyle:'short',timeStyle:'short'});

  constructor(){void this.load();}
  ngOnDestroy(){clearInterval(this.timer);this.request?.abort();}
  @HostListener('document:visibilitychange')
  refresh(){
    if(document.hidden){this.request?.abort(); this.data.set(null);this.password='';}
    else if(!this.locked()&&!this.busy())void this.load(this.data()?.page);
  }
  date(value:string|null){return value?this.format.format(new Date(value)):'Sin registro';}
  ratio(n:number,d:number){return d ? Math.round(100*n/d)+'%' : '—';}
  select(key:string,scroll=false){
    this.filter=key;
    if(scroll)this.query='';
    this.search=this.query.trim();
    void this.load();
    if(scroll)document.getElementById('admin-directory')?.scrollIntoView({block:'start'});
  }
  private post(path:string,body:unknown,signal:AbortSignal){
    return fetch('/api/admin/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
  }
  async load(page=1,action:'unlock'|'lock'|''=''){
    this.request?.abort();
    const {signal}=this.request=new AbortController();
    this.busy.set(true);
    this.error.set('');
    try {
      if(action){
        const password=this.password;
        this.password='';
        if(action==='lock'){this.data.set(null);this.locked.set(true);}
        const result=await this.post(action,action==='lock'?{}:{password},signal);
        if(!result.ok)throw Error((await result.json()).error || 'No pudimos completar la operación.');
        if(action==='lock')return;
      }
      const res=await this.post('overview',{filter:this.filter,q:this.search,page},signal);
      if(res.status===423){this.data.set(null);this.locked.set(true);return;}
      if(!res.ok)throw Error((await res.json()).error || 'El panel no está disponible.');
      const data:Overview=await res.json();
      if(signal.aborted)return;
      this.data.set(data);
      this.locked.set(false);
    } catch(error){
      if(signal.aborted)return;
      this.data.set(null);
      this.error.set(error instanceof Error && !(error instanceof TypeError) && !(error instanceof SyntaxError)
        ?error.message:'Sin datos. Revisá tu conexión y volvé a intentar.');
    } finally {if(this.request?.signal===signal)this.busy.set(false);}
  }
}
