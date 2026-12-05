import {strict as a} from 'node:assert';
import test from 'node:test';
import {deviceReadyForSlot,postHandoverFaults,transferBoard} from '../src/show/device-transfer.js';
import {gate} from '../src/show/readiness.js';
import {slot,setUp} from './support.js';

// 甲场在 hall，乙场在 side，共用流动字幕机 caption。
// 甲场字幕段在演出后半段；乙场开门前需要试机。
// 两场之间原有的设备排期本身不冲突，因此移交可以在甲场字幕段结束后提前发生。
function scene() {
  const f=setUp();
  const first=slot('first',120,'hall',['aud','tech'],1);
  first.equipment.push({cue:'caption',device:'caption'},{cue:'caption-end',device:'caption'});
  const second=slot('second',300,'side',['aud2','tech2'],2);
  second.equipment=[{cue:'caption',device:'caption'},{cue:'caption-end',device:'caption'},
    {cue:'lamp',device:'other-light'},{cue:'screen',device:'amp'}];
  f.plan([first,second]);
  return f;
}

function startFirst(f:ReturnType<typeof scene>) {
  f.open('first',100);
  f.ready('first',100);
  f.run('chief',120,'start',{},'first');
}

test('甲场字幕提示全部办结后才可交回，未办的非关键提示仍拦住移交',t=>{
  const f=scene();
  t.after(()=>f.store.close());
  startFirst(f);
  f.run('tech',120,'cue',{cue:'lamp',action:'run'},'first');
  f.run('tech',200,'cue',{cue:'screen',action:'run'},'first');
  // 字幕第一条已办，第二条按核定安排仍要用原机
  f.run('tech',200,'cue',{cue:'caption',action:'run'},'first');
  f.fails(()=>f.run('chief',201,'release',{id:'m1',device:'caption',to:'second'},'first'),'cue-pending');
  a.equal(f.store.state().transfers.length,0);
  // 不能因为先办了几条就提前放行；把最后一条也办结后才可交出
  f.run('tech',210,'cue',{cue:'caption-end',action:'run'},'first');
  const moved=f.run('chief',211,'release',{id:'m1',device:'caption',to:'second'},'first');
  a.equal(moved.state,'in-transit');
  a.deepEqual(moved.cues,['caption','caption-end']);
  a.equal(moved.releasedAt,211);
  a.equal(moved.readyAt,223);
  a.equal(moved.planned.sourcePlannedRelease,moved.planned.sourcePlannedStart+120+12);
  const report=transferBoard(f.store.state(),{id:'m1'}).transfers[0];
  a.equal(report.actual.earlyRelease,moved.planned.sourcePlannedRelease-211);
  a.ok(report.actual.earlyRelease>0);
  a.equal(report.faults.length,0);
});

test('乙场在接收舞台签收并试机后具备开演条件，计划时刻或甲场检查都不算',t=>{
  const f=scene();
  t.after(()=>f.store.close());
  startFirst(f);
  f.run('tech',120,'cue',{cue:'lamp',action:'run'},'first');
  f.run('tech',200,'cue',{cue:'screen',action:'run'},'first');
  f.run('tech',205,'cue',{cue:'caption',action:'run'},'first');
  f.run('tech',215,'cue',{cue:'caption-end',action:'run'},'first');
  f.run('chief',216,'release',{id:'m1',device:'caption',to:'second'},'first');

  // 计划时刻到了但设备未送达：不能开门，更不能开演
  f.fails(()=>f.open('second',300),'device-trial');
  a.equal(f.store.state().turns.some(v=>v.id==='second'),false);

  // 在计划开始前完成接收并试机
  f.fails(()=>f.run('tech2',220,'deliver',{id:'m1'}),'transfer-time');
  f.run('tech2',228,'deliver',{id:'m1'});
  const trial=f.run('tech2',270,'trial',{id:'m1',note:'字幕与主屏同步'});
  a.equal(trial.current,true);
  a.equal(trial.trial.stage,'side');

  // 乙场其它准备照常，唯独字幕机只做过甲场的检查
  f.open('second',292);
  f.run('aud2',292,'check',{kind:'crew',key:'aud2'},'second');
  f.run('tech2',292,'check',{kind:'crew',key:'tech2'},'second');
  f.run('aud2',292,'check',{kind:'audience',key:'second'},'second');
  f.run('chief',292,'check',{kind:'stage',key:'side'},'second');
  f.run('tech2',292,'check',{kind:'device',key:'other-light'},'second');
  f.run('tech2',292,'check',{kind:'device',key:'amp'},'second');
  f.run('chief',292,'attest',{phase:'content',pack:'pack-2',edition:2,description:'核对换景素材'},'second');
  f.run('tech2',292,'attest',{phase:'technician',pack:'pack-2',edition:2,description:'空台检查'},'second');
  const ready=gate(f.store.state(),f.store.state().turns.find(v=>v.id==='second')!);
  a.equal(ready.ready,true);
  const carried=deviceReadyForSlot(f.store.state(),{
    id:'second',stage:'side',equipment:[{cue:'caption',device:'caption'}],
  },'caption');
  a.equal(carried.ready,true);
  // 旧式设备检查只对甲场那次有效；乙场按接收后的试机判定
  f.fails(()=>f.run('chief',295,'start',{},'second'),'time');
  f.run('chief',300,'start',{},'second');
  a.equal(f.store.state().turns.find(v=>v.id==='second')!.actualStart,300);
});

test('运送途中故障挡住送达，送达后故障使试机失效，甲场已用过的安排不变',t=>{
  const f=scene();
  t.after(()=>f.store.close());
  startFirst(f);
  f.run('tech',120,'cue',{cue:'lamp',action:'run'},'first');
  f.run('tech',200,'cue',{cue:'screen',action:'run'},'first');
  f.run('tech',205,'cue',{cue:'caption',action:'run'},'first');
  f.run('tech',215,'cue',{cue:'caption-end',action:'run'},'first');
  f.run('chief',216,'release',{id:'m1',device:'caption',to:'second'},'first');
  // 运送途中故障：未修复前不能签收，也不能试机
  const jam=f.run('tech',220,'trouble',{id:'belt',device:'caption',basis:'搬运途中卡带'});
  a.deepEqual(jam.held,[]);
  f.fails(()=>f.run('tech2',228,'deliver',{id:'m1'}),'device');
  f.fails(()=>f.run('tech2',229,'trial',{id:'m1'}),'transfer-state');
  const during=transferBoard(f.store.state(),{id:'m1'}).transfers[0];
  a.equal(during.destinationReady,false);
  a.equal(during.faults[0].phase,'in-transit');
  a.equal(during.faults[0].blocksDelivery,true);
  f.run('chief',230,'repair',{id:'belt',resolution:'重新穿带'});
  f.run('tech2',231,'deliver',{id:'m1'});
  f.run('tech2',233,'trial',{id:'m1'});
  // 送达后、开演前再出一次故障
  f.run('tech',235,'trouble',{id:'drop',device:'caption',basis:'试机后掉帧'});
  const state=f.store.state();
  const report=transferBoard(state,{id:'m1'}).transfers[0];
  a.equal(report.destinationReady,false);
  a.equal(report.trial.currentValid,false);
  const faults=postHandoverFaults(state,state.transfers[0]);
  a.deepEqual(faults.map(v=>v.phase),['in-transit','destination']);
  a.equal(faults[0].blocksDelivery,false);
  a.equal(faults[0].invalidatesTrial,false);
  a.equal(faults[1].invalidatesTrial,true);
  a.equal(faults[1].destinationStartBlocked,true);
  f.run('chief',236,'repair',{id:'drop',resolution:'换线复测'});
  f.run('tech2',238,'trial',{id:'m1',note:'复测同步'});
  a.equal(transferBoard(f.store.state(),{id:'m1'}).transfers[0].destinationReady,true);
});

test('接收方已用过不能退回；未用过且开演前才可退回，退回后乙场不能开演',t=>{
  const f=scene();
  t.after(()=>f.store.close());
  startFirst(f);
  f.run('tech',120,'cue',{cue:'lamp',action:'run'},'first');
  f.run('tech',200,'cue',{cue:'screen',action:'run'},'first');
  f.run('tech',205,'cue',{cue:'caption',action:'run'},'first');
  f.run('tech',215,'cue',{cue:'caption-end',action:'run'},'first');
  f.run('chief',216,'release',{id:'m1',device:'caption',to:'second'},'first');
  f.run('tech2',228,'deliver',{id:'m1'});
  f.run('tech2',240,'trial',{id:'m1'});
  f.open('second',280);
  f.fails(()=>f.run('tech2',281,'return',{id:'m1',reason:'临时调回'}),'role');
  const back=f.run('chief',282,'return',{id:'m1',reason:'甲场临时加演'});
  a.equal(back.state,'returned');
  a.equal(back.returnedAt,282);
  const report=transferBoard(f.store.state(),{id:'m1'}).transfers[0];
  a.equal(report.destinationReady,false);
  a.equal(report.returnable,false);
  a.equal(report.impact.returnBlockedAfterUse,false);
  // 开演前可以退回；退回后不能补签收，也不能靠计划时刻开演
  f.fails(()=>f.run('tech2',283,'deliver',{id:'m1'}),'transfer-state');
  f.fails(()=>f.run('tech2',284,'trial',{id:'m1'}),'transfer-state');
  const ready=gate(f.store.state(),f.store.state().turns.find(v=>v.id==='second')!);
  a.ok(ready.lacking.some(x=>x.includes('caption:returned')));
});

test('乙场用过之后故障不能再退回，且已用事实写进影响判定',t=>{
  const f=scene();
  t.after(()=>f.store.close());
  startFirst(f);
  f.run('tech',120,'cue',{cue:'lamp',action:'run'},'first');
  f.run('tech',200,'cue',{cue:'screen',action:'run'},'first');
  f.run('tech',205,'cue',{cue:'caption',action:'run'},'first');
  f.run('tech',215,'cue',{cue:'caption-end',action:'run'},'first');
  f.run('chief',216,'release',{id:'m1',device:'caption',to:'second'},'first');
  f.run('tech2',228,'deliver',{id:'m1'});
  f.run('tech2',240,'trial',{id:'m1',note:'开演前试机'});
  f.open('second',280);
  f.run('tech2',280,'check',{kind:'crew',key:'tech2'},'second');
  f.run('aud2',280,'check',{kind:'crew',key:'aud2'},'second');
  f.run('aud2',280,'check',{kind:'audience',key:'second'},'second');
  f.run('chief',280,'check',{kind:'stage',key:'side'},'second');
  f.run('tech2',280,'check',{kind:'device',key:'other-light'},'second');
  f.run('tech2',280,'check',{kind:'device',key:'amp'},'second');
  f.run('chief',280,'attest',{phase:'content',pack:'pack-2',edition:2,description:'核对'},'second');
  f.run('tech2',280,'attest',{phase:'technician',pack:'pack-2',edition:2,description:'空台'},'second');
  f.run('chief',300,'start',{},'second');
  f.run('tech2',301,'cue',{cue:'lamp',action:'run'},'second');
  f.run('tech2',363,'cue',{cue:'caption',action:'run'},'second');
  a.equal(f.store.state().transfers[0].usedAt,363);
  f.run('tech2',364,'trouble',{id:'late',device:'caption',basis:'使用后黑屏'});
  const report=transferBoard(f.store.state(),{id:'m1'}).transfers[0];
  a.equal(report.used,true);
  a.equal(report.returnable,false);
  a.equal(report.impact.returnBlockedAfterUse,true);
  a.equal(report.faults[0].afterUse,true);
  a.equal(report.faults[0].returnForbidden,true);
  f.fails(()=>f.run('chief',365,'return',{id:'m1',reason:'换备用'}),'transfer-used');
});
