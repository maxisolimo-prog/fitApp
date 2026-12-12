import test from 'node:test';
import assert from 'node:assert/strict';
import { followup, type StudentWeek } from '../src/weekly-followup.ts';

test('coach counts the accepted plan in Argentina once per date, separating partial and unrelated sessions',()=>{
  const id='asignada-123-1';
  const state:StudentWeek={
    weeklyPlan:[id,null,id,null,id,null,null], previousWeeks:[],schedule:[],pending:1,
    accepted:new Map([[id,'2026-12-09T12:00:00.000Z']]),
    sessions:[
      {routineId:id,finishedAt:'2026-12-07T20:30:00.000Z',partial:false},
      {routineId:id,finishedAt:'2026-12-09T10:30:00.000Z',partial:false},
      {routineId:id,finishedAt:'2026-12-10T01:30:00.000Z',partial:true},
      {routineId:'personal',finishedAt:'2026-12-11T15:30:00.000Z',partial:false},
    ],
  };
  assert.deepEqual(followup(state,'2026-12-11'),{planned:2,completed:0,partial:1,next:'2026-12-11',pending:1});
  state.sessions.push(...[1,2].map(()=>({routineId:id,finishedAt:'2026-12-11T17:00:00.000Z',partial:false})));
  state.schedule.push({id:'1',date:'2026-12-14',routineId:null});
  assert.deepEqual(followup(state,'2026-12-11'),{planned:2,completed:1,partial:1,next:'2026-12-16',pending:1});
  state.weeklyPlan.fill(null);
  state.schedule.push({id:'2',date:'2027-01-20',routineId:id});
  assert.equal(followup(state,'2026-12-11').next,'2027-01-20');
});
