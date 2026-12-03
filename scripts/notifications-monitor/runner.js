// Invoked with new Function('tools', source)(tools). Only monitoring state is written.
return (async () => {
  const REPO = 'rodolphamon/ecurie-initial-trot';
  const BRANCH = 'monitoring/notifications';
  const ROOT = 'scripts/notifications-monitor/';
  const PROJECT = 'yeecwaaizmvrhwobukfa';
  const STATE = ROOT + 'state.json';
  const started = new Date().toISOString();
  const runId = started + '-' + Math.random().toString(36).slice(2, 10);
  const errors = {};
  const notices = [];

  function unwrap(value) {
    for (let i = 0; i < 10; i++) {
      if (value?.isError) throw Error(JSON.stringify(value));
      if (value?.structuredContent) { value = value.structuredContent; continue; }
      if (Array.isArray(value?.content)) {
        const parsed = value.content.filter(c => c.type === 'text').map(c => {
          try { return JSON.parse(c.text); } catch { return null; }
        }).find(x => x !== null);
        if (parsed !== undefined) { value = parsed; continue; }
      }
      break;
    }
    if (value?.error || value?.error_code || value?.status === 'ERROR') throw Error(JSON.stringify(value));
    return value;
  }
  function rows(value) {
    const data = unwrap(value);
    if (typeof data?.result !== 'string') throw Error('SQL result envelope missing');
    const match = data.result.match(/<untrusted-data-[^>]+>\n([\s\S]*?)\n<\/untrusted-data-/);
    if (!match) throw Error('SQL result boundaries missing');
    const parsed = JSON.parse(match[1]);
    const result = Array.isArray(parsed) ? parsed : parsed.result;
    if (!Array.isArray(result)) throw Error('SQL rows missing');
    return result;
  }
  async function retry(name, fn) {
    let last;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try { return await fn(); } catch (error) { last = error; }
    }
    throw Error(name + ': ' + String(last).slice(0, 600));
  }
  async function file(path, ref = BRANCH) {
    const result = unwrap(await tools.mcp__codex_apps__github_fetch_file({
      repository_full_name: REPO, path, ref
    }));
    if (typeof result.content !== 'string' || !result.sha) throw Error('File content/SHA missing');
    return result;
  }
  async function sql(query) {
    return rows(await tools.mcp__codex_apps__supabase_execute_sql({project_id: PROJECT, query}));
  }
  const initialFile = await retry('initial-state', () => file(STATE));
  const old = JSON.parse(initialFile.content);
  if (old.schema_version !== 3 || !old.components) throw Error('Unknown monitor state schema');
  let state = JSON.parse(initialFile.content);
  if (old.last_run?.phase !== 'complete') notices.push(...(old.last_run?.notices || []));
  const componentUpdates = {};
  const reported = new Set(old.reported_keys || []);
  const since = (name, fallback = started) => new Date(Date.parse(old.components[name]?.covered_until ||
    old.components[name]?.observed_at || fallback) - 120000).toISOString();
  const emit = (key, message) => {
    if (!reported.has(key)) { reported.add(key); notices.push({key, message}); }
  };
  const setComponent = (name, data) => {
    componentUpdates[name] = {...data, observed_at: data.observed_at || new Date().toISOString()};
    state.components[name] = componentUpdates[name];
    delete errors[name];
  };

  async function persist(phase) {
    // Fresh SHA for every attempt; component timestamps prevent stale concurrent writes.
    await retry('persist-' + phase, async () => {
      const currentFile = await file(STATE);
      const current = JSON.parse(currentFile.content);
      for (const [name, data] of Object.entries(componentUpdates)) {
        if (Date.parse(data.observed_at) >= Date.parse(current.components[name]?.observed_at || 0)) {
          current.components[name] = data;
        }
      }
      current.reported_keys = [...new Set([...(current.reported_keys || []), ...reported])].sort();
      current.source_errors = {...current.source_errors, ...errors};
      for (const name of Object.keys(componentUpdates)) delete current.source_errors[name];
      current.revision = (current.revision || 0) + 1;
      current.updated_at = new Date().toISOString();
      current.last_run = {id: runId, started_at: started, phase,
        completed_at: phase === 'complete' ? current.updated_at : null,
        successful_components: Object.keys(componentUpdates).sort(),
        failed_components: Object.keys(errors).sort(), notices};
      const content = JSON.stringify(current, null, 2) + '\n';
      unwrap(await tools.mcp__codex_apps__github_update_file({repository_full_name: REPO,
        branch: BRANCH, path: STATE, sha: currentFile.sha, content,
        message: 'monitor: ' + phase + ' ' + runId + ' [skip ci]'}));
      const readback = await file(STATE);
      if (readback.content !== content) throw Error('State readback does not match committed bytes');
      state = current;
    });
  }

  async function independent(name, fn) {
    try {
      setComponent(name, await retry(name, fn));
      if (old.source_errors?.[name]) emit('source-recovered:' + name + ':' + old.source_errors[name].observed_at, 'Source de contrôle rétablie : ' + name);
    }
    catch (error) {
      errors[name] = {observed_at: new Date().toISOString(), error: String(error).slice(0, 800)};
      if (!old.source_errors?.[name]) emit('source-unavailable:' + name + ':' + started, 'Source indisponible : ' + name);
    }
  }

  // The SQL comes from main. All statements are read-only; state writes target the isolated branch.
  await Promise.allSettled(['runtime', 'receipts', 'subscriptions'].map(name => independent(name, async () => {
    const queryFile = await file(ROOT + name + '.sql', 'main');
    let query = queryFile.content;
    if (name === 'runtime') {
      const from = since('runtime');
      query = query.replaceAll("now()-interval '2 hours'", "'" + from + "'::timestamptz")
        .replaceAll("now()-interval '10 minutes'", "'" + from + "'::timestamptz");
      query = query.replace(" 'observed_at',now(),", " 'observed_at',now(), 'covered_from','" + from + "', 'covered_until',now()," +
        " 'http_error_keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from net._http_response where created>='" + from +
        "'::timestamptz and (status_code is distinct from 200 or timed_out or error_msg is not null))," +
        " 'uncertain_tribune_keys',(select coalesce(jsonb_agg(md5(id::text)),'[]') from public.ei_tribune_notifications where state='awaiting' and (next_attempt='infinity'::timestamptz or last_error='push-outcome-unknown')),");
    }
    if (name === 'subscriptions') {
      query = query.replace(" 'total',", " 'eligible_missing_keys',(select coalesce(jsonb_agg(md5(alert_id||'|'||subscription_id::text)),'[]') from missing where eligibility_now='apparently_eligible_now'), 'total',");
    }
    const result = (await sql(query))[0]?.snapshot;
    if (!result?.observed_at) throw Error('Incomplete SQL snapshot');
    delete result.shown_keys;
    delete result.missing_attempt_keys;
    return {...result, query_sha: queryFile.sha};
  })));
  // Persist the successful SQL components even if any later check is unavailable.
  checkSqlComponents();
  await persist('sql-checkpoint');

  const inventoryPromise = retry('function-inventory', async () => {
    const listed = unwrap(await tools.mcp__codex_apps__supabase_list_edge_functions({project_id: PROJECT}));
    if (!Array.isArray(listed.functions)) throw Error('Function inventory missing');
    return listed.functions.filter(f => ['push-dispatch','push-receipt','tribune-dispatch'].includes(f.slug));
  });
  await Promise.allSettled([
    independent('versions', async () => {
      const listed = await inventoryPromise;
      const worker = await file('docs/application/sw.js', 'main');
      const version = worker.content.match(/WORKER_VERSION\s*=\s*['"]([^'"]+)/)?.[1];
      if (!version) throw Error('Worker version missing');
      return {observed_at: new Date().toISOString(), functions: listed
        .map(f => ({id:f.id, slug:f.slug, status:f.status, version:f.version, updated_at:f.updated_at})),
        worker:version, worker_source_sha:worker.sha};
    }),
    independent('network', async () => {
      const source = (await file(ROOT + 'network_check.py')).content;
      let output = await tools.exec_command({cmd:"python - <<'PY'\n" + source + "\nPY", yield_time_ms:10000, max_output_tokens:2000});
      let body = output.output;
      while (output.session_id) {
        output = await tools.write_stdin({session_id:output.session_id, chars:'', yield_time_ms:1000, max_output_tokens:2000});
        body += output.output;
      }
      if (output.exit_code !== 0) throw Error('Public network check failed: ' + body.slice(0, 300));
      const data = JSON.parse(body.trim());
      if (Object.keys(data.errors || {}).length) throw Error(JSON.stringify(data.errors));
      return data;
    }),
    ...['edge_logs', 'function_logs'].map(name => independent(name, async () => {
      let from = since(name, old.components.logs?.covered_until || started);
      const until = started;
      const groups = [];
      const functions = (await inventoryPromise).map(f => f.id);
      const filter = functions.map(x => "'" + x + "'").join(',');
      const query = name === 'edge_logs' ?
        "select log_attributes['function_id'] function_id,log_attributes['version'] version,log_attributes['response.status_code'] status,count(*) n,min(timestamp) first_at,max(timestamp) last_at from logs where source='function_edge_logs' and log_attributes['function_id'] in (" + filter + ") group by 1,2,3 order by 1,2,3" :
        "select if(event_message like '%push-provider-response%','provider','error_or_warning') kind,if(event_message like '%push-provider-response%',toString(JSONExtractInt(event_message,'status')),'redacted-warning') detail,count(*) n,min(timestamp) first_at,max(timestamp) last_at from logs where source='function_logs' and (event_message like '%push-provider-response%' or match(lower(event_message),'error|warn|erreur|indisponible')) group by 1,2 order by 1,2";
      while (Date.parse(from) < Date.parse(until)) {
        const end = new Date(Math.min(Date.parse(until), Date.parse(from) + 86400000)).toISOString();
        groups.push(...rows(await tools.mcp__codex_apps__supabase_query_logs({
          project_id:PROJECT, iso_timestamp_start:from, iso_timestamp_end:end, sql:query})));
        from = end;
      }
      return {observed_at:new Date().toISOString(), covered_from:since(name, old.components.logs?.covered_until || started),
        covered_until:until, groups};
    })),
    independent('health', async () => {
      const result = unwrap(await tools.mcp__codex_apps__supabase_get_issues({project_id:PROJECT, type:'health', severity:'warning'}));
      if (!Array.isArray(result.checks) || !result.checks.some(c => c.type === 'health' && c.status === 'complete')) throw Error('Health coverage incomplete');
      return {...result, observed_at:new Date().toISOString()};
    }),
    independent('release_receipts', async () => {
      const functions = await inventoryPromise;
      const releaseAt = new Date(Math.max(...functions.filter(f => f.slug !== 'push-receipt').map(f => f.updated_at))).toISOString();
      const worker = (await file('docs/application/sw.js', 'main')).content.match(/WORKER_VERSION\s*=\s*['"]([^'"]+)/)?.[1];
      const result = await sql("select case when s.client_info->>'user_agent' ~* 'Android' then 'Android' when s.client_info->>'user_agent' ~* 'iPhone' then 'iPhone' else 'other' end platform,r.worker_version,count(*) attempts,count(*) filter(where r.received_at is not null) received,count(*) filter(where r.shown_at is not null) shown,max(r.created_at) last_created_at from public.ei_push_receipts r join public.ei_push_alerts a on a.id=r.alert_id left join public.ei_push_subscriptions s on s.id=r.subscription_id where r.created_at>='" + releaseAt + "'::timestamptz and a.created_at>='" + releaseAt + "'::timestamptz and r.alert_id not like 'admin-test:%' group by 1,2");
      return {observed_at:new Date().toISOString(), release_at:releaseAt, worker, groups:result};
    })
  ]);

  // Compare event identities, never alert repeatedly on an ageing historical stock.
  function checkSqlComponents() {
  if (componentUpdates.runtime) {
    for (const key of state.components.runtime.http_error_keys || []) emit('http:' + key, 'Nouvelle réponse HTTP en erreur.');
    for (const job of state.components.runtime.cron || []) {
      if (!job.active || job.schedule !== '* * * * *') emit('cron-config:' + job.id + ':' + job.active + ':' + job.schedule, 'Cron absent de sa cadence attendue.');
      const runs = (state.components.runtime.runs || []).filter(r => r.jobid === job.id && r.status === 'succeeded');
      if (!runs.length || Math.max(...runs.map(r => Date.parse(r.covered_until))) < Date.parse(started) - 180000)
        emit('cron-stale:' + job.id, 'Cron sans exécution réussie récente.');
    }
    if ((state.components.runtime.cron || []).length !== 2) emit('cron-count', 'Un des deux cron attendus manque.');
    for (const body of state.components.runtime.bodies || []) {
      try { if (JSON.parse(body.content)?.ok !== true) emit('body:' + body.content, 'Réponse de dispatcher non valide.'); }
      catch { emit('invalid-body:' + body.content.slice(0,200), 'Réponse HTTP non JSON à examiner.'); }
    }
    for (const key of state.components.runtime.uncertain_delivery_keys || []) emit('uncertain:' + key, 'Livraison dont le résultat est incertain.');
    for (const key of state.components.runtime.uncertain_tribune_keys || []) emit('tribune-uncertain:' + key, 'Livraison Tribune en attente sans renvoi autorisé.');
  }
  if (componentUpdates.receipts) {
    for (const field of ['late_keys','ack_late_keys']) for (const key of state.components.receipts[field] || [])
      if (!(old.components.receipts[field] || []).includes(key)) emit(field + ':' + key, field === 'late_keys' ? 'Nouvelle réception tardive (>60s).' : 'Nouvel accusé remonté tardivement.');
  }
  if (componentUpdates.subscriptions) {
    const current = state.components.subscriptions;
    for (const key of old.components.subscriptions.keys || []) if (!current.keys.includes(key)) emit('subscription-removed:' + key, 'Abonnement retiré : vérifier remplacement/retrait volontaire avant de conclure à une perte.');
    for (const key of current.eligible_missing_keys || []) if (!(old.components.receipts.missing_keys || []).includes(key)) emit('missing:' + key, 'Nouveau couple éligible sans accusé depuis plus de 10min ; réception à confirmer.');
    for (const table of current.rls || []) if (!table.enabled) emit('rls:' + table.table, 'RLS désactivée sur une table surveillée.');
    if (current.public_grants?.length) emit('public-grants:' + JSON.stringify(current.public_grants), 'Droits publics inattendus sur les tables push.');
  }
  }
  if (componentUpdates.versions && componentUpdates.network) {
    const source = state.components.versions.worker_source_sha;
    const deployed = state.components.network.http['/application/sw.js'].git_blob_sha;
    state.components.network.source_matches = source === deployed;
    if (source !== deployed) emit('worker-mismatch:' + source + ':' + deployed, 'Le worker public diffère de la source courante.');
  }
  if (componentUpdates.versions) {
    for (const slug of ['push-dispatch','push-receipt','tribune-dispatch']) {
      const fn = state.components.versions.functions.find(f => f.slug === slug);
      if (!fn || fn.status !== 'ACTIVE') emit('function-inactive:' + slug, 'Fonction absente ou inactive : ' + slug);
    }
  }
  if (componentUpdates.network) {
    for (const [host, value] of Object.entries(state.components.network.dns)) {
      if (value.status !== 0 || !value.answers) emit('dns:' + host + ':' + value.status, 'Résolution DNS publique en échec : ' + host);
    }
    for (const [path, value] of Object.entries(state.components.network.http)) {
      if (value.status !== 200) emit('public-http:' + path + ':' + value.status, 'GET public en erreur : ' + path);
    }
  }
  if (componentUpdates.release_receipts) {
    const proof = state.components.release_receipts;
    for (const group of proof.groups) if (group.worker_version === proof.worker && group.received > 0 && group.shown > 0 && ['Android','iPhone'].includes(group.platform))
      emit('release-proof:' + proof.worker + ':' + group.platform, 'Réception et affichage confirmés pour une nouvelle notification métier sous ' + proof.worker + ' sur ' + group.platform + '.');
  }
  if (componentUpdates.health && state.components.health.issues.length)
    emit('health:' + JSON.stringify(state.components.health.issues), 'Nouveau problème de santé du projet.');
  for (const family of ['edge_logs','function_logs']) if (componentUpdates[family]) {
    const previousEnd = Date.parse(old.components[family]?.covered_until || old.components.logs?.covered_until || 0);
    for (const group of state.components[family].groups) {
      const lastAt = Date.parse(group.last_at.endsWith('Z') ? group.last_at : group.last_at + 'Z');
      if (lastAt <= previousEnd) continue;
      if (family === 'edge_logs' && Number(group.status) >= 500) emit('edge-5xx:' + group.function_id + ':' + group.last_at, 'Nouvelle erreur serveur dans les journaux.');
      if (family === 'function_logs' && group.kind === 'error_or_warning') emit('function-warning:' + group.last_at, 'Nouvel avertissement de fonction à examiner.');
    }
  }
  for (const component of Object.values(componentUpdates)) {
    if (component !== state.components.network && !component.covered_until && component.observed_at)
      component.covered_until = component.observed_at;
  }
  await persist('complete');
  return {run_id:runId, revision:state.revision, phase:state.last_run.phase,
    persisted_and_read_back:true, successful_components:Object.keys(componentUpdates).sort(),
    errors, notices, public_message:notices.length ? notices.map(n => n.message).join('\n') : null};
})();
