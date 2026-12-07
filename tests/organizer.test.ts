import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { resolveSyncUrl } from '../lib/login.mjs';

const cliRuntime = process.versions.bun ? "node" : process.execPath;
const cli = resolve(import.meta.dirname, '../bin/hackertrip.mjs');
const form = { name: 'CLI contract test', city: '线上', startDate: '2026-11-03', endDate: '2026-11-04', website: 'https://example.com', registrationStartTime: '09:00', agenda: [{ date: '2026-11-03', time: '09:00', title: '开始' }], live: { channelsName: '测试', sessions: [] }, relayRequested: true, relaySignalType: 'director', relayConsent: true };

function run(event: object, flags: string[] = [], mode = 'success', command = 'submit-event') {
  const dir = mkdtempSync(join(tmpdir(), 'ht-organizer-contract-'));
  try {
    const file = join(dir, 'event.json');
    writeFileSync(file, JSON.stringify(event));
    // Exercise the real CLI process while replacing only HTTP transport.
    // No real credentials or production requests are used by this suite.
    const hook = `globalThis.fetch = async (url, opts) => {
      console.log('REQUEST:'+JSON.stringify({url, body:JSON.parse(opts.body), headers:opts.headers}));
      return {ok:${mode !== 'http-error'}, status:${mode === 'http-error' ? 503 : 200}, json:async()=>(${mode === 'legacy' ? "{ok:true,id:'synthetic-draft',status:'pending_manual_review'}" : mode === 'rejected' ? "{ok:false,code:'BAD_SUBMIT_KEY',message:'invalid key'}" : "{ok:true,id:'synthetic-draft',status:'pending_submission',items:[{id:'synthetic-draft',name:'查询测试',status:'pending_submission',missing:['封面'],note:'请补充资料'}]}"})};
    };`;
    const result = spawnSync(cliRuntime, ['--import', 'data:text/javascript,' + encodeURIComponent(hook), cli, command, '--organizer-no', 'HT-TEST', '--submit-key', 'synthetic-key', '--from', file, ...flags], { encoding: 'utf8', env: { ...process.env, HACKERTRIP_EVENT_URL: '', HACKERTRIP_ORGANIZER_NO: '', HACKERTRIP_SUBMIT_KEY: '', HACKERTRIP_SYNC_TOKEN: '' } });
    const line = result.stdout.split('\n').find(value => value.startsWith('REQUEST:'));
    return { ...result, request: line ? JSON.parse(line.slice(8)) : null };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('current mini-program template retains fields and uses built-in endpoint', () => {
  const r = run(form);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.request.url, 'https://hackertrip-pgsql-d5e5tt2fe86e9c6-1445960691.ap-shanghai.app.tcloudbase.com/eventSync');
  assert.equal(r.request.body.organizerNo, 'HT-TEST');
  assert.equal(r.request.body.submitKey, 'synthetic-key');
  const { relayRequested, relaySignalType, relayConsent, ...rest } = form;
  assert.deepEqual(r.request.body.event, { ...rest, live: { ...form.live, relayRequested, relaySignalType, relayConsent } });
  assert.match(r.stdout, /synthetic-draft/);
});

test('use PG for a saved built-in pairing URL and preserve explicit or custom URLs', () => {
  const old = 'https://test-1-d8gn28apcbf409627-1445960691.ap-shanghai.app.tcloudbase.com/pairSync';
  const pg = 'https://hackertrip-pgsql-d5e5tt2fe86e9c6-1445960691.ap-shanghai.app.tcloudbase.com/pairSync';
  const previous = process.env.HACKERTRIP_SYNC_URL;
  try {
    delete process.env.HACKERTRIP_SYNC_URL;
    assert.equal(resolveSyncUrl(), pg);
    assert.equal(resolveSyncUrl(old), pg);
    assert.equal(resolveSyncUrl('https://fixture.invalid/pairSync'), 'https://fixture.invalid/pairSync');
    process.env.HACKERTRIP_SYNC_URL = old;
    assert.equal(resolveSyncUrl(), old);
  } finally {
    if (previous === undefined) delete process.env.HACKERTRIP_SYNC_URL;
    else process.env.HACKERTRIP_SYNC_URL = previous;
  }
});

function runOps(args: string[], response: object) {
  const hook = `globalThis.fetch = async (url, opts) => {
    console.log('REQUEST:'+JSON.stringify({url,body:JSON.parse(opts.body)}));
    return {json:async()=>(${JSON.stringify(response)})};
  }`;
  const result = spawnSync(cliRuntime, ['--import', 'data:text/javascript,' + encodeURIComponent(hook), cli, 'ops', ...args],
    {encoding:'utf8',env:{...process.env,HACKERTRIP_OPS_TOKEN:'fixture-ops',HACKERTRIP_OPS_URL:''}});
  const line = result.stdout.split('\n').find(value=>value.startsWith('REQUEST:'));
  return {...result,request:line ? JSON.parse(line.slice(8)) : null};
}

test('operations use the PG route and show the version an operator must confirm', () => {
  const r = runOps(['list'],{ok:true,drafts:[{_id:'fixture-draft',status:'pending_review',reviewVersion:'12'}],organizers:[]});
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(r.request.url,'https://hackertrip-pgsql-d5e5tt2fe86e9c6-1445960691.ap-shanghai.app.tcloudbase.com/opsReviewSync');
  assert.match(r.stdout,/审核版本 12/);
});

test('operations decision transmits the explicitly observed version', () => {
  const r = runOps(['reject','fixture-organizer','--organizer','--expected-version','1796612345678','-r','fixture'],{ok:true,results:[{ok:true}]});
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.deepEqual(r.request.body,{action:'apply',items:[{kind:'organizer',id:'fixture-organizer',decision:'reject',reason:'fixture',expectedVersion:'1796612345678'}]});
});

test('missing or unsafe review versions fail before any network request', () => {
  for (const version of [[],['--expected-version','9007199254740992']]) {
    const r = runOps(['approve','fixture-draft',...version],{ok:true});
    assert.notEqual(r.status,0);
    assert.equal(r.request,null);
    assert.match(r.stdout+r.stderr,/--expected-version/);
  }
});
test('false relay consent is preserved', () => {
  const r = run({ ...form, relayRequested: false, relayConsent: false });
  assert.equal(r.request.body.event.live.relayConsent, false);
  assert.equal(r.request.body.event.live.relayRequested, false);
});
test('nested live relay fields pass through unchanged', () => {
  const { relayRequested, relaySignalType, relayConsent, ...rest } = form;
  const event = { ...rest, live: { ...form.live, relayRequested, relaySignalType, relayConsent } };
  const r = run(event); assert.equal(r.status, 0); assert.deepEqual(r.request.body.event, event);
});
for (const [name, event] of [
  ['invalid date', { ...form, startDate: '2026-02-30' }],
  ['reversed dates', { ...form, endDate: '2026-11-01' }],
  ['invalid relay signal', { ...form, relaySignalType: 'invalid' }],
  ['missing website', { ...form, website: '' }],
] as const) test(name + ' fails before HTTP', () => {
  const r = run(event); assert.equal(r.status, 1); assert.equal(r.request, null);
});
test('server rejection returns nonzero', () => {
  const r = run(form, [], 'rejected'); assert.equal(r.status, 1); assert.match(r.stdout, /BAD_SUBMIT_KEY/);
});
test('HTTP error cannot report success even with an ok JSON body', () => {
  const r = run(form, [], 'http-error'); assert.equal(r.status, 1); assert.doesNotMatch(r.stdout, /✓ 已保存/);
});
test('legacy server review receipt is not reported as a saved unsubmitted draft', () => {
  const r = run(form, [], 'legacy'); assert.equal(r.status, 1); assert.match(r.stdout, /synthetic-draft/); assert.doesNotMatch(r.stdout, /✓ 已保存/);
});
test('status is read-only and shows ID, missing fields and review note', () => {
  const r = run({}, [], 'success', 'event-status');
  assert.equal(r.status, 0); assert.equal(r.request.body.action, 'status');
  assert.equal(r.request.body.event, undefined);
  for (const value of ['synthetic-draft', '封面', '请补充资料']) assert(r.stdout.includes(value));
});
test('status rejects invalid credentials and HTTP errors', () => {
  for (const mode of ['rejected', 'http-error']) {
    const r = run({}, [], mode, 'event-status'); assert.equal(r.status, 1);
  }
});
test('standard help and version do not scan a project or make HTTP requests', () => {
  for (const flag of ['--help', '-h', '--version', '-v']) {
    const r = spawnSync(cliRuntime, [cli, flag], { encoding: 'utf8', timeout: 5000 });
    assert.equal(r.status, 0); assert.doesNotMatch(r.stdout, /Scanning project|Fetching hackathons/);
    if (flag.includes('h')) assert.match(r.stdout, /event-status/);
    else {
      const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
      assert.equal(r.stdout.trim(), version);
    }
  }
});
test('organizer installation contains both skills and preserves existing edits without force', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ht-skills-contract-'));
  try {
    const runInstall = (flags: string[] = []) => spawnSync(cliRuntime, [cli, 'install-skills', '--organizer', '--dest', dir, ...flags], { encoding: 'utf8' });
    assert.equal(runInstall().status, 0);
    assert.deepEqual(readdirSync(dir).sort(), ['HackerTrip-event-status', 'HackerTrip-submit-event']);
    const file = join(dir, 'HackerTrip-event-status/SKILL.md');
    writeFileSync(file, 'user edit'); assert.equal(runInstall().status, 0); assert.equal(readFileSync(file, 'utf8'), 'user edit');
    assert.equal(runInstall(['--force']).status, 0); assert.match(readFileSync(file, 'utf8'), /event-status/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
