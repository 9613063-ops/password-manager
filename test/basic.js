const { chromium } = require('playwright');
const assert = require('assert'), fs = require('fs');
const U=process.argv[2];
const M='correct horse battery', N='another long master pw';
let n=0; const ok=(c,m)=>{assert(c,m);n++;console.log('ok',m)};
(async()=>{
 const b=await chromium.launch(); const c=await b.newContext({serviceWorkers:'block',acceptDownloads:true,viewport:{width:900,height:700}});
 const p=await c.newPage(); const errs=[]; p.on('pageerror',e=>errs.push(e.message)); p.on('console',m=>m.type()=='error'&&errs.push(m.text()));
 await p.clock.install(); await p.goto(U);
 const raw=()=>p.evaluate(()=>localStorage['pwmanager.vault']);
 const open=async pw=>{await p.fill('#mp',pw);await p.click('#gateGo')};
 await p.fill('#mp','short');await p.fill('#mp2','short');await p.click('#gateGo');ok(/12/.test(await p.textContent('#gateErr')),'short master rejected');
 await p.fill('#mp',M);await p.fill('#mp2',M);await p.screenshot({path:'/tmp/s1.png'});await p.click('#gateGo');await p.waitForSelector('#app:not([hidden])');
 await p.click('#add');await p.fill('#fTitle','<img src=x onerror=1>銀行');await p.fill('#fUser','taro@example.com');await p.fill('#fUrl','javascript:alert(1)');
 await p.click('#fGen');await p.screenshot({path:'/tmp/s2.png'});const g=await p.textContent('#genOut');await p.click('#genUse');
 ok(g.length===20&&await p.inputValue('#fPass')===g,'generated password used');await p.click('#editForm .main');await p.waitForSelector('#list li');
 ok(await p.locator('#list img').count()===0&&await p.locator('#list button',{hasText:'サイト'}).count()===0,'html escaped, js url not offered');
 const r1=await raw();ok(!r1.includes(g)&&!r1.includes('taro')&&!r1.includes('銀行'),'storage holds no plaintext');
 await p.click('#add');await p.fill('#fTitle','Example Shop');await p.fill('#fUser','hanako');await p.fill('#fPass','pw2');await p.fill('#fUrl','https://example.com');await p.click('#editForm .main');await p.waitForFunction(()=>document.querySelectorAll('#list li').length===2);
 ok(JSON.parse(await raw()).iv!==JSON.parse(r1).iv,'new iv per save');
 await p.screenshot({path:'/tmp/s3.png'});
 await p.fill('#q','shop');ok(await p.locator('#list li').count()===1,'search');await p.fill('#q','');
 await c.grantPermissions(['clipboard-read','clipboard-write']);
 await p.locator('#list li',{hasText:'銀行'}).getByText('パスワード').click();await p.waitForSelector('#toast:not([hidden])');
 ok(await p.evaluate(()=>navigator.clipboard.readText())===g,'copy');
 await p.clock.runFor(32000);await p.waitForTimeout(200);ok(await p.evaluate(()=>navigator.clipboard.readText())==='','clipboard cleared');
 let [d]=await Promise.all([p.waitForEvent('download'),p.click('#noteBackup')]);await d.saveAs('/tmp/bk.json');ok(await p.locator('#backupNote').isHidden(),'backup clears note');
 await p.clock.runFor(301000);ok(await p.locator('#gate').isVisible()&&await p.locator('#list li').count()===0,'auto lock');
 await open('wrong password!!');await p.waitForFunction(()=>/違う/.test(document.querySelector('#gateErr').textContent));ok(true,'wrong password refused');
 await p.reload();await open(M);await p.waitForSelector('#list li');ok(await p.locator('#list li').count()===2,'survives reload');
 // delete
 await p.locator('#list li',{hasText:'Shop'}).getByText('編集').click();await p.click('#del');await p.click('#del');await p.waitForFunction(()=>document.querySelectorAll('#list li').length===1);ok(true,'delete');
 // change master
 await p.click('#openSet');await p.screenshot({path:'/tmp/s4.png'});await p.fill('#ch0','nope');await p.fill('#ch1',N);await p.fill('#ch2',N);await p.click('#chGo');await p.waitForFunction(()=>/違い/.test(document.querySelector('#chErr').textContent));
 await p.fill('#ch0',M);await p.click('#chGo');await p.waitForSelector('#setDlg',{state:'hidden'});await p.click('#lock');
 await open(M);await p.waitForFunction(()=>/違う/.test(document.querySelector('#gateErr').textContent));await open(N);await p.waitForSelector('#list li');ok(true,'master password changed');
 // second tab conflict
 const p2=await c.newPage();await p2.goto(U);await p2.fill('#mp',N);await p2.click('#gateGo');await p2.waitForSelector('#list li');
 await p.click('#add');await p.fill('#fTitle','X');await p.click('#editForm .main');await p2.waitForSelector('#gate:not([hidden])');ok(true,'other tab locks on change');await p2.close();
 // restore
 await p.setInputFiles('#file',{name:'x.json',mimeType:'application/json',buffer:Buffer.from('{}')});await p.waitForTimeout(200);ok(await p.locator('#app').isVisible(),'bad file rejected');
 const before=await raw();await p.setInputFiles('#file','/tmp/bk.json');await p.waitForSelector('#gateCancel:not([hidden])');
 await open(N);await p.waitForFunction(()=>/違う/.test(document.querySelector('#gateErr').textContent));ok(await raw()===before,'failed restore changes nothing');
 [d]=await Promise.all([p.waitForEvent('download'),open(M)]);await p.waitForSelector('#list li');ok(fs.readFileSync(await d.path(),'utf8')===before&&await p.locator('#list li').count()===2,'restore, old vault saved');
 // tamper
 await p.click('#lock');await p.evaluate(()=>{const v=JSON.parse(localStorage['pwmanager.vault']);v.data=(v.data[0]==='A'?'B':'A')+v.data.slice(1);localStorage['pwmanager.vault']=JSON.stringify(v)});await open(M);await p.waitForFunction(()=>/壊れ/.test(document.querySelector('#gateErr').textContent));ok(true,'tampering detected');
 // generator
 const s=await p.evaluate(()=>{let bad=0;const all={lower:1,upper:1,digit:1,sym:1,noAmb:1};for(let i=0;i<5000;i++){const x=generate(8,all);if(x.length!==8||/[0O1lI]/.test(x)||!/[a-z]/.test(x)||!/[A-Z]/.test(x)||!/[0-9]/.test(x)||!/[^a-zA-Z0-9]/.test(x))bad++}return bad});ok(s===0,'generator rules x5000');
 ok(await p.evaluate(()=>fetch('https://example.com').then(()=>false,()=>true)),'network blocked');
 await p.setViewportSize({width:375,height:700});await p.screenshot({path:'/tmp/s5.png'});
 console.log('errors',errs.filter(e=>!/Content Security|Fetch API/.test(e)));console.log(n,'passed');await b.close();
})().catch(e=>{console.error(e);process.exit(1)});
