/** HDR render target, bloom, and the final grade (exposure, tone map, vignette, grain, damage tint). */
import * as THREE from 'three';

const VERT='varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}';
const LEVELS=5;
export class Post{
  readonly target:THREE.WebGLRenderTarget;private chain:THREE.WebGLRenderTarget[]=[];private scene=new THREE.Scene();private camera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);private quad:THREE.Mesh;
  private down:THREE.ShaderMaterial;private up:THREE.ShaderMaterial;private final:THREE.ShaderMaterial;
  constructor(private renderer:THREE.WebGLRenderer,samples:number,readonly bloom:boolean,exposure:number,grade:{lift:THREE.Color;gain:THREE.Color}){
    this.target=new THREE.WebGLRenderTarget(4,4,{type:THREE.HalfFloatType,samples});
    if(bloom)for(let i=0;i<LEVELS;i++)this.chain.push(new THREE.WebGLRenderTarget(4,4,{type:THREE.HalfFloatType,depthBuffer:false}));
    const mat=(uniforms:Record<string,THREE.IUniform>,fragmentShader:string,extra:THREE.ShaderMaterialParameters={})=>new THREE.ShaderMaterial({uniforms,vertexShader:VERT,fragmentShader,depthTest:false,depthWrite:false,...extra});
    // 13-tap downsample. The first pass also softly thresholds and weights by brightness to stop sparkles from flickering.
    this.down=mat({map:{value:null},texel:{value:new THREE.Vector2()},first:{value:0}},`varying vec2 vUv;uniform sampler2D map;uniform vec2 texel;uniform float first;
vec3 s(float x,float y){return min(texture2D(map,vUv+vec2(x,y)*texel).rgb,vec3(24.));}
vec3 w(vec3 c){return first>.5?c/(1.+max(c.r,max(c.g,c.b))*.35):c;}
void main(){vec3 a=s(-2.,2.),b=s(0.,2.),c=s(2.,2.),d=s(-2.,0.),e=s(0.,0.),f=s(2.,0.),g=s(-2.,-2.),h=s(0.,-2.),i=s(2.,-2.),j=s(-1.,1.),k=s(1.,1.),l=s(-1.,-1.),m=s(1.,-1.);
 vec3 o=w((j+k+l+m)*.25)*.5+w((a+b+d+e)*.25)*.125+w((b+c+e+f)*.25)*.125+w((d+e+g+h)*.25)*.125+w((e+f+h+i)*.25)*.125;
 if(first>.5){float l=max(o.r,max(o.g,o.b));o*=smoothstep(.75,2.2,l);}gl_FragColor=vec4(max(o,0.),1.);}`);
    this.up=mat({map:{value:null},texel:{value:new THREE.Vector2()},strength:{value:1}},`varying vec2 vUv;uniform sampler2D map;uniform vec2 texel;uniform float strength;void main(){vec3 o=vec3(0.);for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){float k=(x==0?2.:1.)*(y==0?2.:1.);o+=texture2D(map,vUv+vec2(x,y)*texel).rgb*k;}gl_FragColor=vec4(o/16.*strength,1.);}`,{blending:THREE.AdditiveBlending,transparent:true});
    this.final=mat({map:{value:this.target.texture},glow:{value:bloom?this.chain[0].texture:null},glowAmount:{value:bloom?.62:0},exposure:{value:exposure},time:{value:0},aspect:{value:1},damage:{value:0},low:{value:0},dead:{value:0},flash:{value:0},scope:{value:0},lift:{value:grade.lift},gain:{value:grade.gain}},`varying vec2 vUv;uniform sampler2D map,glow;uniform float glowAmount,exposure,time,aspect,damage,low,dead,flash,scope;uniform vec3 lift,gain;
vec3 fit(vec3 v){vec3 a=v*(v+.0245786)-.000090537,b=v*(.983729*v+.4329510)+.238081;return a/b;}
vec3 aces(vec3 c){c=mat3(.59719,.07600,.02840,.35458,.90834,.13383,.04823,.01566,.83777)*c;c=fit(c);return clamp(mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c,0.,1.);}
float rand(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){vec2 c=vUv-.5;float r2=dot(c*vec2(aspect,1.),c*vec2(aspect,1.))/(aspect*aspect*.25+.25);
 vec2 split=c*r2*(.0035+damage*.012);
 vec3 col=vec3(texture2D(map,vUv+split).r,texture2D(map,vUv).g,texture2D(map,vUv-split).b);
 if(glowAmount>0.)col+=texture2D(glow,vUv).rgb*glowAmount;
 col*=exposure*(1.+flash)*mix(1.,.5,smoothstep(.3,1.15,r2)*(.75+scope*.4));
 col=aces(col*1.5);
 col=col*gain+lift*(1.-col);float l=dot(col,vec3(.2126,.7152,.0722));col=mix(vec3(l),col,1.02-low*.45-dead*.75);
 float edge=smoothstep(.12,1.,r2);col=mix(col,vec3(.55,.02,.03)*(.35+l),clamp(edge*(damage*.95+low*(.38+.14*sin(time*5.))),0.,.85));col*=1.-dead*.25;
 col=mix(col*12.92,1.055*pow(max(col,vec3(.0031308)),vec3(1./2.4))-.055,step(.0031308,col));
 float n=rand(gl_FragCoord.xy+fract(time)*91.)-.5;col+=n*(.022*(1.-l)+.004);gl_FragColor=vec4(col,1.);}`);
    this.quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.final);this.quad.frustumCulled=false;this.scene.add(this.quad);
  }
  get uniforms(){return this.final.uniforms}
  /** Drawing-buffer size in physical pixels. */
  resize(w:number,h:number){this.target.setSize(w,h);this.final.uniforms.aspect.value=w/h;let x=w,y=h;for(const t of this.chain){x=Math.max(2,x>>1);y=Math.max(2,y>>1);t.setSize(x,y)}}
  private pass(material:THREE.ShaderMaterial,to:THREE.WebGLRenderTarget|null){this.quad.material=material;this.renderer.setRenderTarget(to);this.renderer.render(this.scene,this.camera)}
  /** Resolves `target` to the screen. */
  present(){
    const r=this.renderer,auto=r.autoClear;r.autoClear=false;
    if(this.bloom){let src=this.target;this.chain.forEach((t,i)=>{this.down.uniforms.map.value=src.texture;this.down.uniforms.texel.value.set(1/src.width,1/src.height);this.down.uniforms.first.value=i?0:1;this.pass(this.down,t);src=t});
      for(let i=LEVELS-1;i>0;i--){const t=this.chain[i];this.up.uniforms.map.value=t.texture;this.up.uniforms.texel.value.set(1/t.width,1/t.height);this.up.uniforms.strength.value=.72;this.pass(this.up,this.chain[i-1])}}
    this.pass(this.final,null);r.autoClear=auto;
  }
  dispose(){this.target.dispose();this.chain.forEach(t=>t.dispose());for(const m of [this.down,this.up,this.final])m.dispose();this.quad.geometry.dispose()}
}
