import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PLANES, rotation4, rotatedW, HALF_WIDTH, LIMIT } from './lattice.mjs';

const $=id=>document.getElementById(id), field=$('field');
function fail(msg) {
  $('count').textContent='表示できません';
  const notice=document.createElement('div'); notice.setAttribute('role','alert');
  notice.textContent=msg; field.replaceChildren(notice);
}
try { start(); } catch(err) {
  console.error(err); fail('3D描画を開始できません。WebGL 2対応ブラウザと端末の描画設定を確認してください。');
}

function start() {
  const canvas=document.createElement('canvas');
  canvas.setAttribute('aria-label','4次元素数の星図。下の観測パネルでも断面と角度を変更できます。');
  const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true});
  renderer.setPixelRatio(Math.min(2,devicePixelRatio));
  field.append(canvas);
  const scene=new THREE.Scene(), camera=new THREE.PerspectiveCamera(48,1,.1,400);
  camera.position.set(20,14,38); camera.lookAt(0,0,0);
  const orbit=new OrbitControls(camera,canvas);
  orbit.enablePan=false; orbit.minDistance=8; orbit.maxDistance=115; orbit.saveState();
  let dirty=true, chartDirty=true, ready=false, stars, sites, isPrime, pick=2;
  const angles=new Array(6).fill(0);
  orbit.addEventListener('change',()=>{dirty=true;});
  new ResizeObserver(()=>{
    const {width,height}=field.getBoundingClientRect();
    camera.aspect=width/Math.max(1,height); camera.updateProjectionMatrix();
    renderer.setSize(width,height,false); dirty=true;
  }).observe(field);
  const uniforms={rotation:{value:new THREE.Matrix4()},slab:{value:1},sliceW:{value:0},
    pixelRatio:{value:renderer.getPixelRatio()}};
  const material=new THREE.ShaderMaterial({
    uniforms,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,
    vertexShader:`
      attribute float coordW;
      uniform mat4 rotation;
      uniform float slab,sliceW,pixelRatio;
      varying float hue;
      void main(){
        vec4 p=rotation*vec4(position,coordW);
        if(slab>0.5 && abs(p.w-sliceW)>${HALF_WIDTH}){
          gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=1.; return;
        }
        vec3 xyz=p.xyz*(slab>0.5?1.:40./(40.-p.w));
        vec4 eye=modelViewMatrix*vec4(xyz,1.);
        gl_Position=projectionMatrix*eye;
        gl_PointSize=clamp(110./max(1.,-eye.z),1.2,5.)*pixelRatio;
        hue=clamp(.5+p.w/32.,0.,1.);
      }`,
    fragmentShader:`
      varying float hue; uniform float slab;
      void main(){vec2 v=2.*gl_PointCoord-1.;float r=dot(v,v);
        if(r>1.)discard;
        vec3 col=mix(vec3(.15,.55,1.),vec3(1.,.76,.24),hue);
        gl_FragColor=vec4(col,(1.-.65*r)*(slab>.5?.88:.26));
      }`
  });
  const worker=new Worker(new URL('./field-worker.js',import.meta.url),{type:'module'});
  worker.onerror=()=>{fail('点の計算に失敗しました。ページを再読み込みしてください。');renderer.setAnimationLoop(null);worker.terminate();};
  worker.onmessage=({data})=>{
    ({stars,sites,isPrime}=data);
    const buf=new THREE.InterleavedBuffer(stars,4), geom=new THREE.BufferGeometry();
    geom.setAttribute('position',new THREE.InterleavedBufferAttribute(buf,3,0));
    geom.setAttribute('coordW',new THREE.InterleavedBufferAttribute(buf,1,3));
    const points=new THREE.Points(geom,material); points.frustumCulled=false;
    scene.add(points); ready=true; chartDirty=true;
  }; worker.postMessage(null);
  function updateChart(){
    const m=rotation4(angles), slab=document.querySelector('[name=view]:checked').value==='slice';
    const w=Number($('w').value);
    uniforms.rotation.value.fromArray(m); uniforms.slab.value=Number(slab); uniforms.sliceW.value=w;
    $('w').disabled=!slab; $('wv').textContent=slab?String(w):'—';
    $('hint').textContent=slab?'回転後の W が指定値の ±0.5 以内にある素数だけを表示。':'すべての素数を投影。W が大きいほど手前にあるものとして拡大します。';
    const selected=angles[PLANES.indexOf($('plane').value)];
    $('angle').value=selected; $('av').textContent=selected+'°';
    if(ready){
      let n=stars.length/4;
      if(slab){
        n=0;
        for(let i=0;i<stars.length;i+=4) if(Math.abs(rotatedW(stars,i,m)-w)<=HALF_WIDTH) n++;
      }
      $('count').textContent=n.toLocaleString('ja-JP')+' / '+(stars.length/4).toLocaleString('ja-JP')+' 点';
      const idx=4*(pick-1), p=sites.subarray(idx,idx+4), pw=rotatedW(p,0,m);
      const kind=isPrime[pick]?'素数':pick===1?'素数でも合成数でもない':'合成数';
      const shown=!isPrime[pick]?'描画対象外':slab&&Math.abs(pw-w)>HALF_WIDTH?'断面の外':'表示範囲内';
      $('reading').textContent=pick+'：'+kind+'　('+[...p].join(', ')+')　回転後 W='+pw.toFixed(2)+'／'+shown;
    }
    chartDirty=false; dirty=true;
  }
  const mark=()=>{chartDirty=true;};
  document.querySelectorAll('[name=view]').forEach(el=>el.addEventListener('change',mark));
  $('w').addEventListener('input',mark); $('plane').addEventListener('change',mark);
  $('angle').addEventListener('input',()=>{angles[PLANES.indexOf($('plane').value)]=Number($('angle').value);mark();});
  $('lookup').addEventListener('submit',e=>{e.preventDefault(); const n=$('number').valueAsNumber;
    if(Number.isInteger(n)&&n>=1&&n<=LIMIT){pick=n;mark();}
  });
  $('reset').addEventListener('click',()=>{angles.fill(0);$('w').value=0;$('plane').value='XW';
    document.querySelector('[value=slice]').checked=true;orbit.reset();mark();});
  renderer.setAnimationLoop(()=>{
    if(chartDirty) updateChart();
    if(dirty){renderer.render(scene,camera);dirty=false;}
  });
}
