import test from 'node:test';
import assert from 'node:assert/strict';
import {startServer,waitSnapshot} from './helpers.mjs';

test('team deathmatch assigns teams and starts the clock',async t=>{
 const [a,c]=await startServer(t);
 a.send({type:'create',name:'North',mode:'tdm',map:'industrial',settings:{duration:180,killsToWin:20,roundsToWin:3}});const tdmWelcome=await a.wait(m=>m.type==='welcome');c.send({type:'join',name:'South',code:tdmWelcome.code});await c.wait(m=>m.type==='welcome'&&m.code===tdmWelcome.code);await waitSnapshot(a,s=>s.players.length===2&&s.map==='industrial');a.send({type:'start'});const state=await waitSnapshot(a,s=>s.status==='match'&&s.mode==='tdm');assert.deepEqual(new Set(state.players.map(p=>p.team)),new Set(['red','blue']));assert.equal(state.timeLeft<=180&&state.timeLeft>170,true);
 // Leaving frees both players to open another room.
 a.send({type:'leave'});c.send({type:'leave'});await Promise.all([a.wait(m=>m.type==='left'),c.wait(m=>m.type==='left')]);
});
