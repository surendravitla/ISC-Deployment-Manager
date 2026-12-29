// Things that go wrong in the middle: lost lines, refused calls, expired sign-ins, a program that is killed. Whatever happens, a deployment
// that is started again ends as planned, and its rollback leaves the tenant as it was. Simulated tenants; each number is one random case.
// npm run test:screens runs a few of them; more: node test/screens/faults.js <first> <how many>
const B = require('path').join(__dirname, '..', '..', 'build-test') + '/', fs = require('fs');const {setup,cli}=require(B+'test/helpers.js'),{item}=require(B+'src/testing/fakeTenant.js');
const seed0=Number(process.argv[2]||1),N=Number(process.argv[3]||25);const rnd=s=>()=>{s=(s*1103515245+12345)&0x7fffffff;return s/0x7fffffff};
const own={type:'IDENTITY',id:'o1',name:'Riley Stone'};
(async()=>{let bad=0;process.env.ISCDM_RATE_RETRIES='0';process.env.ISCDM_MAX_RATE_WAIT_SECONDS='0';for(let n=seed0;n<seed0+N;n++){const r=rnd(n*7919);const e=await setup();try{
 for(const t of [e.sbx,e.prd])t.addIdentity('o'.repeat(32),'Riley Stone','Employees',{name:'Riley Stone'});
 const keys=[];const add=(t,name,o,there)=>{e.sbx.add(item(t,name,{name,...o('new')}));if(there)e.prd.add(item(t,name,{name,...o('old')}));keys.push(t+'::'+name)};
 for(let i=0;i<4+r()*6;i++)add('TRANSFORM','T'+i,v=>({type:'static',attributes:{value:v+i}}),r()<.5);
 for(let i=0;i<3+r()*5;i++)add('GOVERNANCE_GROUP','G'+i,v=>({description:v,owner:{type:'IDENTITY',id:'o'.repeat(32),name:'Riley Stone'}}),r()<.5);
 for(let i=0;i<3+r()*5;i++)add('ROLE','R'+i,v=>({description:v,enabled:false,requestable:false,owner:{type:'IDENTITY',id:'o'.repeat(32),name:'Riley Stone'},accessProfiles:[],entitlements:[]}),r()<.5);
 for(let i=0;i<2+r()*3;i++)add('WORKFLOW','W'+i,v=>({description:v,enabled:false,owner:{type:'IDENTITY',id:'o'.repeat(32),name:'Riley Stone'},trigger:{type:'EVENT',attributes:{id:'e'}},definition:{start:'S',steps:{S:{type:'success',actionId:'sp:operator-success',displayName:v}}}}),r()<.5);
 const sort=v=>Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;const snap=()=>JSON.stringify(sort(Object.fromEntries(Object.entries(e.prd.objects).sort().map(([k,x])=>{const {created,modified,...o}=x.object;return[k,o]}))));
 const before=snap();
 fs.writeFileSync('policy.json',JSON.stringify({checks:{verify_wait_seconds:0,config_check_after_deploy:true}}));process.env.ISCDM_POLICY='policy.json';fs.writeFileSync('select.txt',keys.join('\n')+'\n');
 await cli('export','--out','b.json','--select','select.txt');let c=await cli('plan','--bundle','b.json','--run','runs/D','--ticket','D','--author','a');if(c)throw Error('plan '+c);await cli('approve','--run','runs/D','--approver','b');
 // faults: the k-th write answers with this
 const kinds=[{status:503,body:{error:'gone'}},{status:500,body:{error:'x'}},{status:401,body:{error:'expired'}},'drop','lost'];
 const real=e.prd.handle?.bind(e.prd);let writes=0,at=new Set(),seen=[];const plan=k=>{at=new Map();for(let i=0;i<k;i++)at.set(1+Math.floor(r()*14),kinds[Math.floor(r()*kinds.length)])};
 const srv=e.prd.server;const ls=srv.listeners('request').slice();srv.removeAllListeners('request');srv.on('request',(q,s)=>{const isW=['POST','PUT','PATCH','DELETE'].includes(q.method)&&!/search|oauth|export|filter/.test(q.url);if(isW){writes++;const f=at.get(writes);if(f){at.delete(writes);seen.push(writes+':'+(f.status||f)+' '+q.method+' '+q.url.slice(0,40));if(f==='drop'){q.socket.destroy();return}if(f==='lost'){const end=s.end.bind(s);s.end=()=>{q.socket.destroy();return s};s.writeHead=()=>s;ls.forEach(l=>l(q,s));return}s.writeHead(f.status,{'content-type':'application/json'});s.end(JSON.stringify(f.body));return}}ls.forEach(l=>l(q,s))});
 plan(1+Math.floor(r()*3));let tries=0,codes=[];do{writes=0;c=await cli('apply','--run','runs/D','--actor','c');codes.push(c);tries++;if(c&&r()<.4)plan(1);}while(c&&tries<8);
 at=new Map();if(c){c=await cli('apply','--run','runs/D','--actor','c');codes.push(c)}
 let v=c?null:await cli('verify','--run','runs/D','--actor','c');const wrong=[];
 if(!c){for(const k of keys){const a=e.prd.objects[k]?.object,b=e.sbx.objects[k].object;if(!a||(a.description??a.attributes?.value)!==(b.description??b.attributes?.value))wrong.push(k)}}
 const dup={};for(const x of Object.values(e.prd.objects)){const k=x.self.type+x.self.name;dup[k]=(dup[k]||0)+1}
 const state=c?'deploy never ended':v?'verify '+v:wrong.length?'wrong '+wrong:'ok';
 // rollback with faults
 plan(1+Math.floor(r()*3));let rc,rt=0,rcs=[];do{writes=0;rc=await cli('rollback','--run','runs/D','--actor','c','--delete-added','--undo-later');rcs.push(rc);rt++}while(rc&&rt<8);at=new Map();if(rc){rc=await cli('rollback','--run','runs/D','--actor','c','--delete-added','--undo-later');rcs.push(rc)}
 let left='';if(!rc){for(let i=0;i<3&&snap()!==before;i++)await cli('rollback','--run','runs/D','--actor','c','--delete-added','--undo-later')}
 const after=snap();if(after!==before){const x=JSON.parse(before),y=JSON.parse(after);left=[...Object.keys(y).filter(k=>!x[k]).map(k=>'+'+k),...Object.keys(x).filter(k=>!y[k]).map(k=>'-'+k),...Object.keys(x).filter(k=>y[k]&&JSON.stringify(x[k])!==JSON.stringify(y[k])).map(k=>'~'+k)].join(' ')}
 const rb=fs.existsSync('runs/D/rollback.json')?JSON.parse(fs.readFileSync('runs/D/rollback.json')):{};const told=[...(rb.manualCleanup||[]),...(rb.notPutBack||[]).map(x=>x.key)];
 const fine=state==='ok'&&(!left||left.split(' ').every(k=>told.includes(k.slice(1))));if(!fine)bad++;if(!fine||process.env.SHOW_ALL)if(left&&process.env.DIFF){const x=JSON.parse(before),y=JSON.parse(after);for(const k of left.split(' '))if(k[0]==='~')console.log('  ',k,JSON.stringify(x[k.slice(1)]),'=>',JSON.stringify(y[k.slice(1)]))}console.log(n,fine?'ok':'BAD',state,'codes',codes.join(),'| rollback',rcs.join(),'left',left||'-','told',told.join(' ')||'-','| faults',seen.join(' ; '))}catch(x){bad++;console.log(n,'EXC',x.message.slice(0,300))}finally{delete process.env.ISCDM_POLICY;await e.stop()}}console.log(bad?`${bad} of ${N} cases with lost and refused calls FAILED`:`${N} cases with lost and refused calls: all as expected`);process.exit(bad?1:0)})();
