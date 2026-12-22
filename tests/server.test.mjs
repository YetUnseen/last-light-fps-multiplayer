import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {client,connect,startServer,waitSnapshot,walkTo} from './helpers.mjs';

test('authoritative rooms, movement, combat, reload, respawn and reconnect',async t=>{
 const [a,b]=await startServer(t);
 a.send({type:'create',name:'North',mode:'ffa',map:'oldtown',settings:{duration:180,killsToWin:20,roundsToWin:3}});const welcomeA=await a.wait(m=>m.type==='welcome');assert.match(welcomeA.code,/^[A-Z2-9]{6}$/);assert.ok(welcomeA.resumeToken);const code=welcomeA.code;
 b.send({type:'join',name:'South',code});const welcomeB=await b.wait(m=>m.type==='welcome');assert.notEqual(welcomeA.id,welcomeB.id);let state=await waitSnapshot(a,s=>s.players.length===2&&s.map==='oldtown');assert.equal(state.players.filter(p=>p.host).length,1);assert.equal(state.players.find(p=>p.id===welcomeA.id).host,true);
 a.send({type:'start'});state=await waitSnapshot(a,s=>s.status==='match');assert.equal(state.mode,'ffa');assert.equal(state.players.length,2);assert.equal(state.players.every(p=>p.health===100),true);
 const initial=state.players.find(p=>p.id===welcomeA.id);a.send({type:'damage',target:welcomeB.id,amount:999999});a.send({type:'input',forward:400,right:0,sprint:true,crouch:false,jump:false,yaw:999999,pitch:0});await sleep(250);state=a.latest();const moved=state.players.find(p=>p.id===welcomeA.id);assert.ok(Math.hypot(moved.position.x-initial.position.x,moved.position.z-initial.position.z)<2,'server clamps movement speed');assert.equal(state.players.find(p=>p.id===welcomeB.id).health,100,'clients cannot submit damage or health changes');
 a.send({type:'shoot',weapon:'rifle'});a.send({type:'shoot',weapon:'rifle'});state=await waitSnapshot(a,s=>s.players.find(p=>p.id===welcomeA.id)?.ammo.rifle.mag===29);await sleep(160);a.send({type:'shoot',weapon:'rifle'});state=await waitSnapshot(a,s=>s.players.find(p=>p.id===welcomeA.id)?.ammo.rifle.mag===28);a.send({type:'reload'});state=await waitSnapshot(a,s=>s.players.find(p=>p.id===welcomeA.id)?.ammo.rifle.mag===30,4000);assert.equal(state.players.find(p=>p.id===welcomeA.id).ammo.rifle.reserve,88);
 // Move the second operator down a clear server-defined route and verify an actual hit/kill.
 let bState=b.latest();bState=await walkTo(b,welcomeB.id,bState,[2,1]);
 // Players have momentum: come to a stop before taking aim.
 b.send({type:'input',forward:0,right:0,sprint:false,crouch:false,jump:false,yaw:0,pitch:0});await sleep(400);
 const apos=a.latest().players.find(p=>p.id===welcomeA.id),bpos=b.latest().players.find(p=>p.id===welcomeB.id);const aim=Math.atan2(apos.position.x-bpos.position.x,-(apos.position.z-bpos.position.z));b.send({type:'input',forward:0,right:0,sprint:false,crouch:false,jump:false,yaw:aim,pitch:.035});await sleep(120);for(let i=0;i<4;i++){b.send({type:'shoot',weapon:'rifle'});await sleep(145)}state=await waitSnapshot(a,s=>s.players.find(p=>p.id===welcomeA.id)?.deaths===1,2500);assert.equal(state.players.find(p=>p.id===welcomeB.id).kills,1);assert.equal(state.killFeed.at(-1).victim,'North');
 state=await waitSnapshot(a,s=>s.players.find(p=>p.id===welcomeA.id)?.alive===true,5000);assert.equal(state.players.find(p=>p.id===welcomeA.id).health,100,'FFA players respawn with server-owned health');
 const token=welcomeB.resumeToken;b.ws.close();await waitSnapshot(a,s=>s.players.find(p=>p.id===welcomeB.id)?.connected===false);const c=client();t.after(()=>c.ws.close());await connect(c);c.send({type:'join',name:'South',code,resumeToken:token});const resumed=await c.wait(m=>m.type==='welcome');assert.equal(resumed.id,welcomeB.id,'resume token restores the same player identity');state=await waitSnapshot(a,s=>s.players.find(p=>p.id===welcomeB.id)?.connected===true);assert.equal(state.players.length,2);
});
