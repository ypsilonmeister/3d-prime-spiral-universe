import {test,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {lattice,rotation4,PLANES,LIMIT} from '../four-d/lattice.mjs';

test('Z⁴ shell ranks are a unique, nested, monotone prefix including every inner shell',()=>{
  const sites=lattice(), prefix=lattice(1024);
  assert.deepEqual(sites.slice(0,prefix.length),prefix);
  assert.deepEqual([...sites.slice(0,8)],[0,0,0,0,-1,0,0,0]);
  let prev=-1,lastKey=-1;
  for(let i=0;i<sites.length;i+=4){
    let q=0,key=0;
    for(let j=0;j<4;j++){let v=sites[i+j];q+=v*v;key=key*64+32+v;}
    assert.ok(q>prev || (q===prev && key>lastKey));
    prev=q; lastKey=key;
  }
  // Independent exact per-shell population via convolution of four 1D square counts.
  const squares=Array.from({length:prev+1},(_,q)=>q===0?1:Number.isInteger(Math.sqrt(q))?2:0);
  let counts=[1];
  for(let axis=0;axis<4;axis++)counts=squares.map((_,q)=>counts.slice(0,q+1).reduce((s,c,i)=>s+c*squares[q-i],0));
  const observed=new Uint32Array(prev+1);
  for(let i=0;i<sites.length;i+=4)observed[sites[i]**2+sites[i+1]**2+sites[i+2]**2+sites[i+3]**2]++;
  assert.deepEqual([...observed.slice(0,-1)],counts.slice(0,-1));
  assert.ok(observed[prev]>0 && observed[prev]<=counts[prev]);assert.equal(sites.length,4*LIMIT);
});

test('each quarter turn maps its first basis vector onto its second; composed rotation is orthogonal',()=>{
  for(const [p,name] of PLANES.entries()){
    const a='XYZW'.indexOf(name[0]),b='XYZW'.indexOf(name[1]);
    const m=rotation4(PLANES.map((_,i)=>i===p?90:0));
    assert.ok(Math.abs(m[4*a+b]-1)<1e-6 && Math.abs(m[4*b+a]+1)<1e-6);
  }
  const m=rotation4([19,-13,45,63,-40,20]);
  for(let i=0;i<4;i++)for(let j=0;j<4;j++){
    const dot=[0,1,2,3].reduce((s,k)=>s+m[i*4+k]*m[j*4+k],0);
    assert.ok(Math.abs(dot-Number(i===j))<1e-5);
  }
});

for(const size of [{width:390,height:844},{width:1366,height:768}]){
  test('4D entry, slice, projection and lookup '+size.width,async({page})=>{
    await page.setViewportSize(size);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error' && /shader|worker/i.test(m.text()))errors.push(m.text());});
    await page.goto('/four-d/index.html');
    const count=page.locator('#count');
    await expect(count).toHaveText(/[\d,]+ \/ [\d,]+ 点/,{timeout:30000});
    const first=await count.innerText();
    await page.locator('#plane').selectOption('XW');
    await page.locator('#angle').fill('90');
    await expect(page.locator('#reading')).toContainText('回転後 W=-1.00／断面の外');
    await page.locator('#reset').click(); await expect(count).toHaveText(first);
    const [slice,total]=first.match(/[\d,]+/g).map(s=>Number(s.replaceAll(',','')));
    expect(total).toBe(27608); expect(slice).toBeGreaterThan(0);expect(slice).toBeLessThan(total);
    await page.locator('#w').fill('5');
    await expect(count).not.toHaveText(first);
    await page.getByText('4D 透視投影',{exact:true}).click();
    await expect(count).toHaveText('27,608 / 27,608 点');await expect(page.locator('#w')).toBeDisabled();
    for(const plane of PLANES){await page.locator('#plane').selectOption(plane);await page.locator('#angle').fill('30');await expect(page.locator('#av')).toHaveText('30°');}
    await page.locator('#number').fill('320000');await page.locator('#lookup button').click();
    await expect(page.locator('#reading')).toContainText('320000：合成数');
    await page.locator('#reset').click();await expect(count).toHaveText(first);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    await page.getByRole('link',{name:'← PrimeCrystal'}).click();
    await expect(page.locator('#nav-four-d')).toHaveAttribute('href','./four-d/index.html');
    await page.locator('#nav-four-d').click({timeout:40000});
    await expect(page.locator('#count')).toHaveText(first,{timeout:30000});
    expect(errors).toEqual([]);
  });
}
