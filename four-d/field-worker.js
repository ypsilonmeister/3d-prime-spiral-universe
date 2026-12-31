import { lattice, LIMIT } from './lattice.mjs';
import { buildSieve } from '../shared/sieve.js';

self.onmessage=()=>{
  const sites=lattice(), {isPrime}=buildSieve(LIMIT);
  const count=isPrime.reduce((a,b)=>a+b,0), stars=new Int8Array(4*count);
  let j=0;
  for(let n=2;n<=LIMIT;n++) if(isPrime[n]) {
    const i=(n-1)*4;
    for(let k=0;k<4;k++) stars[j++]=sites[i+k];
  }
  self.postMessage({sites,stars,isPrime},[sites.buffer,stars.buffer,isPrime.buffer]);
  self.close();
};
