import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {setTimeout as sleep} from 'node:timers/promises';
import {startServer,waitSnapshot} from './helpers.mjs';

const bundle=await build({stdin:{contents:"export * from './src/shared/physics';export * from './src/shared/maps'",resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',write:false});
const P=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const {MAPS,atCell,isSolid,stepPlayer,newMoveState,castWorld,castPlayer,worldOf,STEP,SPEED,PLAYER_RADIUS,COVER_HEIGHT}=P;
const idle={forward:0,right:0,sprint:false,crouch:false,jump:false,ads:false,yaw:0};
const run=(map,s,input,seconds,each)=>{for(let i=0;i<seconds/STEP;i++){stepPlayer(map,s,{...idle,...input});each?.(s)}return s};
const random=seed=>()=>(seed=(seed*1664525+1013904223)>>>0)/2**32;

test('both maps are rectangular, and both spawns and sites are open and connected',()=>{
 for(const map of Object.values(MAPS)){
  assert.deepEqual(new Set(map.rows.map(r=>r.length)),new Set([map.rows[0].length]),map.id);
  const start=map.spawns.red.map(Math.floor),seen=new Set([start.join()]),queue=[start];
  for(const [x,z] of queue)for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){const n=[x+dx,z+dz];if(map.rows[n[1]]?.[n[0]]==='.'&&!seen.has(n.join())){seen.add(n.join());queue.push(n)}}
  for(const [name,c] of [['blue spawn',map.spawns.blue],['site A',map.sites.a],['site B',map.sites.b]])assert.ok(seen.has(c.map(Math.floor).join()),`${map.id} ${name} reachable`);
 }
});

test('players never end up inside walls or crates, however they move',()=>{
 for(const map of Object.values(MAPS)){const rnd=random(7),p=atCell(map,...map.spawns.red),s=newMoveState(p.x,p.z);let input={...idle};
  for(let i=0;i<40000;i++){if(i%20===0)input={forward:rnd()*2-.6,right:rnd()*2-1,sprint:rnd()>.4,crouch:rnd()>.75,jump:rnd()>.6,ads:rnd()>.9,yaw:rnd()*6.3};
   stepPlayer(map,s,input);assert.ok(Number.isFinite(s.x+s.y+s.z));const r=PLAYER_RADIUS-.02;
   for(const [ox,oz] of [[r,0],[-r,0],[0,r],[0,-r]])assert.ok(!isSolid(map,s.x+ox,s.z+oz),`${map.id} inside wall at step ${i}`);
   if(s.y<COVER_HEIGHT-.05)for(const c of worldOf(map).crates)assert.ok(Math.abs(s.x-c.x)>P.COVER_HALF-.02||Math.abs(s.z-c.z)>P.COVER_HALF-.02,'inside crate');
   assert.ok(Math.hypot(s.vx,s.vz)<=SPEED.slide+.2&&s.y>=0&&s.y<4.6)}}
});

test('movement has momentum, sprint is faster than walk, and a slide is a short burst',()=>{
 const map=MAPS.oldtown,p=atCell(map,1.5,15.5),fresh=()=>newMoveState(p.x,p.z),east={yaw:Math.PI/2,forward:1};
 const first=fresh();stepPlayer(map,first,{...idle,...east});assert.ok(first.vx>0&&first.vx<SPEED.walk*.5,'accelerates instead of snapping');
 const walk=run(map,fresh(),east,.8),sprint=run(map,fresh(),{...east,sprint:true},.8);assert.ok(Math.abs(walk.vx-SPEED.walk)<.05&&Math.abs(sprint.vx-SPEED.sprint)<.05);
 const slide={...sprint};stepPlayer(map,slide,{...idle,...east,sprint:true,crouch:true});assert.ok(slide.vx>SPEED.sprint+1);run(map,slide,{...east,sprint:true,crouch:true},1.2);assert.ok(Math.abs(slide.vx-SPEED.crouch)<.1,'slide ends in a crouch');
 run(map,sprint,{},.5);assert.ok(Math.abs(sprint.vx)<.05,'friction stops the player');
});

test('a jump clears a crate only with a mantle, and its top can be stood on',()=>{
 const map=MAPS.oldtown,p=atCell(map,6.5,15.5),s=newMoveState(p.x,p.z);let peak=0;
 run(map,newMoveState(p.x,p.z),{jump:true},.6,q=>peak=Math.max(peak,q.y));assert.ok(peak>1&&peak<COVER_HEIGHT);
 let stood=false;run(map,s,{yaw:Math.PI/2,forward:1,jump:true},2,q=>{if(q.grounded&&Math.abs(q.y-COVER_HEIGHT)<.001)stood=true});assert.ok(stood);
});

test('rays stop at walls, crates, floor and roof, and hit zones line up with the body',()=>{
 const map=MAPS.industrial,p=atCell(map,1.5,1.5),o={x:p.x,y:1.6,z:p.z};
 const west=castWorld(map,o,{x:-1,y:0,z:0},50);assert.equal(west.surface,'wall');assert.ok(Math.abs(west.distance-2)<1e-6&&west.nx===1);
 assert.equal(castWorld(map,o,{x:0,y:-1,z:0},50).surface,'floor');assert.ok(Math.abs(castWorld(map,o,{x:0,y:1,z:0},50).distance-3)<1e-6);
 const low=castWorld(map,{...o,y:1},{x:0,y:0,z:1},50);assert.equal(low.surface,'crate');
 const at={x:0,y:0,z:-5},d={x:0,y:0,z:-1},zone=(y,c=0)=>castPlayer({x:0,y,z:0},d,at,c);
 assert.equal(zone(1.7).zone,'head');assert.equal(zone(1.2).zone,'body');assert.equal(zone(.4).zone,'legs');assert.equal(zone(1.95).distance,Infinity);assert.equal(zone(1.6,1).distance,Infinity,'crouching ducks the shot');
});

test('command stream: acknowledged, identical to local prediction, and no faster than real time',async t=>{
 const [a,b]=await startServer(t);
 a.send({type:'create',name:'North',mode:'tdm',map:'oldtown'});const {code,id}=await a.wait(m=>m.type==='welcome');b.send({type:'join',name:'South',code});await waitSnapshot(a,s=>s.players.length===2);a.send({type:'start'});
 const begin=await waitSnapshot(a,s=>s.status==='match'&&s.self),me=begin.players.find(p=>p.id===id),local={...begin.self.move};
 const cmd=[1,0,4,Math.PI,0];let seq=0;
 for(let i=0;i<20;i++){const cmds=[];for(let k=0;k<2;k++){seq++;cmds.push(cmd);stepPlayer(MAPS.oldtown,local,{...idle,forward:1,sprint:true,yaw:Math.PI})}a.send({type:'input',life:me.life,seq,cmds});await sleep(34)}
 const done=await waitSnapshot(a,s=>s.self?.ack===seq);
 // Idle steps only start 250 ms after the last command, so this is exactly the predicted state.
 assert.ok(Math.abs(done.self.move.z-local.z)<1e-9&&Math.abs(done.self.move.x-local.x)<1e-9,'server and client agree');
 // A cheater sending ten seconds of movement at once gains only real time plus the small stall allowance.
 const from=a.latest().self.move,t0=Date.now();for(let i=0;i<10;i++){const cmds=Array.from({length:60},()=>[1,0,4,Math.PI,0]);seq+=60;a.send({type:'input',life:me.life,seq,cmds})}await sleep(400);
 const to=a.latest().self.move,elapsed=(Date.now()-t0)/1000;assert.ok(Math.hypot(to.x-from.x,to.z-from.z)<=SPEED.sprint*(elapsed+.4));
});
