/**
 * Material patches that connect standard PBR materials to the baked lighting.
 * - `lit`: static level surfaces, using their own light map.
 * - `probed`: everything else, reading ambient light from the probe texture at its world position.
 */
import * as THREE from 'three';

export type Shared={
  probe:{value:THREE.Texture|null};probeScale:{value:THREE.Vector2};time:{value:number};
  reflection:{value:THREE.Texture|null};reflectionMatrix:{value:THREE.Matrix4};reflectionStrength:{value:number};
  /** Projection used for the first-person weapon, so changing FOV never distorts it. */
  viewProjection:{value:THREE.Matrix4};
};
export const newShared=():Shared=>({probe:{value:null},probeScale:{value:new THREE.Vector2(1,1)},time:{value:0},reflection:{value:null},reflectionMatrix:{value:new THREE.Matrix4()},reflectionStrength:{value:0},viewProjection:{value:new THREE.Matrix4()}});

const WORLD_VERTEX=`#include <worldpos_vertex>
 vec4 llWorld=vec4(transformed,1.0);
 #ifdef USE_INSTANCING
  llWorld=instanceMatrix*llWorld;
 #endif
 vLLWorld=(modelMatrix*llWorld).xyz;`;
const insert=(source:string,find:string,replace:string)=>{if(!source.includes(find))throw new Error('Shader chunk missing: '+find);return source.replace(find,replace)};

/** Level surface with a light map. `reflective` adds the planar floor reflection. */
export function lit(material:THREE.MeshStandardMaterial,shared:Shared,reflective=false){
  material.lightMapIntensity=Math.PI;
  material.onBeforeCompile=s=>{
    Object.assign(s.uniforms,{llReflection:shared.reflection,llReflectionMatrix:shared.reflectionMatrix,llReflectionStrength:shared.reflectionStrength});
    s.vertexShader='varying vec3 vLLWorld;varying vec4 vLLReflect;uniform mat4 llReflectionMatrix;\n'+insert(s.vertexShader,'#include <worldpos_vertex>',WORLD_VERTEX+'\n vLLReflect=llReflectionMatrix*vec4(vLLWorld,1.0);');
    let f='varying vec3 vLLWorld;varying vec4 vLLReflect;uniform sampler2D llReflection;uniform float llReflectionStrength;\n'+s.fragmentShader;
    // Baked light replaces the environment's diffuse part, tilts slightly with surface relief, and dims reflections in the dark.
    f=insert(f,'#include <lights_fragment_maps>',`#include <lights_fragment_maps>
 iblIrradiance=vec3(0.0);
 #ifdef USE_LIGHTMAP
  float llRelief=dot(geometryNormal,normalize(vNormal));
  irradiance*=mix(.55,1.0,smoothstep(.45,1.0,llRelief));
  float llLevel=dot(lightMapIrradiance,vec3(.3,.5,.2))*RECIPROCAL_PI;
  radiance*=clamp(llLevel*1.6,.03,1.3)${reflective?'*mix(1.0,.35,llReflectionStrength)':''};
 #endif`);
    if(reflective)f=insert(f,'#include <opaque_fragment>',`
 if(llReflectionStrength>0.0){
  vec3 llN=inverseTransformDirection(normal,viewMatrix);
  vec2 llUv=vLLReflect.xy/vLLReflect.w+llN.xz*.06;
  float llGloss=1.0-smoothstep(.05,.62,roughnessFactor);
  vec3 llMirror=textureLod(llReflection,llUv,roughnessFactor*7.0).rgb;
  float llF=.045+.955*pow(1.0-saturate(dot(normalize(vViewPosition),normal)),5.0);
  outgoingLight+=min(llMirror,vec3(6.0))*llF*llGloss*llReflectionStrength;
 }
 #include <opaque_fragment>`);
    s.fragmentShader=f;
  };
  material.customProgramCacheKey=()=>reflective?'ll-lit-reflect':'ll-lit';
  return material;
}

/** Prop, player or weapon lit by the probe texture. `view` renders it as the first-person weapon. */
export function probed<T extends THREE.MeshStandardMaterial>(material:T,shared:Shared,view=false):T{
  material.onBeforeCompile=s=>{
    Object.assign(s.uniforms,{llProbe:shared.probe,llProbeScale:shared.probeScale,llViewProjection:shared.viewProjection});
    s.vertexShader='varying vec3 vLLWorld;uniform mat4 llViewProjection;\n'+insert(s.vertexShader,'#include <worldpos_vertex>',WORLD_VERTEX);
    // The weapon keeps its own field of view and a sliver of the depth range, so it never clips into walls.
    if(view)s.vertexShader=insert(s.vertexShader,'#include <project_vertex>','#include <project_vertex>\n gl_Position=llViewProjection*mvPosition;gl_Position.z=gl_Position.z*.03-gl_Position.w*.97;');
    s.fragmentShader='varying vec3 vLLWorld;uniform sampler2D llProbe;uniform vec2 llProbeScale;\n'+insert(s.fragmentShader,'#include <lights_fragment_maps>',`#include <lights_fragment_maps>
 vec3 llN=inverseTransformDirection(geometryNormal,viewMatrix);
 vec3 llAmbient=texture2D(llProbe,vLLWorld.xz*llProbeScale+.5).rgb;
 // A fake key from the upper left gives form to shapes in purely ambient light.
 float llShape=${view?'1.05+.75*llN.y+.35*dot(geometryNormal,normalize(vec3(-.8,.3,.4)))':'.86+.42*llN.y+.22*dot(llN,normalize(vec3(.6,.1,-.5)))'};
 irradiance+=llAmbient*llShape*PI;
 iblIrradiance=vec3(0.0);
 radiance*=clamp(dot(llAmbient,vec3(.3,.5,.2))*1.5,.04,1.4);`);
  };
  material.customProgramCacheKey=()=>view?'ll-view':'ll-probed';
  return material;
}
/** Soldiers: probed light plus a thin rim in the team's colour, so an outline still reads against a dark wall. */
export function soldierSurface(color:number,shared:Shared){
  const material=probed(new THREE.MeshStandardMaterial({vertexColors:true,roughness:.74,metalness:.08}),shared),base=material.onBeforeCompile,rim={value:new THREE.Color(color)};
  material.onBeforeCompile=(s,renderer)=>{
    base.call(material,s,renderer);s.uniforms.llRim=rim;
    s.fragmentShader='uniform vec3 llRim;\n'+insert(s.fragmentShader,'#include <lights_fragment_end>',`#include <lights_fragment_end>
 float llEdge=1.0-saturate(dot(geometryNormal,geometryViewDir));
 totalEmissiveRadiance+=llRim*(.05+.6*llEdge*llEdge*llEdge);`);
  };
  material.customProgramCacheKey=()=>'ll-soldier';
  return material;
}
