import test from 'node:test';
import assert from 'node:assert/strict';
import { activeVersion, checkCandidate, checkConfig, deployedCommit, receiptVersion, readVersion, createDeploymentCheck } from '../scripts/worker-release.mjs';

const previousId = 'aaaaaaaa-1111-2222-3333-444444444444';
const nextId = 'bbbbbbbb-1111-2222-3333-444444444444';
const baseline = '1'.repeat(40);
const commit = '2'.repeat(40);
const runtime = [['ASSETS', 'assets'], ['STICKER_IMAGES', 'r2_bucket'], ['R2_SIGNING_SECRET', 'secret_text'], ['DATABASE_URL', 'secret_text']];
const secret = ['TURNSTILE_SECRET', 'secret_text'];
function version(id, sha, bindings) {
  return { id, annotations: { 'workers/message': `github-main-${sha}` }, resources: { bindings: bindings.map(([name, type]) => ({ name, type })) } };
}
const previous = version(previousId, baseline, runtime);
const candidate = version(nextId, commit, [...runtime, secret]);

test('only stale public builds get extra time, shared across routes', async () => {
  let elapsed = 0;
  const check = createDeploymentCheck('expected-build', {
    now: () => elapsed,
    wait: async ms => { elapsed += ms; },
  });
  let calls = 0;
  await check(async () => ++calls === 5 ? 'current expected-build' : 'previous', '/');
  assert.equal(calls, 5);
  assert.equal(elapsed, 20_000);
  await assert.rejects(check(async () => 'still old', '/auth'), /\/auth: old build/);
  assert.equal(elapsed, 90_000);
  await assert.rejects(check(async () => 'old', '/studio'), /\/studio: old build/);
  assert.equal(elapsed, 100_000);
});

test('verification keeps ordinary failures bounded and rejects an empty build ID', async () => {
  assert.throws(() => createDeploymentCheck(''), /build ID/);
  const check = createDeploymentCheck('expected-build', { wait: async () => {} });
  let calls = 0;
  await assert.rejects(check(async () => {
    calls++;
    throw new Error('wrong locale');
  }, '/'), /wrong locale/);
  assert.equal(calls, 3);
  await check(async () => 'API response');
});

test('requires a single live version at 100%, never the newest uploaded version', () => {
  const traffic = { version_id: previousId, percentage: 100 };
  assert.equal(activeVersion({ versions: [traffic] }), previousId);
  for (const versions of [[], [traffic, { version_id: nextId, percentage: 0 }], [{ ...traffic, percentage: 99 }], [{ ...traffic, version_id: 'latest' }]]) {
    assert.throws(() => activeVersion({ versions }), /100%/);
  }
});

test('compares the live commit to this build, blocking accumulated infrastructure changes and unknown history', () => {
  assert.equal(deployedCommit(previous), baseline);
  assert.throws(() => deployedCommit({ annotations: { 'workers/message': 'manual' } }));
  const calls = [];
  checkConfig(baseline, commit, args => { calls.push(args); return 0; });
  assert.deepEqual(calls[0], ['merge-base', '--is-ancestor', baseline, commit]);
  assert.deepEqual(calls[1], ['diff', '--quiet', baseline, commit, '--', 'wrangler.jsonc', 'wrangler.json', 'wrangler.toml']);
  assert.throws(() => checkConfig(baseline, commit, () => 128), /ancestor/);
  assert.throws(() => checkConfig(baseline, commit, args => args[0] === 'diff' ? 1 : 0), /full release/);
});

test('selects only this run’s unique machine-readable receipt for the expected Worker', () => {
  const event = { type: 'version-upload', worker_name: 'sticker', version_id: nextId };
  const read = lines => receiptVersion(lines.map(line => JSON.stringify(line)).join('\n') + '\n', 'version-upload');
  assert.equal(read([{ type: 'log' }, event]), nextId);
  for (const lines of [[], [event, event], [{ ...event, type: 'deploy' }], [{ ...event, worker_name: 'sticker-studio' }], [{ ...event, worker_name: 'other' }], [{ ...event, version_id: 'latest' }]]) {
    assert.throws(() => read(lines));
  }
  assert.throws(() => receiptVersion('not-json', 'version-upload'));
  assert.equal(receiptVersion(JSON.stringify({ ...event, type: 'deploy' }), 'deploy'), nextId);
});

test('only a newly uploaded version gets time to become readable, always by its receipt ID', async t => {
  const messages = [];
  t.mock.method(console, 'log', message => messages.push(message));
  const waits = [];
  const calls = [];
  const version = await readVersion(nextId, {
    uploaded: true,
    wait: async ms => waits.push(ms),
    spawn: (_command, args, options) => {
      assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
      calls.push(args.slice(1, 5));
      return calls.length < 3
        ? { status: 1, stderr: 'The requested Worker version could not be found. [code: 100146]' }
        : { status: 0, stdout: JSON.stringify(candidate) };
    },
  });
  assert.deepEqual(version, candidate);
  assert.equal(messages.length, 2);
  assert.deepEqual(waits, [5000, 5000]);
  assert.deepEqual(calls, Array(3).fill(['versions', 'view', nextId, '--json']));
});

test('missing versions stay bounded and unrelated failures never print metadata or retry', async t => {
  const messages = [];
  t.mock.method(console, 'log', (...args) => messages.push(args.join(' ')));
  const missing = { status: 1, stderr: 'private fixture [code: 100146]' };
  for (const [uploaded, response, expected, message] of [
    [true, missing, 4, /100146/],
    [false, missing, 1, /100146/],
    [true, { status: 1, stderr: 'private fixture [code: 10000]' }, 1, /10000/],
    [true, { status: 1, stderr: 'private fixture 100146' }, 1, /command failed/],
    [true, { status: 0, stdout: 'private fixture [code: 100146]' }, 1, /invalid metadata/],
    [true, { status: 0, stdout: JSON.stringify(previous) }, 1, /identity mismatch/],
  ]) {
    let calls = 0;
    const waits = [];
    await assert.rejects(readVersion(nextId, {
      uploaded,
      spawn: () => { calls++; return response; },
      wait: async ms => waits.push(ms),
    }), error => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /private fixture/);
      return true;
    });
    assert.equal(calls, expected);
    assert.deepEqual(waits, Array(expected - 1).fill(5000));
  }
  assert.equal(messages.length, 3);
  assert.doesNotMatch(messages.join('\n'), /private fixture/);
});

test('requires matching build, all previous bindings, assets, and paired Turnstile keys before promotion', () => {
  const check = (bindings, site = 'public-key') => checkCandidate(version(nextId, commit, bindings), previous, commit, site, true);
  assert.doesNotThrow(() => checkCandidate(candidate, previous, commit, 'public-key', true));
  assert.doesNotThrow(() => check(runtime, ''));
  assert.throws(() => check(runtime), /TURNSTILE_SECRET/);
  assert.throws(() => check([...runtime, secret], ''), /no public site key/);
  assert.throws(() => check([...runtime, ['TURNSTILE_SECRET', 'plain_text']]), /TURNSTILE_SECRET/);
  for (const [missing] of runtime) assert.throws(() => check([...runtime.filter(([name]) => name !== missing), secret]), new RegExp(missing));
  assert.throws(() => checkCandidate(candidate, previous, baseline, 'public-key', true), /annotation/);
});
