import {check,find,key,shape,string} from '../domain/input.js';
import {note,recent,type Context,type State,type Trouble,type Turn} from '../domain/model.js';
import {programmeEdition} from '../domain/registry.js';

function openFault(state:{troubles:Trouble[]},device:string):Trouble|undefined {
  return state.troubles.find(v=>v.device===device&&v.resolvedAt===null);
}

export interface DeviceTrial {
  at:number;
  by:string;
  stage:string;
  slot:string;
  note:string|null;
}

export interface DevicePlan {
  sourcePlannedStart:number;
  sourcePlannedRelease:number;
  destinationPlannedStart:number;
  destinationAdmission:number;
  originalGap:number;
}

export interface DeviceTransfer {
  id:string;
  device:string;
  from:string;
  to:string;
  cues:string[];
  planned:DevicePlan;
  state:'in-transit'|'delivered'|'returned';
  releasedAt:number;
  readyAt:number;
  releasedBy:string;
  deliveredAt:number|null;
  receivedBy:string|null;
  trials:DeviceTrial[];
  usedAt:number|null;
  usedBy:string|null;
  returnedAt:number|null;
  returnedBy:string|null;
  returnReason:string|null;
}

export function transfersFor(
  state:{transfers:DeviceTransfer[]},
  device:string,
  from?:string,
  to?:string,
):DeviceTransfer[] {
  return (state.transfers??[]).filter(v=>v.device===device&&
    (from===undefined||v.from===from)&&(to===undefined||v.to===to));
}

export function latestTransfer(
  state:{transfers:DeviceTransfer[]},
  device:string,
  from?:string,
  to?:string,
):DeviceTransfer|undefined {
  return transfersFor(state,device,from,to).at(-1);
}

export function activeTransfer(
  state:{transfers:DeviceTransfer[]},
  device:string,
  from?:string,
  to?:string,
):DeviceTransfer|undefined {
  return transfersFor(state,device,from,to).find(v=>v.state!=='returned');
}

export function currentTrial(transfer:DeviceTransfer):DeviceTrial|null {
  return transfer.trials.at(-1)??null;
}

export function latestTrouble(state:{troubles:Trouble[]},device:string):Trouble|undefined {
  return state.troubles.filter(v=>v.device===device).at(-1);
}

export function trialIsCurrent(
  transfer:DeviceTransfer,
  latest:Trouble|undefined,
  stage?:string,
):boolean {
  const trial=currentTrial(transfer);
  if (!trial) return false;
  if (stage!==undefined&&trial.stage!==stage) return false;
  if (!latest) return true;
  return latest.resolvedAt!==null&&trial.at>=latest.resolvedAt;
}

export function transferReady(state:State,transfer:DeviceTransfer,stage?:string):boolean {
  if (transfer.state!=='delivered') return false;
  if (openFault(state,transfer.device)) return false;
  return trialIsCurrent(transfer,latestTrouble(state,transfer.device),stage);
}

export function transferredDevice(state:State,slot:string,device:string):DeviceTransfer|undefined {
  const history=transfersFor(state,device,undefined,slot);
  return history.at(-1);
}

function slotPlan(state:State,slot:string) {
  const row=find(recent(state).slots,slot,'当前场次');
  const edition=programmeEdition(state,row.production,row.version);
  return {slot:row,edition};
}

function planned(state:State,from:string,to:string):DevicePlan {
  const source=slotPlan(state,from);
  const destination=slotPlan(state,to);
  const sourceStage=find(state.stages,source.slot.stage,'舞台');
  const sourcePlannedRelease=source.slot.starts+source.edition.duration+sourceStage.turnSeconds;
  return {
    sourcePlannedStart:source.slot.starts,
    sourcePlannedRelease,
    destinationPlannedStart:destination.slot.starts,
    destinationAdmission:destination.slot.admission,
    originalGap:destination.slot.admission-sourcePlannedRelease,
  };
}

export function releaseDevice(s:State,ctx:Context,t:Turn,raw:unknown) {
  const d=shape(raw,['id','device','to']);
  const id=key(d.id,'设备移交');
  const device=find(s.devices,key(d.device,'设备'),'设备');
  const to=key(d.to,'接收场次');
  const destination=find(recent(s).slots,to,'接收场次');
  check(!(s.transfers??[]).some(v=>v.id===id),'transfer','设备移交编号已经使用');
  check(['live','held','clearance','closed'].includes(t.status),'run-state','仅已开演或清场的场次可移交设备');
  check(ctx.actor.role==='manager'||(ctx.actor.role==='operator'&&t.slot.crew.includes(ctx.actor.id)),
    'staff','仅本场负责人或操作员可交回设备');
  check(t.slot.equipment.some(v=>v.device===device.id),'device','该设备不属于本场安排');
  check(destination.starts>t.slot.starts,'transfer-order','接收场次应晚于交出本场');
  check(destination.stage!==t.slot.stage,'transfer-stage','设备交接应在不同舞台之间，同台无需移交');
  check(destination.equipment.some(v=>v.device===device.id),'device','接收场次未安排该设备');
  const fromStage=find(s.stages,t.slot.stage,'舞台');
  const toStage=find(s.stages,destination.stage,'舞台');
  check(device.stages.includes(fromStage.id)&&device.stages.includes(toStage.id),
    'device','设备不能在这两个舞台间流动');
  const receiver=s.turns.find(v=>v.id===destination.id);
  check(!receiver||receiver.actualStart===null,'transfer-late','接收场次已经开演，不能再接收设备');
  check(!activeTransfer(s,device.id),'transfer-open','该设备已有未结束的移交');
  const cues=t.slot.equipment.filter(v=>v.device===device.id).map(v=>v.cue);
  const done=new Set(t.execution.map(v=>v.cue));
  const pending=['live','held'].includes(t.status)?cues.filter(cue=>!done.has(cue)):[];
  check(!pending.length,'cue-pending','仍有按核定安排要用原机的提示未办结：'+pending.join(', '));
  const info:DeviceTransfer={
    id,device:device.id,from:t.id,to:destination.id,cues,
    planned:planned(s,t.id,destination.id),
    state:'in-transit',releasedAt:ctx.at,
    readyAt:ctx.at+device.removeSeconds+device.setupSeconds,
    releasedBy:ctx.actor.id,
    deliveredAt:null,receivedBy:null,trials:[],usedAt:null,usedBy:null,
    returnedAt:null,returnedBy:null,returnReason:null,
  };
  s.transfers.push(info);
  note(ctx,'device-release',t.id,{id,device:device.id,to:destination.id,cues,pending:[]});
  return info;
}

function destinationTransfer(s:State,id:string) {
  const transfer=find(s.transfers??[],id,'设备移交');
  check(transfer.state!=='returned','transfer-state','设备已经退回，不能再办理');
  const destination=find(recent(s).slots,transfer.to,'接收场次');
  return {transfer,destination};
}

export function receiveDevice(s:State,ctx:Context,raw:unknown) {
  const d=shape(raw,['id']);
  const {transfer,destination}=destinationTransfer(s,key(d.id,'设备移交'));
  check(transfer.state==='in-transit','transfer-state','设备不在运送中');
  check(ctx.actor.role==='operator'||ctx.actor.role==='manager','transfer-staff','需接收场次的操作员或负责人签收');
  check(ctx.actor.role!=='operator'||destination.crew.includes(ctx.actor.id),
    'transfer-staff','需接收场次计划内的操作员签收');
  const receiver=s.turns.find(v=>v.id===destination.id);
  check(!receiver||receiver.actualStart===null,'transfer-late','接收场次已经开演，不能再签收设备');
  check(ctx.at>=transfer.readyAt,'transfer-time','尚未完成拆线、搬运和布置');
  check(!openFault(s,transfer.device),'device','运送途中设备仍在故障中，不能签收');
  transfer.state='delivered';
  transfer.deliveredAt=ctx.at;
  transfer.receivedBy=ctx.actor.id;
  note(ctx,'device-delivery',transfer.to,{id:transfer.id,device:transfer.device,from:transfer.from});
  return transfer;
}

export function trialDevice(s:State,ctx:Context,raw:unknown) {
  const d=shape(raw,['id'],['note']);
  const {transfer,destination}=destinationTransfer(s,key(d.id,'设备移交'));
  check(transfer.state==='delivered','transfer-state','设备尚未在接收舞台签收');
  check(ctx.actor.role==='operator'&&destination.crew.includes(ctx.actor.id),
    'trial-staff','需接收场次计划内的操作员试机');
  const stage=find(s.stages,destination.stage,'舞台');
  check(openFault(s,transfer.device)===undefined,'device','设备仍在故障中，不能试机');
  check(ctx.at>=transfer.deliveredAt!, 'transfer-time','签收前不能试机');
  const receiver=s.turns.find(v=>v.id===destination.id);
  check(!receiver||receiver.actualStart===null,'transfer-late','接收场次已经开演，不能再试机');
  const noteText=d.note===undefined||d.note===null?null:string(d.note,'试机说明',360);
  const trial:DeviceTrial={at:ctx.at,by:ctx.actor.id,stage:stage.id,slot:destination.id,note:noteText};
  transfer.trials.push(trial);
  note(ctx,'device-trial',destination.id,{id:transfer.id,device:transfer.device,stage:stage.id});
  return {transfer,trial,current:trialIsCurrent(transfer,latestTrouble(s,transfer.device),stage.id)};
}

function destinationUsed(s:State,transfer:DeviceTransfer):boolean {
  if (transfer.usedAt!==null) return true;
  const turn=s.turns.find(v=>v.id===transfer.to);
  if (!turn) return false;
  const cues=new Set(turn.slot.equipment.filter(v=>v.device===transfer.device).map(v=>v.cue));
  return turn.execution.some(v=>cues.has(v.cue)&&v.action==='run');
}

export function returnDevice(s:State,ctx:Context,raw:unknown) {
  const d=shape(raw,['id','reason']);
  const {transfer,destination}=destinationTransfer(s,key(d.id,'设备移交'));
  check(ctx.actor.role==='manager','return-role','仅值班负责人可决定退回设备');
  check(transfer.state==='in-transit'||transfer.state==='delivered','transfer-state','设备已在原处，无需退回');
  check(!destinationUsed(s,transfer),'transfer-used','接收方已在本场使用该设备，不能退回');
  const receiver=s.turns.find(v=>v.id===destination.id);
  check(!receiver||receiver.actualStart===null,'transfer-unsafe','接收场次已经开始，送回途中不再安全');
  const why=string(d.reason,'退回原因',360);
  transfer.state='returned';
  transfer.returnedAt=ctx.at;
  transfer.returnedBy=ctx.actor.id;
  transfer.returnReason=why;
  note(ctx,'device-return',transfer.to,{id:transfer.id,device:transfer.device,from:transfer.from,reason:why});
  return transfer;
}

export function markDeviceUsed(s:State,ctx:Context,turn:Turn,device:string|null) {
  if (!device) return;
  const transfer=activeTransfer(s,device,undefined,turn.id);
  if (!transfer||transfer.state!=='delivered') return;
  if (transfer.usedAt===null) {
    transfer.usedAt=ctx.at;
    transfer.usedBy=ctx.actor.id;
    note(ctx,'device-use',turn.id,{id:transfer.id,device});
  }
}

export function deviceReadyForSlot(s:State,slot:{id:string;stage:string;equipment:{cue:string;device:string}[]},device:string) {
  const transfer=transferredDevice(s,slot.id,device);
  if (!transfer) return {required:false,ready:true,transfer:null,reason:null};
  if (transfer.state==='returned') {
    return {required:true,ready:false,transfer,reason:'returned'};
  }
  if (transfer.state==='in-transit') {
    return {required:true,ready:false,transfer,reason:'in-transit'};
  }
  if (openFault(s,transfer.device)) {
    return {required:true,ready:false,transfer,reason:'fault'};
  }
  const trial=currentTrial(transfer);
  if (!trial||trial.stage!==slot.stage) {
    return {required:true,ready:false,transfer,reason:trial?'wrong-stage':'untried'};
  }
  if (!trialIsCurrent(transfer,latestTrouble(s,transfer.device),slot.stage)) {
    return {required:true,ready:false,transfer,reason:'stale-trial'};
  }
  return {required:true,ready:true,transfer,reason:null};
}

interface HandoverFault {
  id:string;
  device:string;
  observedAt:number;
  resolvedAt:number|null;
  phase:'in-transit'|'destination';
  afterUse:boolean;
  deliveredAt:number|null;
  usedAt:number|null;
  blocksDelivery:boolean;
  invalidatesTrial:boolean;
  destinationStartBlocked:boolean;
  returnForbidden:boolean;
}

export function postHandoverFaults(s:State,transfer:DeviceTransfer):HandoverFault[] {
  return s.troubles.filter(v=>v.device===transfer.device&&v.observedAt>=transfer.releasedAt).map(v=>{
    const inTransit=transfer.deliveredAt===null||v.observedAt<transfer.deliveredAt;
    const afterUse=transfer.usedAt!==null&&v.observedAt>=transfer.usedAt;
    return {
      id:v.id,device:v.device,observedAt:v.observedAt,resolvedAt:v.resolvedAt,
      phase:inTransit?'in-transit':'destination',
      afterUse,deliveredAt:transfer.deliveredAt,usedAt:transfer.usedAt,
      blocksDelivery:inTransit&&v.resolvedAt===null,
      invalidatesTrial:!inTransit,
      destinationStartBlocked:transfer.state!=='delivered'||(!inTransit&&v.resolvedAt===null),
      returnForbidden:afterUse,
    };
  });
}

export function transferReport(s:State,transfer:DeviceTransfer) {
  const source=find(recent(s).slots,transfer.from,'交出记录');
  const destination=find(recent(s).slots,transfer.to,'接收记录');
  const destinationTurn=s.turns.find(v=>v.id===destination.id);
  const latest=latestTrouble(s,transfer.device);
  const trial=currentTrial(transfer);
  const ready=deviceReadyForSlot(s,destinationTurn?.slot??destination,transfer.device).ready;
  const sourceTurn=s.turns.find(v=>v.id===source.id);
  return {
    ...transfer,
    planned:transfer.planned,
    actual:{
      releasedAt:transfer.releasedAt,readyAt:transfer.readyAt,
      deliveredAt:transfer.deliveredAt,firstTrialAt:trial?.at??null,
      usedAt:transfer.usedAt,returnedAt:transfer.returnedAt,
      earlyRelease:transfer.planned.sourcePlannedRelease-transfer.releasedAt,
      deliveryAfterReady:transfer.deliveredAt!==null?transfer.deliveredAt-transfer.readyAt:null,
    },
    source:{slot:source.id,stage:source.stage,status:sourceTurn?.status??'scheduled',
      plannedRelease:transfer.planned.sourcePlannedRelease},
    destination:{slot:destination.id,stage:destination.stage,
      status:destinationTurn?.status??'scheduled',
      openedAt:destinationTurn?.createdAt??null,startedAt:destinationTurn?.actualStart??null,
      admission:destination.admission,plannedStart:destination.starts},
    trial:{current:trial,currentValid:trialIsCurrent(transfer,latest,find(s.stages,destination.stage,'舞台').id),
      afterLatestFault:Boolean(latest)},
    used:destinationUsed(s,transfer),
    destinationReady:ready,
    returnable:transfer.state!=='returned'&&!destinationUsed(s,transfer)&&
      (transfer.state==='in-transit'||(destinationTurn===undefined||destinationTurn.actualStart===null)),
    faults:postHandoverFaults(s,transfer),
    impact:{
      sourceUnchanged:Boolean(sourceTurn)&&sourceTurn!.actualStart!==null,
      destinationStart:'trial' as const,
      deliveryBlockedByFault:transfer.state==='in-transit'&&Boolean(openFault(s,transfer.device)),
      returnBlockedAfterUse:destinationUsed(s,transfer),
      trialInvalidated:!trialIsCurrent(transfer,latest,find(s.stages,destination.stage,'舞台').id),
    },
  };
}

export function transferBoard(s:State,filter:{device?:string;id?:string;slot?:string} = {}) {
  const rows=(s.transfers??[]).filter(v=>
    (filter.device===undefined||v.device===filter.device)&&
    (filter.id===undefined||v.id===filter.id)&&
    (filter.slot===undefined||v.from===filter.slot||v.to===filter.slot)
  );
  return {count:rows.length,transfers:rows.map(v=>transferReport(s,v))};
}
