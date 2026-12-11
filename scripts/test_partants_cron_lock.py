"""Real PostgreSQL concurrency tests in a disposable database, never Supabase.

CI supplies PGTEST_DSN. Locally, install pgserver and psycopg2-binary.
Only the scheduling tables and the actual start/tick functions are loaded;
no HTTP request, horse contribution, notification or production credential.
"""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import re
import tempfile
import time

import psycopg2

ROOT = Path(__file__).resolve().parents[1]
original = (ROOT / 'supabase/migrations/20261210202339_ei_partants_pmu.sql').read_text()
patch = (ROOT / 'supabase/migrations/20261211144500_ei_partants_start_lock.sql').read_text()
server = None
dsn = os.environ.get('PGTEST_DSN')
if not dsn:
    import pgserver
    server = pgserver.get_server(Path(tempfile.mkdtemp()) / 'postgres', cleanup_mode='delete')
    dsn = server.get_uri()


def connection():
    c = psycopg2.connect(dsn)
    c.autocommit = True
    return c


def sql(c, query):
    with c.cursor() as cur:
        cur.execute(query)
        return cur.fetchall() if cur.description else []


def function(name):
    return re.search(r'create function ei_partants_internal\.' + name + r'\(.*?\n\$\$;', original, re.S).group()


def start():
    c = connection()
    try:
        return sql(c, 'select ei_partants_internal.start()')[0][0]
    finally:
        c.close()


admin = connection()
holder = connection()
try:
    # Refuse to touch any existing application schema, even in a wrong DSN.
    assert sql(admin, "select to_regnamespace('ei_partants_internal')")[0][0] is None
    assert sql(admin, "select to_regclass('public.ei_contributions_engagements')")[0][0] is None
    sql(admin, 'create schema ei_partants_internal')
    tables = original[original.index('create table ei_partants_internal.runs'):original.index('create index ei_partants_response_ids')]
    sql(admin, tables)
    sql(admin, function('start'))
    sql(admin, function('tick'))

    # Reproduce the real bug: an idle tick holds the transaction lock and
    # the hourly starter reports success but returns NULL without a run.
    sql(holder, 'begin; select ei_partants_internal.tick()')
    assert start() is None
    assert sql(admin, 'select count(*) from ei_partants_internal.runs')[0][0] == 0
    sql(holder, 'rollback')
    print('PASS: original silent loss reproduced with the real tick lock', flush=True)

    sql(admin, patch)
    sql(holder, 'begin; select ei_partants_internal.tick()')
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(start)
        time.sleep(0.25)
        assert not pending.done(), 'starter must wait for tick'
        sql(holder, 'rollback')
        assert pending.result(timeout=5) is not None
    assert sql(admin, 'select count(*) from ei_partants_internal.requests')[0][0] == 6
    assert start() is None, 'active run must still exclude a second run'
    sql(admin, "update ei_partants_internal.runs set status='ok'")
    assert start() is None, 'completed hourly slot must remain idempotent'
    print('PASS: lock handoff, six queued requests, active-run exclusion and hourly idempotence', flush=True)

    # These are disposable fixture tables, never production tables.
    sql(admin, 'truncate ei_partants_internal.runs cascade')
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: start(), range(8)))
    assert sum(x is not None for x in results) == 1
    assert sql(admin, 'select count(*) from ei_partants_internal.runs')[0][0] == 1
    assert sql(admin, 'select count(*) from ei_partants_internal.requests')[0][0] == 6
    print('PASS: eight simultaneous starters create exactly one run', flush=True)

    sql(admin, 'truncate ei_partants_internal.runs cascade')
    sql(admin, "alter function ei_partants_internal.start(date,integer) set lock_timeout='150ms'")
    sql(holder, 'begin; select ei_partants_internal.tick()')
    before = time.monotonic()
    try:
        start()
        raise AssertionError('persistent lock must produce an explicit error')
    except psycopg2.errors.LockNotAvailable:
        assert time.monotonic() - before < 3
    finally:
        sql(holder, 'rollback')
    assert sql(admin, 'select count(*) from ei_partants_internal.runs')[0][0] == 0
    sql(admin, patch)
    assert 'lock_timeout=45s' in sql(admin, "select proconfig from pg_proc where oid='ei_partants_internal.start(date,integer)'::regprocedure")[0][0]
    assert start() is not None, 'start must recover after the lock is released'
    assert sql(admin, 'show lock_timeout')[0][0] == '0', 'function setting must not leak into session'
    print('PASS: bounded explicit timeout, no partial run, recovery and session settings preserved', flush=True)
finally:
    holder.close()
    admin.close()
    if server:
        server.cleanup()
