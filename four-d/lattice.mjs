// Integer sites in Z^4, ranked by squared Euclidean radius, then (x,y,z,w).
export const LIMIT = 320000;
export const PLANES = ['XY', 'XZ', 'XW', 'YZ', 'YW', 'ZW'];
const axis = 'XYZW';

function visitBall(r, visit) {
  for (let x=-r; x<=r; x++) {
    const x2=x*x, ym=Math.floor(Math.sqrt(r*r-x2));
    for(let y=-ym; y<=ym; y++) {
      const xy=x2+y*y, zm=Math.floor(Math.sqrt(r*r-xy));
      for(let z=-zm; z<=zm; z++) {
        const xyz=xy+z*z, wm=Math.floor(Math.sqrt(r*r-xyz));
        for(let w=-wm; w<=wm; w++) visit(x,y,z,w,xyz+w*w);
      }
    }
  }
}

export function lattice(limit=LIMIT) {
  if (!Number.isInteger(limit) || limit<1 || limit>LIMIT) throw RangeError('integer limit outside 1..320000');
  // Count buckets in an enclosing ball. Check rather than trust the volume estimate.
  let r=Math.ceil((2*limit/Math.PI**2)**0.25), offsets;
  for (;;) {
    offsets=new Uint32Array(r*r+1);
    visitBall(r,(_x,_y,_z,_w,q)=>offsets[q]++);
    let n=0;
    for(let q=0;q<offsets.length;q++) { const size=offsets[q]; offsets[q]=n; n+=size; }
    if(n>=limit) break;
    r++;
  }
  const sites=new Int8Array(limit*4);
  visitBall(r,(x,y,z,w,q)=>{
    const i=offsets[q]++;
    if(i>=limit) return;
    sites[4*i]=x; sites[4*i+1]=y; sites[4*i+2]=z; sites[4*i+3]=w;
  });
  return sites;
}

// Column-major: rotate the original point in the six named planes, in order.
// The display slice is taken AFTER this rotation, in the observer's W coordinate.
export function rotation4(angles) {
  const m=Float32Array.from({length:16},(_,i)=>+(i%5===0));
  for(let p=0;p<6;p++) {
    const a=axis.indexOf(PLANES[p][0]), b=axis.indexOf(PLANES[p][1]);
    const theta=angles[p]*Math.PI/180, c=Math.cos(theta), s=Math.sin(theta);
    for(let j=0;j<16;j+=4) {
      const u=m[j+a],v=m[j+b]; m[j+a]=c*u-s*v; m[j+b]=s*u+c*v;
    }
  }
  return m;
}

export function rotatedW(points,i,m) {
  return m[3]*points[i]+m[7]*points[i+1]+m[11]*points[i+2]+m[15]*points[i+3];
}
export const HALF_WIDTH=0.5;
