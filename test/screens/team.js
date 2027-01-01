// Two laptops of one team with a shared folder: approving on the other one, closing one in the middle, the folder going away.
// Runs the real server twice against simulated tenants. Start with: npm run test:screens (needs npm run build).
const R = require('path').join(__dirname, '..', '..') + '/'; const http=require('http'),{spawn}=require('child_process'),fs=require('fs'),os=require('os'),path=require('path');
const {FakeTenant,item}=require(R+'build-test/src/testing/fakeTenant.js');const zz=ms=>new Promise(r=>setTimeout(r,ms));
const jwt=c=>'h.'+Buffer.from(JSON.stringify(c)).toString('base64url')+'.s';let person='';
let bad=0;const check=(n,ok,more='')=>{if(!ok)bad++;console.log((ok?'ok   ':'FAIL ')+n+(ok?'':'  -> '+String(typeof more==='string'?more:JSON.stringify(more)).slice(0,700)))};
(async()=>{
const sbx=new FakeTenant('acme-sandbox'),prd=new FakeTenant('acme-prod');const ID='0'.repeat(31)+'1',own={type:'IDENTITY',id:ID,name:'Riley Stone'};
for(const t of [sbx,prd]){t.addIdentity(ID,'Riley Stone','Employees',{name:'Riley Stone'});t.add(item('SOURCE','Acme HR',{connectorAttributes:{}},t.name+'-hr'));t.add(item('IDENTITY_PROFILE','Employees',{identityAttributeConfig:{attributeTransforms:[]}}));t.tokenClaims={authorities:['ORG_ADMIN']};}
const gg=[],tr=[];for(let i=1;i<=40;i++){sbx.add(item('GOVERNANCE_GROUP','Group '+i,{description:'v1',owner:own}));gg.push('GOVERNANCE_GROUP::Group '+i);}
for(let i=1;i<=10;i++){sbx.add(item('TRANSFORM','T'+i,{type:'static',attributes:{value:'v1'}}));tr.push('TRANSFORM::T'+i);}
await sbx.start();await prd.start();
const codes=new Map();const pages=http.createServer((q,s)=>{let b='';q.on('data',d=>b+=d);q.on('end',()=>{const say=(c,o)=>{s.writeHead(c,{'content-type':'application/json'});s.end(JSON.stringify(o))};const u=new URL(q.url,'http://x');const base='http://127.0.0.1:'+pages.address().port;
 if(u.pathname==='/oauth/info')return say(200,{authorizeEndpoint:base+'/oauth/authorize'});
 if(u.pathname==='/oauth/authorize'){const c=Math.random().toString(36).slice(2);codes.set(c,person);s.writeHead(302,{location:u.searchParams.get('redirect_uri')+'?code='+c+'&state='+encodeURIComponent(u.searchParams.get('state'))});return s.end()}
 const who=codes.get(new URLSearchParams(b).get('code'))||person;say(200,{access_token:jwt({user_name:who,identity_id:'id-'+who,authorities:who==='mei.chen'?['ORG_ADMIN']:[]}),refresh_token:'r',expires_in:3600})})});await new Promise(r=>pages.listen(0,'127.0.0.1',r));
// TEAM_FOLDER: a network folder to use instead of a local one.
// Windows refuses to rename a folder while a file in it is open for a moment.
const away=async()=>{for(let i=0;;i++){try{return fs.renameSync(team,team+'-away')}catch(e){if(i>400)throw e;await zz(15)}}};
const team=fs.mkdtempSync(path.join(process.env.TEAM_FOLDER||os.tmpdir(),'team-'));fs.mkdirSync(team+'/runs');
const pair=(p,t)=>({[p+'_TENANT']:t.name,[p+'_BASE_URL']:t.baseUrl,[p+'_CLIENT_ID']:'x',[p+'_CLIENT_SECRET']:'y'});
const laptop=(name,port)=>{const L={name,port,url:'http://localhost:'+port,jar:{},csrf:''};
 L.start=async()=>{const env={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(AWS|ISC|ISCDM)_/.test(k))),HOST:'127.0.0.1',PORT:String(port),WEBSITE_URL:L.url,ISCDM_HOST_ID:name,ISCDM_DATA:team,ISCDM_RUNS:team+'/runs',ISCDM_POLICY:team+'/policy.json',ISCDM_PUBLIC:R+'ui/dist',TENANT_URL:'http://127.0.0.1:'+pages.address().port,CLIENT_ID:'c',CLIENT_SECRET:'s',...pair('ISC_SRC',sbx),...pair('ISC_DST',prd),ISCDM_POLL_SECONDS:'0',ISCDM_VISIBILITY_RECOUNT_SECONDS:'0',ISCDM_UPDATE_CHECK:'off',ISCDM_HEARTBEAT_MS:'500'};
  L.child=spawn(process.execPath,[R+'dist/server/main.js'],{env,stdio:['ignore','ignore','ignore']});for(let i=0;i<100;i++){if(await fetch(L.url+'/api/config').then(r=>r.ok,()=>false))return;await zz(100)}throw Error(name+' did not start')};
 L.kill=()=>new Promise(r=>{L.child.once('exit',r);L.child.kill('SIGKILL')});
 const go=async(u,o={})=>{const r=await fetch(u,{redirect:'manual',...o,headers:{...(o.headers||{}),cookie:Object.entries(L.jar).map(([k,v])=>k+'='+v).join('; ')}});for(const c of r.headers.getSetCookie()){const [k,v]=c.split(';')[0].split('=');if(u.startsWith(L.url))L.jar[k]=v}return r};
 L.sign=async(who)=>{person=who;let r=await go(L.url+'/api/auth/login?to=/deployments');for(let i=0;i<6&&r.status===302;i++)r=await go(r.headers.get('location').replace(/#.*/,''));const m=await (await go(L.url+'/api/auth/me')).json();L.csrf=m.csrfToken;return m.name};
 L.get=async p=>{const r=await go(L.url+'/api/deployments'+p);const t=await r.text();try{return JSON.parse(t)}catch{return{_t:t.slice(0,200),_s:r.status}}};
 L.post=async(p,b={},m='POST')=>{const r=await go(L.url+'/api/deployments'+p,{method:m,headers:{'content-type':'application/json','x-csrf-token':L.csrf},body:JSON.stringify(b)});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j={_t:t.slice(0,200)}}j._s=r.status;return j};
 L.job=async id=>{for(let i=0;i<600;i++){const j=await L.get('/jobs/'+id);if(j.status&&!['running','queued','waiting'].includes(j.status))return j;await zz(150)}return{status:'TIMEOUT'}};
 L.plan=async(t,keys,more={})=>{const r=await L.post('',{ticket:t,title:t,keys,canaries:[],stage:'target',...more});if(!r.id)return{error:r};const j=await L.job(r.id);return{id:j.runId||r.runId,j}};return L};
const A=laptop('LAPTOP-A',4101),B=laptop('LAPTOP-B',4102);
await A.start();await B.start();
check('author signs in on A',await A.sign('mei.chen')==='mei.chen');check('manager signs in on B',await B.sign('sam.lead')==='sam.lead');
let s=await A.get('/settings');s.settings.people={...s.settings.people,admins:{groups:[],users:['mei.chen']},authors:{groups:[],users:['mei.chen','sam.lead']},levels:{check:false,levels:[{name:'Approval',groups:[],users:['sam.lead','mei.chen'],count:1,when:'always'}],other_levels:null},deployers:{groups:[],users:['mei.chen','sam.lead']},viewers:{groups:[],users:[]},forbid_approver_as_deployer:false};s.settings.checks={...s.settings.checks,verify_wait_seconds:0};
let r=await A.post('/settings',{settings:s.settings,version:s.version},'PUT');check('settings saved on A',r._s===200,r);
check('and seen on B',(await B.get('/settings')).settings?.people?.levels?.levels?.[0]?.users?.includes('sam.lead'),await B.get('/settings'));
// 1 plan on A, approve on B, deploy on A
let p=await A.plan('L1',['TRANSFORM::T1','GOVERNANCE_GROUP::Group 1']);check('plan on A',p.id&&p.j.status==='succeeded',p);const L1=p.id;
let list=Object.values(await B.get(''));check('B sees it in the list',list.some(x=>x.id===L1&&x.status==='Waiting for approval'),list);
check('B has it on Approvals',JSON.stringify(await B.get('/approvals')).includes(L1));
r=await A.post(`/${L1}/decision`,{decision:'approve',read:true,comment:''});check('the author can not approve',r._s>=400,r);
r=await B.post(`/${L1}/decision`,{decision:'approve',read:true,comment:'fine'});check('the manager approves on B',r._s<300,r);
check('A sees the approval at once',(await A.get('/'+L1)).status==='Approved, not deployed',(await A.get('/'+L1)).status);
r=await A.post(`/${L1}/deploy`);let j=await A.job(r.id);check('A deploys',j.status==='succeeded',j);check('B sees it verified',(await B.get('/'+L1)).status==='Deployed and verified',(await B.get('/'+L1)).status);
// 2 both change the same object
sbx.objects['GOVERNANCE_GROUP::Group 1'].object.description='from A';let a=await A.plan('L2A',['GOVERNANCE_GROUP::Group 1']);sbx.objects['GOVERNANCE_GROUP::Group 1'].object.description='from B';let b=await B.plan('L2B',['GOVERNANCE_GROUP::Group 1']);
await B.post(`/${a.id}/decision`,{decision:'approve',read:true,comment:''});await A.post(`/${b.id}/decision`,{decision:'approve',read:true,comment:''});
r=await A.post(`/${a.id}/deploy`);j=await A.job(r.id);check('first of two on one object deploys',j.status==='succeeded',j);
r=await B.post(`/${b.id}/deploy`);if(r.id){j=await B.job(r.id)}check('the second is held on the other laptop',!r.id&&/L2A/.test(r.error||'')||j.status==='failed',[r,j]);
// 3 two deploys at one moment from two laptops
let c=await A.plan('L3A',['TRANSFORM::T2']);let d=await B.plan('L3B',['TRANSFORM::T3']);await B.post(`/${c.id}/decision`,{decision:'approve',read:true,comment:''});await A.post(`/${d.id}/decision`,{decision:'approve',read:true,comment:''});
prd.delayMs=60;let [x,y]=await Promise.all([A.post(`/${c.id}/deploy`),B.post(`/${d.id}/deploy`)]);check('one starts, the other is told to wait',[x,y].filter(z=>z.id).length===1&&/right now/.test((x.id?y:x).error||''),[x,y]);
if(x.id)await A.job(x.id);if(y.id)await B.job(y.id);if(!x.id){x=await A.post(`/${c.id}/deploy`);await A.job(x.id)}if(!y.id){y=await B.post(`/${d.id}/deploy`);await B.job(y.id)}prd.delayMs=0;
check('both are in the target afterwards',!!prd.objects['TRANSFORM::T2']&&!!prd.objects['TRANSFORM::T3']);
// 4 A is closed in the middle; B sees it, resumes it
let e=await A.plan('L4',[...gg.slice(1),...tr.slice(3)]);await B.post(`/${e.id}/decision`,{decision:'approve',read:true,comment:''});prd.delayMs=60;r=await A.post(`/${e.id}/deploy`);
for(let i=0;i<200;i++){if(Object.keys(prd.objects).filter(k=>k.startsWith('GOVERNANCE_GROUP')).length>12)break;await zz(50)}
let st=await B.get('/'+e.id);check('B sees it deploying',st.status==='Deploying',st.status);r=await B.post(`/${e.id}/deploy`);check('B can not deploy it as well',r._s===409||r._s===423,r);
await A.kill();const had=Object.keys(prd.objects).filter(k=>k.startsWith('GOVERNANCE_GROUP')).length;console.log('     closed with',had,'groups written');
let t0=Date.now();for(;;){st=await B.get('/'+e.id);if(st.status!=='Deploying'||Date.now()-t0>30000)break;await zz(300)}check('B is told that it stopped',/paused|stopped/i.test(st.status),st.status);console.log('     after',Date.now()-t0,'ms:',st.status,'|',st.actions?.paused?.message||'');
r=await B.post(`/${e.id}/deploy`);check('B may resume',!!r.id,r);if(r.id){j=await B.job(r.id);check('the resumed deploy ends well',j.status==='succeeded',j);}
prd.delayMs=0;st=await B.get('/'+e.id);check('verified',st.status==='Deployed and verified',st.status);const made=prd.writes?.length;const names=Object.keys(prd.objects).filter(k=>/GOVERNANCE_GROUP::Group/.test(k));check('each group once, 40 in all',names.length===40,names.length);
await A.start();check('A signs in again',await A.sign('mei.chen')==='mei.chen');st=await A.get('/'+e.id);check('A sees the same afterwards',st.status==='Deployed and verified',st.status);
// 5 rollback on B of what A started
r=await B.post(`/${e.id}/rollback`,{reason:'x',deleteAdded:true,undoLater:false});check('B rolls back',!!r.id,r);j=await B.job(r.id);check('rolled back',(await A.get('/'+e.id)).status==='Rolled back',[j,(await A.get('/'+e.id)).status]);check('only Group 1 is left',Object.keys(prd.objects).filter(k=>/GOVERNANCE_GROUP::Group/.test(k)).length===1);
// 6 closed in the middle of a rollback
let f=await A.plan('L6',gg.slice(1));await B.post(`/${f.id}/decision`,{decision:'approve',read:true,comment:''});r=await A.post(`/${f.id}/deploy`);await A.job(r.id);prd.delayMs=60;r=await A.post(`/${f.id}/rollback`,{reason:'x',deleteAdded:true,undoLater:false});for(let i=0;i<300;i++){if(Object.keys(prd.objects).filter(k=>/GOVERNANCE_GROUP::Group/.test(k)).length<28)break;await zz(50)}await A.kill();prd.delayMs=0;
t0=Date.now();st=await B.get('/'+f.id);console.log('     right after closing, B says:',st.status,'|',st.actions?.cannotRollbackReason||'');for(;;){st=await B.get('/'+f.id);if(st.actions?.canRollback||st.actions?.canRetryCleanup||Date.now()-t0>12000)break;await zz(300)}console.log('     rollback closed half way, B says:',st.status,'| can roll back:',st.actions?.canRollback,st.actions?.cannotRollbackReason||'','| can clean up:',st.actions?.canRetryCleanup);
r=await B.post(`/${f.id}/rollback`,{reason:'again',deleteAdded:true,undoLater:false});if(!r.id)r=await B.post(`/${f.id}/cleanup`);check('B can finish the rollback',!!r.id,r);if(r.id){j=await B.job(r.id);check('and it is finished',Object.keys(prd.objects).filter(k=>/GOVERNANCE_GROUP::Group/.test(k)).length===1,[j,Object.keys(prd.objects).filter(k=>/GOVERNANCE_GROUP::Group/.test(k)).length])}
// 7 the shared folder is gone for a while
await away();r=await B.get('');const say=JSON.stringify(r).slice(0,300);console.log('     folder away:',say);const pl=await B.post('',{ticket:'L7',title:'x',keys:['TRANSFORM::T9'],canaries:[],stage:'target'});console.log('     planning then:',JSON.stringify(pl).slice(0,300));const made2=fs.existsSync(team);check('no new empty folder takes its place',!made2,fs.existsSync(team)?fs.readdirSync(team):'' );if(made2)fs.rmSync(team,{recursive:true,force:true});fs.renameSync(team+'-away',team);
list=Object.values(await B.get(''));check('back again: the list is whole',list.filter(z=>z&&z.id).length>=6,list.map(z=>z.id));p=await B.plan('L8',['TRANSFORM::T9']);check('and planning works',p.j?.status==='succeeded',p);
// 7b the folder goes away in the middle of a deploy
await A.start();await A.sign('mei.chen');let h=await A.plan('L9',gg.slice(1));await B.post(`/${h.id}/decision`,{decision:'approve',read:true,comment:''});prd.delayMs=60;r=await A.post(`/${h.id}/deploy`);for(let i=0;i<300;i++){if(Object.keys(prd.objects).filter(k=>/GOVERNANCE_GROUP::Group/.test(k)).length>12)break;await zz(50)}
await away();await zz(3000);r=await A.get('/'+h.id);console.log('     away in a deploy, A says:',JSON.stringify(r).slice(0,220));check('A is still running',await fetch(A.url+'/api/config').then(x=>x.ok,()=>false));check('no folder made in its place',!fs.existsSync(team));if(fs.existsSync(team))fs.rmSync(team,{recursive:true,force:true});await B.get('');fs.renameSync(team+'-away',team);prd.delayMs=0;
t0=Date.now();for(;;){st=await B.get('/'+h.id);if(/stopped|paused/.test(st.status)||st.status==='Deployed and verified'||Date.now()-t0>20000)break;await zz(300)}console.log('     back, after',Date.now()-t0,'ms:',st.status,'|',st.actions?.paused?.message||st.why||'');
if(st.status!=='Deployed and verified'){r=await B.post(`/${h.id}/deploy`);check('it can be resumed',!!r.id,r);if(r.id){j=await B.job(r.id);check('and ends well',j.status==='succeeded',j)}}st=await B.get('/'+h.id);check('verified after the folder came back',st.status==='Deployed and verified',st.status);check('each group once',Object.keys(prd.objects).filter(k=>/GOVERNANCE_GROUP::Group/.test(k)).length===40);await A.kill();
// 8 settings saved on both at one time
await A.start();await A.sign('mei.chen');const s1=await A.get('/settings'),s2=await A.get('/settings');s1.settings.digest={...s1.settings.digest};r=await A.post('/settings',{settings:s1.settings,version:s1.version},'PUT');s1.settings.people.valid_days=2;const r1=await A.post('/settings',{settings:s1.settings,version:(await A.get('/settings')).version},'PUT');const r2=await A.post('/settings',{settings:s2.settings,version:s2.version},'PUT');check('an old copy of the settings does not overwrite the new ones',r1._s===200&&r2._s>=400,[r1._s,r2._s,r2.error]);
await A.kill();await B.kill();console.log(bad?bad+' FAILED':'the laptops of a team: all as expected');process.exit(bad?1:0)})().catch(e=>{console.log('ERR',e.stack);process.exit(1)});
