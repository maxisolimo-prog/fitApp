import {Component,effect,input,signal} from '@angular/core';

@Component({
 selector:'app-gym-live',
 template:`<div class="banner" role="status">
   <p><strong>GymBro · {{message()}}</strong><br><small>{{detail()}}</small></p>
   <button type="button" class="btn btn-secondary btn-small" (click)="paused.set(!paused())">{{paused()?'Reanudar':'Avisar pausa'}}</button>
 </div>`
})
export class GymLiveComponent{
 readonly routine=input.required<string>();
 readonly paused=signal(false);
 readonly message=signal('Conectando…');
 readonly detail=signal('');
 constructor(){
   effect(cleanup=>{
     const event=this.routine().slice(4),paused=this.paused();
     let stopped=false;
     const controller=new AbortController();
     const tick=async()=>{
       if(document.hidden||stopped)return;
       try{
         const res=await fetch('/api/gym',{method:'POST',headers:{'Content-Type':'application/json','X-FitBox-Brand':'fitapp'},
           signal:controller.signal,body:JSON.stringify({action:'live',event,paused})});
         if(res.status===409||res.status===401){
           this.message.set('Sesión compartida cerrada');this.detail.set('Podés terminar tu registro personal.');stopped=true;return;
         }
         if(!res.ok)throw Error();
         const {partner,age,paused:otherPaused}=await res.json();
         if(stopped)return;
         const offline=age===null||age>25;
         this.message.set(['Finalizó','Parcial'].includes(partner.status)?partner.status:
           offline?'Sin señal reciente':otherPaused?'En pausa':partner.status);
         this.detail.set((partner.exercise?partner.exercise+' · ':'')+partner.count+' '+(partner.count===1?'serie':'series')+' · '+new Date().toLocaleTimeString('es-AR')+(paused?' · Avisaste pausa':''));
       }catch{if(!stopped){this.message.set('Sin conexión');this.detail.set('Se actualizará al reconectar.');}}
     };
     void tick();
     const timer=setInterval(tick,8000);
     document.addEventListener('visibilitychange',tick);
     cleanup(()=>{stopped=true;controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',tick);});
   });
 }
}
