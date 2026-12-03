const fs = require('fs');
const assert = require('assert/strict');
const source = fs.readFileSync(__dirname + '/runner.js', 'utf8');
const execute = new Function('tools', source);
const before = '2026-12-03T17:55:00Z';
let state = {schema_version:3,revision:0,source_errors:{},reported_keys:[],components:{
  runtime:{observed_at:before},receipts:{observed_at:before,missing_keys:[],late_keys:[],ack_late_keys:[]},
  subscriptions:{observed_at:before,keys:['kept']}}};
let raw = JSON.stringify(state), sha = '0', receiptFails = true, conflict = true;
let receiptLate = [], failFinal = false;
const counts = {receipts:0,saves:0};
const envelope = rows => ({result:'<untrusted-data-fixture>\n'+JSON.stringify(rows)+'\n</untrusted-data-fixture>'});
const tools = {
  mcp__codex_apps__github_fetch_file:async ({path}) => {
    if(path.endsWith('state.json')) return {content:raw,sha};
    if(path.endsWith('sw.js')) return {content:"const WORKER_VERSION='test-worker';",sha:'worker-sha'};
    if(path.endsWith('.py')) return {content:'# mock network',sha:'network-sha'};
    return {content:'-- '+path+'\nselect snapshot;',sha:'sql-sha'};
  },
  mcp__codex_apps__supabase_execute_sql:async ({query}) => {
    if(query.includes('receipts.sql')) {
      counts.receipts++;
      if(receiptFails) throw Error('temporary receipt source unavailable');
      return envelope([{snapshot:{observed_at:new Date().toISOString(),missing_keys:[],late_keys:receiptLate,ack_late_keys:[]}}]);
    }
    if(query.includes('runtime.sql')) return envelope([{snapshot:{observed_at:new Date().toISOString(),cron:[{id:1,active:true,schedule:'* * * * *'},{id:2,active:true,schedule:'* * * * *'}],runs:[{jobid:1,status:'succeeded',covered_until:new Date().toISOString()},{jobid:2,status:'succeeded',covered_until:new Date().toISOString()}]}}]);
    if(query.includes('subscriptions.sql')) return envelope([{snapshot:{observed_at:new Date().toISOString(),keys:['kept'],rls:[],public_grants:[],eligible_missing_keys:[]}}]);
    return envelope([]);
  },
  mcp__codex_apps__github_update_file:async ({content,sha:expected,message}) => {
    counts.saves++;
    if (failFinal && message.startsWith('monitor: complete')) throw Error('persistence unavailable after checkpoint');
    if(conflict) {conflict=false;throw Error('409 concurrent update');}
    assert.equal(expected,sha);raw=content;sha=String(Number(sha)+1);return {commit_sha:sha};
  },
  mcp__codex_apps__supabase_list_edge_functions:async () => ({functions:['push-dispatch','push-receipt','tribune-dispatch'].map((slug,i)=>({slug,id:String(i),status:'ACTIVE',version:1,updated_at:1796317200000}))}),
  mcp__codex_apps__supabase_query_logs:async () => envelope([]),
  mcp__codex_apps__supabase_get_issues:async () => ({checks:[{type:'health',status:'complete'}],issues:[]}),
  exec_command:async () => ({exit_code:0,output:JSON.stringify({observed_at:new Date().toISOString(),errors:{},dns:{host:{status:0,answers:2}},http:{'/application/sw.js':{status:200,git_blob_sha:'worker-sha'}}})})
};
(async()=>{
  const first=await execute(tools);state=JSON.parse(raw);
  assert.equal(first.persisted_and_read_back,true);
  assert.equal(state.components.receipts.observed_at,before,'failed source must keep its last good snapshot');
  assert.equal(counts.receipts,3,'failed SQL source must retry at most three times');
  assert.equal(state.last_run.phase,'complete');
  assert.ok(state.source_errors.receipts);
  assert.equal(state.revision,2,'checkpoint and final state must both persist');
  assert.equal(counts.saves,3,'a conflict must reread SHA and retry');
  receiptFails=false;
  const second=await execute(tools);state=JSON.parse(raw);
  assert.equal(second.errors.receipts,undefined);
  assert.equal(state.source_errors.receipts,undefined);
  assert.ok(second.notices.some(n=>n.key.startsWith('source-recovered:')));
  const third=await execute(tools);
  assert.equal(third.notices.length,0,'unchanged state must remain silent');
  assert.equal(JSON.parse(raw).revision,6);
  receiptLate=['new-late-event'];failFinal=true;
  await assert.rejects(execute(tools),/persist-complete/);
  state=JSON.parse(raw);
  assert.equal(state.last_run.phase,'sql-checkpoint');
  assert.ok(state.last_run.notices.some(n=>n.key==='late_keys:new-late-event'),'checkpoint must retain an unreported new event');
  failFinal=false;
  const resumed=await execute(tools);
  assert.ok(resumed.notices.some(n=>n.key==='late_keys:new-late-event'),'unfinished checkpoint must resume its pending alert');
  const unchanged=await execute(tools);
  assert.equal(unchanged.notices.length,0);
  console.log('PASS: independent failure, three retries, preserved reference, write conflict, recovery, verified persistence, interrupted checkpoint recovery and silent repeat');
})().catch(error=>{console.error(error);process.exitCode=1;});
