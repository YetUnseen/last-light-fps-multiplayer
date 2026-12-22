/** Synthesised sound. Everything is generated at start-up, positioned in 3D and sent through a small room reverb. */
import type {WeaponId} from '../../shared/types';

type P={x:number;y:number;z:number};
type Play={gain?:number;rate?:number;at?:P|null;wet?:number;delay?:number;filter?:number};

export class GameAudio{
  private ac:AudioContext|null=null;private master!:GainNode;private wet!:GainNode;private buffers=new Map<string,AudioBuffer>();private volume=.8;private ambience:AudioScheduledSourceNode[]=[];
  constructor(private industrial:boolean){}
  /** Browsers only allow sound after a click or key press; safe to call repeatedly. */
  wake(){
    if(this.ac){if(this.ac.state==='suspended')void this.ac.resume();return}
    const ac=this.ac=new AudioContext();this.master=ac.createGain();this.master.gain.value=this.volume;const limiter=ac.createDynamicsCompressor();limiter.threshold.value=-14;limiter.ratio.value=6;limiter.attack.value=.002;limiter.release.value=.16;this.master.connect(limiter);limiter.connect(ac.destination);
    const seconds=this.industrial?1.5:.8,ir=ac.createBuffer(2,ac.sampleRate*seconds,ac.sampleRate);for(let c=0;c<2;c++){const d=ir.getChannelData(c);let low=0;for(let i=0;i<d.length;i++){const t=i/d.length;low+=((Math.random()*2-1)-low)*(.55-.4*t);d[i]=low*Math.pow(1-t,this.industrial?2.6:4)*(i<ac.sampleRate*.008?0:1)}}
    const verb=ac.createConvolver();verb.buffer=ir;this.wet=ac.createGain();this.wet.gain.value=this.industrial?.85:.5;this.wet.connect(verb);verb.connect(this.master);
    this.synth();this.startAmbience();
  }
  setVolume(v:number){this.volume=v;if(this.ac)this.master.gain.setTargetAtTime(v,this.ac.currentTime,.05)}
  private make(name:string,seconds:number,fn:(t:number,i:number)=>number,drive=1){const ac=this.ac!,b=ac.createBuffer(1,Math.ceil(ac.sampleRate*seconds),ac.sampleRate),d=b.getChannelData(0);for(let i=0;i<d.length;i++)d[i]=Math.tanh(fn(i/ac.sampleRate,i)*drive);const fade=Math.min(400,d.length);for(let i=0;i<fade;i++)d[d.length-1-i]*=i/fade;this.buffers.set(name,b)}
  private synth(){
    const noise=()=>Math.random()*2-1,lp=(k:number)=>{let v=0;return(x:number,f=k)=>v+=(x-v)*f},exp=(t:number,k:number)=>Math.exp(-t*k);
    // Gunshot: supersonic crack, body, chest thump with falling pitch, then a filtered tail.
    const gun=(name:WeaponId,len:number,body:number,thump:number,f0:number,bright:number,tail:number)=>{const a=lp(bright),b=lp(.06),c=lp(.18);let ph=0;this.make('shot-'+name,len,t=>{ph+=(f0*exp(t,16)+34)*2*Math.PI/this.ac!.sampleRate;const n=noise();return n*exp(t,420)*1.1+a(n)*exp(t,body)*1.5+Math.sin(ph)*exp(t,thump)*1.25+b(n)*exp(t,tail)*1.7+c(n)*exp(t,tail*2)*.5},1.7)};
    gun('rifle',.5,34,19,165,.5,9);gun('smg',.34,52,30,210,.6,14);gun('pistol',.4,42,25,230,.55,12);gun('shotgun',.8,17,11,125,.32,6);gun('sniper',1.2,14,8,115,.42,3.6);
    const click=(name:string,f:number,len=.05,k=90)=>this.make(name,len,t=>(noise()*exp(t,300)*.8+Math.sin(t*f*6.283)*exp(t,k)*.6+Math.sin(t*f*2.76*6.283)*exp(t,k*1.4)*.3));
    click('mag-out',420,.09,55);click('mag-in',260,.11,45);click('bolt',900,.07,70);click('empty',1500,.04,130);click('swap',340,.06,60);click('shell-in',620,.06,70);
    this.make('casing',.22,t=>(Math.sin(t*4300*6.283)*exp(t,28)+Math.sin(t*6170*6.283)*exp(t,36)*.7+Math.sin(t*8900*6.283)*exp(t,50)*.4)*.4);
    for(let k=0;k<3;k++){const a=lp(.16+k*.03),b=lp(.5);this.make('step-stone'+k,.13,t=>a(noise())*exp(t,38)*2.2+b(noise())*exp(Math.abs(t-.035),120)*.28+Math.sin(t*(78+k*9)*6.283)*exp(t,42)*.5);const c=lp(.25);this.make('step-metal'+k,.2,t=>c(noise())*exp(t,45)*1.3+(Math.sin(t*(210+k*31)*6.283)+Math.sin(t*(487+k*40)*6.283)*.5)*exp(t,30)*.14+Math.sin(t*70*6.283)*exp(t,38)*.55)}
    {const a=lp(.2);this.make('land',.28,t=>a(noise())*exp(t,20)*1.6+Math.sin(t*58*6.283)*exp(t,16)*1.1)}
    {const a=lp(.3);this.make('slide',.6,t=>a(noise())*Math.sin(Math.min(1,t/.6)*Math.PI)*.8)}
    {const a=lp(.4);this.make('ric-metal',.35,t=>noise()*exp(t,190)+(Math.sin(t*(2900-t*2400)*6.283)*.35+Math.sin(t*1730*6.283)*.25)*exp(t,15)+a(noise())*exp(t,50)*.6)}
    {const a=lp(.22);this.make('ric-stone',.2,t=>noise()*exp(t,170)*.8+a(noise())*exp(t,34)*1.7)}
    {const a=lp(.12);this.make('flesh',.16,t=>a(noise())*exp(t,34)*2.6+Math.sin(t*120*6.283)*exp(t,40)*.6)}
    this.make('hit',.07,t=>(Math.sin(t*1900*6.283)+Math.sin(t*2850*6.283)*.5)*exp(t,75)*.6);this.make('hit-head',.16,t=>(Math.sin(t*2500*6.283)+Math.sin(t*3750*6.283)*.6)*exp(t,30)*.55);
    this.make('kill',.42,t=>Math.sin(t*(t<.075?660:990)*6.283)*exp(t<.075?t:t-.075,t<.075?20:9)*.45);
    {const a=lp(.1);this.make('hurt',.25,t=>a(noise())*exp(t,16)*2+Math.sin(t*(95-t*120)*6.283)*exp(t,14)*.8)}
    {const a=lp(.05),b=lp(.4);let ph=0;this.make('boom',2.6,t=>{ph+=(95*exp(t,5)+24)*6.283/this.ac!.sampleRate;const n=noise();return a(n)*exp(t,1.7)*4.5+b(n)*exp(t,9)*1.6+Math.sin(ph)*exp(t,2.2)*1.4},1.8)}
    this.make('beep',.09,t=>Math.sin(t*1480*6.283)*Math.min(1,t*300)*exp(t,22)*.5);
    this.make('whizz',.16,t=>{const k=Math.sin(Math.min(1,t/.16)*Math.PI);return noise()*k*k*.45});
  }
  private startAmbience(){
    const ac=this.ac!,b=ac.createBuffer(1,ac.sampleRate*6,ac.sampleRate),d=b.getChannelData(0);let v=0;for(let i=0;i<d.length;i++){v+=((Math.random()*2-1)-v)*.02;d[i]=v*3}for(let i=0;i<ac.sampleRate;i++){const k=i/ac.sampleRate;d[i]=d[i]*k+d[d.length-ac.sampleRate+i]*(1-k)}
    const src=ac.createBufferSource();src.buffer=b;src.loop=true;src.loopEnd=5;const f=ac.createBiquadFilter();f.type='bandpass';f.frequency.value=this.industrial?160:420;f.Q.value=.5;const g=ac.createGain();g.gain.value=this.industrial?.16:.11;src.connect(f);f.connect(g);g.connect(this.master);src.start();this.ambience.push(src);
    const lfo=ac.createOscillator(),lg=ac.createGain();lfo.frequency.value=.07;lg.gain.value=this.industrial?.04:.06;lfo.connect(lg);lg.connect(g.gain);lfo.start();this.ambience.push(lfo);
    if(this.industrial)for(const [hz,k] of [[50,.02],[100.4,.011],[151,.005]]){const o=ac.createOscillator(),og=ac.createGain();o.frequency.value=hz;og.gain.value=k;o.connect(og);og.connect(this.master);o.start();this.ambience.push(o)}
  }
  listener(p:P,yaw:number){if(!this.ac)return;const l=this.ac.listener,fx=Math.sin(yaw),fz=-Math.cos(yaw);if(l.positionX){l.positionX.value=p.x;l.positionY.value=p.y;l.positionZ.value=p.z;l.forwardX.value=fx;l.forwardY.value=0;l.forwardZ.value=fz;l.upY.value=1}else{l.setPosition(p.x,p.y,p.z);l.setOrientation(fx,0,fz,0,1,0)}}
  play(name:string,o:Play={}){
    const ac=this.ac,buffer=this.buffers.get(name);if(!ac||!buffer||ac.state!=='running')return;
    const src=ac.createBufferSource();src.buffer=buffer;src.playbackRate.value=(o.rate??1)*(1+(Math.random()-.5)*.06);const g=ac.createGain();g.gain.value=o.gain??1;let tail:AudioNode=src;
    if(o.filter){const f=ac.createBiquadFilter();f.type='lowpass';f.frequency.value=o.filter;tail.connect(f);tail=f}tail.connect(g);
    let out:AudioNode=g;if(o.at){const p=ac.createPanner();p.panningModel='HRTF';p.distanceModel='inverse';p.refDistance=3;p.rolloffFactor=1.15;p.positionX.value=o.at.x;p.positionY.value=o.at.y;p.positionZ.value=o.at.z;g.connect(p);out=p}
    out.connect(this.master);if(o.wet){const w=ac.createGain();w.gain.value=o.wet;out.connect(w);w.connect(this.wet)}
    src.start(ac.currentTime+(o.delay??0));
  }
  shot(id:WeaponId,at:P|null,muffled=false){const loud={rifle:.6,smg:.5,pistol:.55,shotgun:.8,sniper:.9}[id];this.play('shot-'+id,{gain:at?loud*1.5:loud*.72,at,wet:at?.5:.3,filter:muffled?1400:undefined})}
  step(at:P|null,loud:number){this.play((this.industrial?'step-metal':'step-stone')+Math.floor(Math.random()*3),{gain:(at?1.1:.24)*loud,at,wet:.16})}
  reload(id:WeaponId,seconds:number,at:P|null){const g=at?.5:.34,say=(n:string,t:number)=>this.play(n,{gain:g,at,delay:seconds*t,wet:.1});if(id==='shotgun'){for(let i=0;i<4;i++)say('shell-in',.2+i*.17);say('bolt',.88);say('mag-in',.93)}else{say('mag-out',.2);say('mag-in',.61);say('bolt',.79);say('bolt',.88)}}
  dispose(){this.ambience.forEach(a=>a.stop());void this.ac?.close();this.ac=null}
}
