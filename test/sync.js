// GitHub API を模擬し、2台の端末の同期を確かめる
const { chromium } = require('playwright');
const assert=require('assert'),crypto=require('crypto');
const U=process.argv[2],A='correct horse battery',B='phone master password',N='changed master password';
let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('ok',m)};
const hub={priv:true,file:null,sha:null,down:false,puts:0,hook:null};
async function api(route){const q=route.request(),u=q.url();
 const h={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'};
 const J=(status,o)=>route.fulfill({status,headers:h,contentType:'application/json',body:JSON.stringify(o)});
 if(hub.down)return route.abort(); if(q.method()==='OPTIONS')return route.fulfill({status:204,headers:h});
 if(q.headers().authorization!=='Bearer tok')return J(401,{});
 if(u.endsWith('/repos/u/v'))return J(200,{private:hub.priv});
 if(!u.endsWith('/repos/u/v/contents/vault.json'))return J(404,{});
 if(q.method()==='GET')return hub.file?J(200,{sha:hub.sha,encoding:'base64',content:hub.file.replace(/(.{60})/g,'$1\n')}):J(404,{});
 if(hub.hook){const f=hub.hook;hub.hook=null;await f()}
 const b=q.postDataJSON(); if((b.sha??null)!==hub.sha)return J(hub.sha&&!b.sha?422:409,{});
 hub.file=b.content;hub.sha=crypto.randomUUID();hub.puts++;return J(200,{});}
(async()=>{const br=await chromium.launch();const errs=[];
 const dev=async(vp)=>{const c=await br.newContext({viewport:vp,serviceWorkers:'block'});await c.route('https://api.github.com/**',api);const p=await c.newPage();p.on('pageerror',e=>errs.push(e.message));await p.goto(U);return p};
 const start=async(p,m)=>{await p.fill('#mp',m);await p.fill('#mp2',m);await p.click('#gateGo');await p.waitForSelector('#app:not([hidden])')};
 const add=async(p,t,w)=>{await p.click('#add');await p.fill('#fTitle',t);await p.fill('#fPass',w);await p.click('#editForm .main');await p.waitForSelector('#editDlg',{state:'hidden'})};
 const names=p=>p.$$eval('#list b',b=>b.map(x=>x.textContent).join());
 const sync=async p=>{await p.evaluate(()=>runSync().catch(()=>{}));await p.evaluate(()=>runSync().catch(()=>{}))};
 const conn=async(p,tok='tok')=>{await p.click('#openSet');await p.fill('#syRepo','u/v');await p.fill('#syToken',tok);await p.click('#syGo')};
 const err=(p,re)=>p.waitForFunction(r=>new RegExp(r).test(document.querySelector('#syErr').textContent),re);
 const pc=await dev({width:900,height:700}),ph=await dev({width:375,height:700});
 await start(pc,A);await add(pc,'one','p1');
 await conn(pc,'bad');await err(pc,'期限切れ');ok(1,'bad token reported');
 hub.priv=false;await pc.fill('#syToken','tok');await pc.click('#syGo');await err(pc,'非公開');ok(!hub.file,'public repo refused');hub.priv=true;
 await pc.click('#syGo');await pc.waitForSelector('#setDlg',{state:'hidden'});ok(hub.file,'first push');
 const plain=Buffer.from(hub.file,'base64').toString();ok(!/one|p1|tok/.test(plain),'only ciphertext leaves');
 ok(!(await pc.evaluate(()=>JSON.stringify(localStorage))).includes('"tok"'),'token encrypted at rest');
 // phone with different master
 await start(ph,B);await add(ph,'two','p2');await conn(ph);await err(ph,'保存済み');await ph.screenshot({path:'/tmp/p1.png'});
 await ph.fill('#syPw','nope');await ph.click('#syGo');await err(ph,'違います');
 await ph.fill('#syPw',A);await ph.click('#syGo');await ph.waitForSelector('#setDlg',{state:'hidden'});ok(await names(ph)==='one,two','phone joined and merged');
 await sync(pc);ok(await names(pc)==='one,two','pc receives phone entry');
 await ph.screenshot({path:'/tmp/p2.png'});
 // offline edits both sides
 hub.down=true;await add(pc,'pcOff','x');await add(ph,'phOff','y');await sync(pc);ok(/つながりません/.test(await pc.textContent('#syncText')),'offline shown');
 hub.down=false;await sync(pc);await sync(ph);await sync(pc);ok(await names(pc)==='one,pcOff,phOff,two'&&await names(ph)===await names(pc),'offline edits both kept');
 // delete does not resurrect
 await pc.locator('#list li',{hasText:'two'}).getByText('編集').click();await pc.click('#del');await pc.click('#del');await pc.waitForSelector('#editDlg',{state:'hidden'});await sync(ph);await sync(pc);await sync(ph);await sync(pc);
 ok(await names(pc)==='one,pcOff,phOff'&&await names(ph)==='one,pcOff,phOff','delete propagates');
 // conflict in the middle of push + local edit while pushing
 await sync(ph);await pc.evaluate(()=>clearTimeout(syncT));
 hub.hook=async()=>{hub.hook=async()=>{await add(pc,'during','d')};await add(ph,'race','r');await ph.evaluate(()=>runSync())};
 // the nested hook is consumed by the phone's push
 await add(pc,'mine','m');await sync(pc);await sync(pc);await sync(ph);
 ok(await names(pc)==='during,mine,one,pcOff,phOff,race'&&await names(ph)===await names(pc),'push conflict and mid-push edit keep everything');
 // idle sync does not push
 const k=hub.puts;await sync(pc);await sync(ph);ok(hub.puts===k,'no needless commits');
 // password change
 hub.down=true;await pc.click('#openSet');await pc.fill('#ch0',A);await pc.fill('#ch1',N);await pc.fill('#ch2',N);await pc.click('#chGo');await pc.waitForFunction(()=>/つながりません/.test(document.querySelector('#chErr').textContent));
 hub.down=false;await pc.click('#chGo');await pc.waitForSelector('#setDlg',{state:'hidden'});
 await add(ph,'late','l');await sync(ph);ok(/新しいマスターパスワード/.test(await ph.textContent('#syncText')),'phone told of new password');
 await ph.click('#openSet');await ph.fill('#syPw',N);await ph.click('#syGo');await ph.waitForSelector('#setDlg',{state:'hidden'});await sync(pc);
 ok((await names(pc)).includes('late')&&await names(ph)===await names(pc),'phone rejoined, late edit kept');
 for(const p of [pc,ph]){await p.reload();await p.fill('#mp',N);await p.click('#gateGo');await p.waitForSelector('#app:not([hidden])');await p.waitForFunction(()=>/同期済み/.test(document.querySelector('#syncText').textContent));}
 ok(1,'both reopen with new password and auto sync');
 ok(await ph.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no overflow on phone');
 // offline app shell
 const c3=await br.newContext();const p3=await c3.newPage();await p3.goto(U);await p3.evaluate(()=>navigator.serviceWorker.ready);await p3.waitForTimeout(500);await c3.setOffline(true);await p3.reload();ok(await p3.locator('#gate').isVisible(),'opens offline');
 ok(!errs.length,'no page errors '+errs);console.log(n,'passed');await br.close();process.exit(0)})().catch(e=>{console.error(e);process.exit(1)});
