import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import {extname,join,normalize,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {WebSocketServer,WebSocket} from 'ws';
import {MAPS,atCell} from '../src/shared/maps.js';
import {WEAPONS,type Mode,type WeaponId,type RoomPlayer,type Snapshot,type ShotHit} from '../src/shared/types.js';
import {BLOOM,EQUIP_TIME,STEP,castPlayer,castWorld,eyeHeight,newMoveState,stepPlayer,weaponSpread,type HitZone,type MoveInput,type MoveState,type Vec3} from '../src/shared/physics.js';

type Input=MoveInput&{pitch:number};
type Command={seq:number;input:Input};
type Past={t:number;x:number;y:number;z:number;crouch:number};
type Player=RoomPlayer&{ws:Client;resumeToken:string;room:string;input:Input;move:MoveState;
 /** Commands waiting to be simulated, the last one simulated, and simulation time the player may still spend. */
 queue:Command[];ack:number;budget:number;predicted:boolean;starved:number;lastInput:number;
 nextFire:Partial<Record<WeaponId,number>>;equipAt:number;bloom:number;bloomAt:number;history:Past[];
 reloadAt:number;damageFrom:Map<string,number>;disconnectedAt:number;interacting:boolean};
type Room={code:string;host:string;mode:Mode;map:string;status:'lobby'|'match'|'post';settings:{duration:number;killsToWin:number;roundsToWin:number};players:Map<string,Player>;scores:{red:number;blue:number};timeLeft:number;killFeed:Snapshot['killFeed'];bomb:Snapshot['bomb'];round:Snapshot['round'];winner:string|null;roundEndAt:number;lastSnapshot:number};
type Client=WebSocket&{id?:string;alive?:boolean};
const PORT=Number(process.env.PORT||3000),BASE=resolve(fileURLToPath(new URL('.',import.meta.url)),'..'),PUBLIC=join(BASE,'dist','public');
/** Movement and combat run at 60 Hz; clients are told about it at 20 Hz. */
const TICK_MS=1000/60,SNAPSHOT_MS=50;
/** How far back a shot may be rewound to match what the shooter saw. */
const MAX_REWIND_MS=350,HISTORY_MS=600;
/** Simulation time a client may bank during a network stall. Caps speed at real time. */
const MAX_BUDGET=.3,MAX_QUEUE=24;
const LEG_DAMAGE=.8;
const round3=(n:number)=>Math.round(n*1000)/1000;
const rooms=new Map<string,Room>(),clients=new Map<string,Client>();const MAX_ROOMS=1000,MAX_PLAYERS=10,REJOIN_MS=25000;
const safe=(v:unknown,n=40)=>String(v??'').replace(/[<>\u0000-\u001f]/g,'').trim().slice(0,n);
const send=(ws:WebSocket,data:unknown)=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(data))};
const broadcast=(room:Room,data:unknown)=>{for(const p of room.players.values())if(p.connected)send(p.ws,data)};
const code=()=>{const chars='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let s='';for(let i=0;i<6;i++)s+=chars[Math.random()*chars.length|0];return s};
const mapOf=(r:Room)=>MAPS[r.map]||MAPS.industrial;
function publicPlayer(p:Player):RoomPlayer{return{id:p.id,name:p.name,team:p.team,host:p.host,connected:p.connected,kills:p.kills,deaths:p.deaths,assists:p.assists,score:p.score,health:Math.ceil(p.health),armor:Math.round(p.armor),alive:p.alive,respawnAt:p.respawnAt,position:{x:round3(p.position.x),y:round3(p.position.y),z:round3(p.position.z)},yaw:round3(p.yaw),pitch:round3(p.pitch),weapon:p.weapon,ammo:p.ammo,crouched:p.crouched,ads:p.ads,reloading:p.reloadAt>0,life:p.life}}
function snapshot(r:Room):Snapshot{return{type:'snapshot',t:Date.now(),players:[...r.players.values()].map(publicPlayer),mode:r.mode,map:r.map,status:r.status,timeLeft:round3(r.timeLeft),scores:r.scores,killsToWin:r.settings.killsToWin,killFeed:r.killFeed.slice(-5),bomb:r.bomb,round:r.round,host:r.host,settings:r.settings,winner:r.winner}}
/** Everyone gets the same world state; each player also gets their own exact movement state to reconcile against. */
function update(r:Room){const shared=JSON.stringify(snapshot(r)).slice(0,-1);for(const p of r.players.values())if(p.connected&&p.ws.readyState===WebSocket.OPEN)p.ws.send(`${shared},"self":${JSON.stringify({ack:p.ack,move:p.move})}}`)}
function notice(r:Room,text:string){broadcast(r,{type:'event',event:{kind:'notice',text}})}
function playerById(r:Room,id:string){return r.players.get(id)}
function randSpawn(r:Room,team:'red'|'blue',offset=0){const map=mapOf(r),base=map.spawns[team],dx=((offset%3)-1)*.12,dz=(Math.floor(offset/3)%3-1)*.12,p=atCell(map,base[0]+dx,base[1]+dz);return{x:p.x,z:p.z}}
const idleInput=(yaw:number):Input=>({forward:0,right:0,sprint:false,crouch:false,jump:false,ads:false,yaw,pitch:0});
function resetPlayer(r:Room,p:Player,index:number){const pos=randSpawn(r,p.team,index);p.move=newMoveState(pos.x,pos.z);p.position={x:pos.x,y:0,z:pos.z};p.health=100;p.armor=50;p.alive=true;p.respawnAt=0;p.yaw=p.team==='red'?Math.PI:0;p.pitch=0;p.input=idleInput(p.yaw);p.crouched=false;p.ads=false;p.life++;p.queue=[];p.budget=0;p.starved=0;p.history=[];p.nextFire={};p.equipAt=0;p.bloom=0;p.weapon='rifle';p.ammo=Object.fromEntries(Object.entries(WEAPONS).map(([id,w])=>[id,{mag:w.mag,reserve:w.reserve}])) as Player['ammo'];p.reloadAt=0;p.damageFrom.clear();p.interacting=false}
function createPlayer(id:string,ws:Client,r:Room,name:string):Player{const nRed=[...r.players.values()].filter(p=>p.team==='red').length,nBlue=[...r.players.values()].filter(p=>p.team==='blue').length;const team: 'red'|'blue'=r.mode==='ffa'?(r.players.size%2?'blue':'red'):nRed<=nBlue?'red':'blue';const spawn=randSpawn(r,team,nRed+nBlue);const p:Player={id,name,team,host:id===r.host,resumeToken:randomUUID(),connected:true,kills:0,deaths:0,assists:0,score:0,health:100,armor:50,alive:true,respawnAt:0,position:{x:spawn.x,y:0,z:spawn.z},yaw:0,pitch:0,weapon:'rifle',ammo:{} as Player['ammo'],crouched:false,ads:false,reloading:false,life:0,ws,room:r.code,input:idleInput(0),move:newMoveState(spawn.x,spawn.z),queue:[],ack:0,budget:0,predicted:false,starved:0,lastInput:0,nextFire:{},equipAt:0,bloom:0,bloomAt:0,history:[],reloadAt:0,damageFrom:new Map(),disconnectedAt:0,interacting:false};resetPlayer(r,p,r.players.size);return p}
function roomByClient(ws:Client){const id=ws.id;if(!id)return null;const p=clients.has(id)?[...rooms.values()].map(r=>r.players.get(id)).find(Boolean):null;if(!p||p.ws!==ws)return null;return{room:rooms.get(p.room)!,player:p}}
function simulate(r:Room,p:Player,input:Input){stepPlayer(mapOf(r),p.move,input);p.input=input;p.yaw=input.yaw;p.pitch=input.pitch;p.position.x=p.move.x;p.position.y=p.move.y;p.position.z=p.move.z;p.crouched=p.move.crouch>.5;p.ads=input.ads&&!p.reloadAt}
/** Runs queued commands for as long as the player has simulation time to spend. */
function runCommands(r:Room,p:Player){
 while(p.queue.length&&p.budget>=STEP){const c=p.queue.shift()!;p.budget-=STEP;p.ack=c.seq;p.starved=0;simulate(r,p,c.input)}
 // A client that falls far behind skips ahead instead of carrying the delay forever.
 while(p.queue.length>MAX_QUEUE)p.ack=p.queue.shift()!.seq;
}
function movePlayer(r:Room,p:Player,dt:number,now:number){
 p.budget=Math.min(MAX_BUDGET,p.budget+dt);
 if(p.predicted){runCommands(r,p);p.starved=p.queue.length?0:p.starved+dt;
  // Silent client: keep gravity and friction running so nobody hangs in mid-air.
  if(p.starved>.25)while(p.budget>=STEP){p.budget-=STEP;simulate(r,p,{...p.input,forward:0,right:0,sprint:false,jump:false})}
 }else{if(now-p.lastInput>1500)p.input={...p.input,forward:0,right:0,sprint:false,jump:false};while(p.budget>=STEP){p.budget-=STEP;simulate(r,p,p.input)}}
 p.history.push({t:now,x:p.position.x,y:p.position.y,z:p.position.z,crouch:p.move.crouch});while(p.history.length>2&&p.history[0].t<now-HISTORY_MS)p.history.shift();
}
/** Where a player was at server time `t`. */
function rewind(p:Player,t:number):Past{const h=p.history,last=h[h.length-1];if(!last||t>=last.t)return{t,...p.position,crouch:p.move.crouch};for(let i=h.length-2;i>=0;i--){const a=h[i],b=h[i+1];if(a.t<=t){const k=(t-a.t)/(b.t-a.t||1);
 // A jump this large is a respawn, not movement; do not smear across it.
 if(Math.hypot(a.x-b.x,a.z-b.z)>2)return b;return{t,x:a.x+(b.x-a.x)*k,y:a.y+(b.y-a.y)*k,z:a.z+(b.z-a.z)*k,crouch:a.crouch+(b.crouch-a.crouch)*k}}}return h[0]}
function gaussian(){return(Math.random()+Math.random()+Math.random()+Math.random()-2)*.5}
const ZONE_DAMAGE:Record<HitZone,number>={head:2.25,body:1,legs:LEG_DAMAGE};
function fire(r:Room,p:Player,m:any){
 const now=Date.now(),id=p.weapon;if(!p.alive||r.status!=='match'||p.reloadAt>now||m.weapon!==id)return;
 if(p.predicted&&Number.isFinite(m.life)&&m.life!==p.life)return;
 const w=WEAPONS[id],ammo=p.ammo[id],delay=w.delay*1000,ready=Math.max(p.equipAt,p.nextFire[id]||0);
 // Tolerate shots bunched up by the network, but charge the full delay so the average rate never exceeds the weapon's.
 if(now<ready-Math.min(50,delay*.5))return;
 if(ammo.mag<=0){send(p.ws,{type:'event',event:{kind:'empty'}});return}
 if(p.predicted)runCommands(r,p);
 if(Number.isFinite(m.yaw)&&Number.isFinite(m.pitch)){p.yaw=wrap(m.yaw);p.pitch=clamp(m.pitch,-1.45,1.45)}
 ammo.mag--;p.nextFire[id]=Math.max(now,ready)+delay;
 const b=BLOOM[id];p.bloom=Math.max(0,p.bloom-(now-p.bloomAt)/1000*b.decay);p.bloomAt=now;
 const spread=weaponSpread(id,p.move,p.ads,p.bloom);p.bloom=Math.min(b.max,p.bloom+b.add);
 const map=mapOf(r),o:Vec3={x:p.position.x,y:p.position.y+eyeHeight(p.move.crouch),z:p.position.z};
 const seenAt=Number.isFinite(m.t)?clamp(m.t,now-MAX_REWIND_MS,now):now;
 const targets=[...r.players.values()].filter(q=>q.alive&&q.id!==p.id&&(r.mode==='ffa'||q.team!==p.team)).map(q=>({q,at:seenAt<now?rewind(q,seenAt):{t:now,...q.position,crouch:q.move.crouch}}));
 const hits:ShotHit[]=[],damage=new Map<Player,{amount:number;head:boolean}>();
 for(let pellet=0;pellet<w.pellets;pellet++){
  const yaw=p.yaw+gaussian()*spread,pitch=p.pitch+gaussian()*spread*(w.pellets>1?1:.65),cp=Math.cos(pitch),d={x:Math.sin(yaw)*cp,y:Math.sin(pitch),z:-Math.cos(yaw)*cp};
  const wall=castWorld(map,o,d,w.range);let distance=wall.distance,victim:Player|null=null,zone:HitZone='body';
  for(const {q,at} of targets){const h=castPlayer(o,d,at,at.crouch);if(h.distance<distance){distance=h.distance;victim=q;zone=h.zone}}
  hits.push({p:[round3(o.x+d.x*distance),round3(o.y+d.y*distance),round3(o.z+d.z*distance)],n:victim?[-d.x,-d.y,-d.z].map(round3) as ShotHit['n']:[wall.nx,wall.ny,wall.nz],s:victim?'player':wall.surface});
  if(victim){const total=damage.get(victim)||{amount:0,head:false};total.amount+=w.damage*ZONE_DAMAGE[zone]*Math.max(.45,1-distance/w.range*.55);total.head||=zone==='head';damage.set(victim,total)}
 }
 const headshot=[...damage.values()].some(h=>h.head);
 broadcast(r,{type:'event',event:{kind:'shot',playerId:p.id,weapon:id,from:[round3(o.x),round3(o.y),round3(o.z)],to:hits[0].p,hits,hit:damage.size>0,headshot,at:now}});
 for(const [victim,{amount,head}] of damage){
  victim.damageFrom.set(p.id,now);const absorbed=Math.min(victim.armor,amount*.66);victim.armor-=absorbed;victim.health-=amount-absorbed;
  send(victim.ws,{type:'event',event:{kind:'hurt',amount:Math.round(amount),from:[round3(o.x),round3(o.y),round3(o.z)]}});
  if(victim.health<=0)eliminate(r,p,victim,id,head);
 }
}
const clamp=(v:number,a:number,b:number)=>Math.max(a,Math.min(b,v));
const wrap=(yaw:number)=>Math.atan2(Math.sin(yaw),Math.cos(yaw));
const finite=(v:unknown,fallback:number)=>Number.isFinite(Number(v))?Number(v):fallback;
/** Accepts either a batch of fixed-step commands from a predicting client, or a single held input. */
function receiveInput(p:Player,m:any){
 if(Array.isArray(m.cmds)){
  if(m.life!==p.life||!Number.isSafeInteger(m.seq))return;p.predicted=true;
  const cmds=m.cmds.slice(-60),first=m.seq-cmds.length+1;
  cmds.forEach((c:unknown,i:number)=>{const seq=first+i;if(!Array.isArray(c)||seq<=p.ack||seq<=(p.queue.at(-1)?.seq??-1))return;const bits=finite(c[2],0)|0;
   p.queue.push({seq,input:{forward:clamp(finite(c[0],0),-1,1),right:clamp(finite(c[1],0),-1,1),jump:!!(bits&1),crouch:!!(bits&2),sprint:!!(bits&4),ads:!!(bits&8),yaw:finite(c[3],p.yaw),pitch:clamp(finite(c[4],p.pitch),-1.45,1.45)}})});
  return;
 }
 p.lastInput=Date.now();p.input={forward:clamp(finite(m.forward,0),-1,1),right:clamp(finite(m.right,0),-1,1),sprint:!!m.sprint,crouch:!!m.crouch,jump:!!m.jump,ads:!!m.ads,yaw:wrap(finite(m.yaw,p.yaw)),pitch:clamp(finite(m.pitch,p.pitch),-1.45,1.45)};p.yaw=p.input.yaw;p.pitch=p.input.pitch;
}
function eliminate(r:Room,killer:Player,victim:Player,weapon:WeaponId,headshot:boolean){if(!victim.alive)return;victim.alive=false;victim.health=0;victim.deaths++;victim.respawnAt=Date.now()+(r.mode==='defusal'?999999:3000);killer.kills++;killer.score+=headshot?120:100;if(r.mode!=='ffa')r.scores[killer.team]++;for(const [id,when]of victim.damageFrom){if(id!==killer.id&&Date.now()-when<10000){const assist=r.players.get(id);if(assist){assist.assists++;assist.score+=40}}}r.killFeed.push({killer:killer.name,victim:victim.name,weapon:WEAPONS[weapon].name.split(' // ')[0],headshot,at:Date.now()});if(r.killFeed.length>8)r.killFeed.shift();broadcast(r,{type:'event',event:{kind:'kill',killerId:killer.id,victimId:victim.id,killer:killer.name,victim:victim.name,weapon:WEAPONS[weapon].name.split(' // ')[0],headshot,team:killer.team}});if(r.mode==='defusal'){const aliveRed=[...r.players.values()].some(p=>p.team==='red'&&p.alive),aliveBlue=[...r.players.values()].some(p=>p.team==='blue'&&p.alive);if(!aliveRed)endRound(r,'blue','All attackers eliminated');else if(!aliveBlue&&r.bomb.state!=='planted')endRound(r,'red','All defenders eliminated')}else if(r.mode==='tdm'&&r.scores[killer.team]>=r.settings.killsToWin)endMatch(r,killer.team==='red'?'RED TEAM':'BLUE TEAM');else if(r.mode==='ffa'&&killer.kills>=r.settings.killsToWin)endMatch(r,killer.name)}
function endRound(r:Room,winner:'red'|'blue',reason:string){if(r.round.phase!=='live')return;r.round.phase='ended';r.round[winner]++;r.roundEndAt=Date.now()+5000;notice(r,`${winner.toUpperCase()} WIN ROUND ${r.round.number} · ${reason}`);if(r.round[winner]>=r.settings.roundsToWin){endMatch(r,winner==='red'?'RED TEAM':'BLUE TEAM')}}
function beginRound(r:Room){r.round.number++;r.round.phase='live';r.round.timeLeft=100;r.roundEndAt=0;r.bomb={state:'carried',x:0,z:0,carrier:[...r.players.values()].find(p=>p.team==='red')?.id||null,seconds:40,progress:0};for(const [i,p]of [...r.players.values()].entries())resetPlayer(r,p,i);notice(r,`ROUND ${r.round.number} · BUY PHASE OVER`)}
function endMatch(r:Room,winner:string){if(r.status==='post')return;r.status='post';r.winner=winner;notice(r,`${winner} WIN THE MATCH`);update(r)}
function assignRoom(ws:Client,room:Room,name:string,existing?:Player){let p:Player;if(existing){p=existing;p.ws=ws;p.ack=0;p.queue=[];p.connected=true;p.disconnectedAt=0;p.name=name||p.name}else{const id=randomUUID();ws.id=id;p=createPlayer(id,ws,room,name);room.players.set(id,p);clients.set(id,ws);if(!room.host){room.host=p.id;p.host=true}}ws.id=p.id;p.ws=ws;clients.set(p.id,ws);send(ws,{type:'welcome',id:p.id,resumeToken:p.resumeToken,code:room.code,mode:room.mode,map:room.map,status:room.status});update(room);notice(room,`${p.name} joined the room`)}
function removePlayer(p:Player,immediate=false){const r=rooms.get(p.room);if(!r)return;if(!immediate){p.connected=false;p.disconnectedAt=Date.now();update(r);notice(r,`${p.name} disconnected · reconnect window 25s`);return}r.players.delete(p.id);clients.delete(p.id);if(r.host===p.id){const next=[...r.players.values()].find(q=>q.connected);if(next){r.host=next.id;next.host=true;notice(r,`${next.name} is now host`)}else rooms.delete(r.code)}if(!r.players.size)rooms.delete(r.code);else update(r)}
function handle(ws:Client,m:any){if(!m||typeof m!=='object'||Array.isArray(m))return;const t=typeof m.type==='string'?m.type:'';const connected=roomByClient(ws);
 if(t==='create'){if(ws.id){send(ws,{type:'error',message:'Already in a room.'});return}const name=safe(m.name,18);if(name.length<2){send(ws,{type:'error',message:'Name must be at least 2 characters.'});return}if(rooms.size>=MAX_ROOMS){send(ws,{type:'error',message:'Room service is full. Try again shortly.'});return}let c=code();while(rooms.has(c))c=code();const mode:Mode=['tdm','ffa','defusal'].includes(m.mode)?m.mode:'tdm',map=MAPS[m.map]?m.map:'industrial';const st=m.settings||{};const room:Room={code:c,host:'',mode,map,status:'lobby',settings:{duration:[180,300,360,600].includes(+st.duration)?+st.duration:360,killsToWin:[20,30,40].includes(+st.killsToWin)?+st.killsToWin:30,roundsToWin:[3,5,7].includes(+st.roundsToWin)?+st.roundsToWin:5},players:new Map(),scores:{red:0,blue:0},timeLeft:0,killFeed:[],bomb:{state:'carried',x:0,z:0,carrier:null,seconds:40,progress:0},round:{red:0,blue:0,number:0,phase:'buy',timeLeft:0},winner:null,roundEndAt:0,lastSnapshot:0};room.host='';rooms.set(c,room);assignRoom(ws,room,name);return}
 if(t==='join'){if(ws.id){send(ws,{type:'error',message:'Already in a room.'});return}const name=safe(m.name,18),c=safe(m.code,6).toUpperCase(),room=rooms.get(c);if(name.length<2){send(ws,{type:'error',message:'Name must be at least 2 characters.'});return}if(!room){send(ws,{type:'error',message:'Room code not found.'});return}if(room.status==='post'){send(ws,{type:'error',message:'That match has ended.'});return}const token=safe(m.resumeToken,80),prior=token?[...room.players.values()].find(p=>!p.connected&&p.resumeToken===token&&p.name.toLowerCase()===name.toLowerCase()&&Date.now()-p.disconnectedAt<REJOIN_MS):undefined;if(!prior&&[...room.players.values()].some(p=>p.connected&&p.name.toLowerCase()===name.toLowerCase())){send(ws,{type:'error',message:'That callsign is already in this room.'});return}if(!prior&&room.players.size>=MAX_PLAYERS){send(ws,{type:'error',message:'Room is full (10 operators).'});return}assignRoom(ws,room,name,prior);return}
 if(!connected){send(ws,{type:'error',message:'Join or create a room first.'});return}const {room:r,player:p}=connected;
 if(t==='leave'){removePlayer(p,true);ws.id=undefined;send(ws,{type:'left'});return}
 if(t==='configure'){if(p.id!==r.host||r.status!=='lobby')return;if(m.mode&&['tdm','ffa','defusal'].includes(m.mode))r.mode=m.mode;if(m.map&&MAPS[m.map])r.map=m.map;const st=r.settings;if([180,300,360,600].includes(+m.duration))st.duration=+m.duration;if([20,30,40].includes(+m.killsToWin))st.killsToWin=+m.killsToWin;if([3,5,7].includes(+m.roundsToWin))st.roundsToWin=+m.roundsToWin;update(r);return}
 if(t==='kick'){if(p.id!==r.host||r.status!=='lobby'||typeof m.playerId!=='string')return;const victim=r.players.get(m.playerId);if(victim&&victim.id!==p.id){send(victim.ws,{type:'kicked'});victim.ws.id=undefined;removePlayer(victim,true)}return}
 if(t==='start'){if(p.id!==r.host||r.status!=='lobby')return;if(r.players.size<2){send(ws,{type:'error',message:'Invite at least one friend before starting.'});return}r.status='match';r.winner=null;r.scores={red:0,blue:0};r.killFeed=[];r.timeLeft=r.settings.duration;r.round={red:0,blue:0,number:0,phase:'buy',timeLeft:100};for(const [i,q]of [...r.players.values()].entries()){q.kills=q.deaths=q.assists=q.score=0;resetPlayer(r,q,i)}if(r.mode==='defusal')beginRound(r);else notice(r,'MATCH LIVE · FIRST TO THE LIMIT');update(r);return}
 if(t==='returnLobby'){if(r.status!=='post')return;r.status='lobby';r.winner=null;r.scores={red:0,blue:0};for(const [i,q]of [...r.players.values()].entries())resetPlayer(r,q,i);update(r);return}
 if(t==='input'){if(p.connected&&r.status==='match'&&p.alive)receiveInput(p,m);return}
 if(t==='weapon'){if(typeof m.weapon==='string'&&Object.hasOwn(WEAPONS,m.weapon)&&p.alive&&m.weapon!==p.weapon){p.weapon=m.weapon as WeaponId;p.reloadAt=0;p.bloom=0;p.equipAt=Date.now()+EQUIP_TIME*1000}return}
 if(t==='reload'){if(!p.alive||r.status!=='match')return;const w=WEAPONS[p.weapon],a=p.ammo[p.weapon];if(!a||a.mag>=w.mag||a.reserve<=0||p.reloadAt>Date.now())return;p.reloadAt=Date.now()+w.reload*1000;broadcast(r,{type:'event',event:{kind:'reload',playerId:p.id,weapon:p.weapon}});return}
 if(t==='shoot'){fire(r,p,m);return}
 if(t==='ping'){send(ws,{type:'pong',c:m.c,t:Date.now()});return}
 if(t==='interact'){p.interacting=!!m.active;if(r.mode==='defusal'&&m.active&&r.bomb.state==='carried'&&p.team==='red'&&p.id===r.bomb.carrier){const map=mapOf(r),atSite=[map.sites.a,map.sites.b].some(([x,z])=>{const c=atCell(map,x,z);return Math.hypot(p.position.x-c.x,p.position.z-c.z)<2.3});if(atSite){r.bomb.state='planted';r.bomb.x=p.position.x;r.bomb.z=p.position.z;r.bomb.seconds=40;r.bomb.carrier=null;notice(r,'DEVICE PLANTED · 40 SECOND DETONATION');update(r)}}return}
}
function tick(now:number){const dt=Math.min(.1,(now-lastTick)/1000);lastTick=now;for(const r of rooms.values()){for(const p of [...r.players.values()]){if(!p.connected&&Date.now()-p.disconnectedAt>REJOIN_MS){removePlayer(p,true);continue}if(r.status==='match'&&p.connected){if(p.reloadAt&&Date.now()>=p.reloadAt){const w=WEAPONS[p.weapon],a=p.ammo[p.weapon],n=Math.min(w.mag-a.mag,a.reserve);a.mag+=n;a.reserve-=n;p.reloadAt=0}if(p.alive)movePlayer(r,p,dt,now);else if(r.mode!=='defusal'&&Date.now()>=p.respawnAt){resetPlayer(r,p,[...r.players.values()].indexOf(p));notice(r,`${p.name} respawned`)}}}
 if(r.status==='match'){if(r.mode==='defusal'){if(r.round.phase==='live'){r.round.timeLeft-=dt;if(r.bomb.state==='planted'){r.bomb.seconds-=dt;if(r.bomb.seconds<=0){r.bomb.state='exploded';endRound(r,'red','Device detonated')}else{const defuser=[...r.players.values()].find(p=>p.alive&&p.connected&&p.team==='blue'&&p.interacting&&Math.hypot(p.position.x-r.bomb.x,p.position.z-r.bomb.z)<2.8);if(defuser){r.bomb.progress+=dt;if(r.bomb.progress>=5){r.bomb.state='defused';endRound(r,'blue','Device defused')}}else r.bomb.progress=Math.max(0,r.bomb.progress-dt*.8)}}if(r.round.timeLeft<=0&&r.round.phase==='live'&&r.bomb.state!=='planted')endRound(r,'blue','Time expired')}else if(r.round.phase==='ended'&&r.roundEndAt&&Date.now()>=r.roundEndAt&&r.status==='match'){if(r.round.red>=r.settings.roundsToWin||r.round.blue>=r.settings.roundsToWin){endMatch(r,r.round.red===r.round.blue?'DRAW':r.round.red>r.round.blue?'RED TEAM':'BLUE TEAM')}else beginRound(r)}}else{r.timeLeft-=dt;if(r.timeLeft<=0){if(r.mode==='ffa'){const rank=[...r.players.values()].sort((a,b)=>b.kills-a.kills);endMatch(r,!rank.length||rank[0].kills===(rank[1]?.kills??-1)?'MATCH DRAW':rank[0].name)}else endMatch(r,r.scores.red===r.scores.blue?'MATCH DRAW':r.scores.red>r.scores.blue?'RED TEAM':'BLUE TEAM')}}}
 if(now-r.lastSnapshot>=SNAPSHOT_MS-TICK_MS/2){r.lastSnapshot=now;update(r)}}}
let lastTick=Date.now();setInterval(()=>tick(Date.now()),TICK_MS);
const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
const server=http.createServer(async(req,res)=>{const url=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`);if(url.pathname==='/health'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,rooms:rooms.size}));return}try{const requested=decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname);const file=resolve(PUBLIC,'.'+normalize(requested));if(!file.startsWith(PUBLIC)){res.writeHead(403);res.end('Forbidden');return}let s;try{s=await stat(file)}catch{}const target=s?.isFile()?file:join(PUBLIC,'index.html');const data=await readFile(target);res.writeHead(200,{'content-type':mime[extname(target)]||'application/octet-stream','cache-control':target.endsWith('.html')?'no-cache':'public, max-age=31536000, immutable'});res.end(data)}catch{res.writeHead(404);res.end('Not found')}});
const wss=new WebSocketServer({noServer:true,maxPayload:12_000});server.on('upgrade',(req,socket,head)=>{if(new URL(req.url||'/',`http://${req.headers.host}`).pathname!=='/ws'){socket.destroy();return}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req))});
wss.on('connection',(raw)=>{const ws=raw as Client;ws.alive=true;ws.on('pong',()=>{ws.alive=true});ws.on('message',(data)=>{if(Buffer.byteLength(data.toString())>12_000)return ws.close(1009,'Message too large');try{handle(ws,JSON.parse(data.toString()))}catch{send(ws,{type:'error',message:'Invalid game message.'})}});ws.on('close',()=>{const link=roomByClient(ws);if(link)removePlayer(link.player,false);if(ws.id&&clients.get(ws.id)===ws)clients.delete(ws.id)});ws.on('error',()=>{})});const heartbeat=setInterval(()=>{for(const ws of wss.clients as Set<Client>){if(ws.alive===false){ws.terminate();continue}ws.alive=false;ws.ping()}},12_000);wss.on('close',()=>clearInterval(heartbeat));
server.listen(PORT,'0.0.0.0',()=>console.log(`Last Light listening on ${PORT}; web + websocket ready`));
