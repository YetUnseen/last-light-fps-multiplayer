import test from 'node:test';
import assert from 'node:assert/strict';
import {startServer,waitSnapshot,walkTo} from './helpers.mjs';

test('attackers plant and defenders defuse',async t=>{
 const [a,c]=await startServer(t);
 a.send({type:'create',name:'North',mode:'defusal',map:'oldtown'});const bombRoom=await a.wait(m=>m.type==='welcome');c.send({type:'join',name:'South',code:bombRoom.code});await c.wait(m=>m.type==='welcome'&&m.code===bombRoom.code);await waitSnapshot(a,s=>s.players.length===2&&s.map==='oldtown');a.send({type:'start'});let state=await waitSnapshot(a,s=>s.status==='match'&&s.mode==='defusal'&&s.round.number===1);assert.equal(state.bomb.state,'carried');
 const red=state.players.find(p=>p.team==='red'),blue=state.players.find(p=>p.team==='blue');await walkTo(a,red.id,state,[4,5]);a.send({type:'interact',active:true});state=await waitSnapshot(a,s=>s.bomb.state==='planted');assert.ok(state.bomb.seconds<=40&&state.bomb.seconds>38);await walkTo(c,blue.id,c.latest(),[4,5]);c.send({type:'interact',active:true});state=await waitSnapshot(a,s=>s.bomb.state==='defused'&&s.round.phase==='ended',7000);assert.equal(state.round.blue,1,'server resolves an active defuse');
});
