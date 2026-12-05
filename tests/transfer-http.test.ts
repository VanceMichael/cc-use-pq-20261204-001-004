import {strict as a} from 'node:assert';
import test from 'node:test';
import {slot,apiFixture} from './support.js';

test('移交接送经真实 HTTP：查询列出计划、交出、试机与接手后故障',async t=>{
  const service=await apiFixture();
  t.after(service.close);
  const d=service.command;
  const first=slot('first',120,'hall',['aud','tech'],1);
  first.equipment.push({cue:'caption',device:'caption'},{cue:'caption-end',device:'caption'});
  const second=slot('second',300,'side',['aud2','tech2'],2);
  second.equipment=[{cue:'caption',device:'caption'},{cue:'caption-end',device:'caption'},
    {cue:'lamp',device:'other-light'},{cue:'screen',device:'amp'}];
  await d('sched',10,'propose',{id:'show',base:0,title:'两场共用字幕机',slots:[first,second]});
  await d('chief',11,'activate',{id:'show'});
  await d('chief',100,'open',{slot:'first',programme:1});
  for (const [actor,kind,key] of [
    ['aud','crew','aud'],['tech','crew','tech'],['aud','audience','first'],['chief','stage','hall'],
    ['tech','device','light'],['tech','device','projector'],
  ]) await d(actor,100,'check',{kind,key},'first');
  await d('chief',100,'attest',{phase:'content',pack:'pack-1',edition:1,description:'核对'},'first');
  await d('tech',100,'attest',{phase:'technician',pack:'pack-1',edition:1,description:'空台'},'first');
  await d('chief',120,'start',{},'first');
  await d('tech',120,'cue',{cue:'lamp',action:'run'},'first');
  await d('tech',200,'cue',{cue:'screen',action:'run'},'first');
  await d('tech',205,'cue',{cue:'caption',action:'run'},'first');
  await d('tech',215,'cue',{cue:'caption-end',action:'run'},'first');
  await d('chief',216,'release',{id:'m1',device:'caption',to:'second'},'first');
  await d('tech',220,'trouble',{id:'carry',device:'caption',basis:'途中接口松脱'});
  await d('chief',226,'repair',{id:'carry',resolution:'重新固定'});
  await d('tech2',230,'deliver',{id:'m1'});
  await d('tech2',250,'trial',{id:'m1',note:'字幕同步'});
  const view=await (await service.get('/ops/transfer?id=m1','chief')).json();
  a.equal(view.count,1);
  const row=view.transfers[0];
  a.equal(row.state,'delivered');
  a.deepEqual(row.actual.releasedAt,216);
  a.deepEqual(row.actual.deliveredAt,230);
  a.equal(row.actual.earlyRelease,row.planned.sourcePlannedRelease-216);
  a.equal(row.trial.current.at,250);
  a.equal(row.destinationReady,true);
  a.deepEqual(row.faults.map((v:any)=>v.phase),['in-transit']);
  const listed=await (await service.get('/ops/transfer?device=caption','chief')).json();
  a.equal(listed.count,1);
  const afterEnd=await (await service.get('/ops/transfer?slot=first','chief')).json();
  a.equal(afterEnd.count,1);
  a.equal((await service.get('/ops/transfer?id=m1','screen')).status,403);
});
