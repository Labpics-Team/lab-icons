import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveQueueQualification, resolveReleaseSource } from './resolve-release-source.mjs';

const sha = 'a'.repeat(40);
const repository = 'fixture/icons', repositoryId = 12;
const identity = { repository, repositoryId, ref: 'refs/heads/main', sha };
const project = { id: repositoryId, full_name: repository };
const run = (id, number, extra = {}) => ({
  id, run_number: number, run_attempt: 1, workflow_id: 7, event: 'push',
  path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success',
  repository: project, head_repository: project, head_branch: 'main', head_sha: sha, ...extra,
});
function fixture() {
  const older = run(21, 1), latest = run(22, 2);
  const artifacts = ['compose', 'npm', 'catalog'].map((role, i) => ({
    name: 'lab-icons-' + role + '-' + sha, id: 100 + i, expired: false,
    size_in_bytes: 10, digest: 'sha256:' + 'b'.repeat(64),
    workflow_run: { id: latest.id, repository_id: repositoryId, head_repository_id: repositoryId,
      head_branch: 'main', head_sha: sha },
  }));
  const pages = [{ total_count: 2, workflow_runs: [older] }, { total_count: 2, workflow_runs: [latest] }];
  const current = structuredClone(latest);
  const jobs = ['CI', 'Reuse the exact merge queue result', 'Installed Compose icons',
    'Dependency and source security'].map((name, i) => ({
    id: 200 + i, run_id: latest.id, run_attempt: latest.run_attempt, head_sha: sha,
    name, status: 'completed', conclusion: 'success',
  }));
  const reused = () => { jobs[2].conclusion = jobs[3].conclusion = 'skipped'; };
  let rereads = 0;
  const api = (path, paginate) => {
    if (path.includes('/workflows/ci.yml/runs?')) {
      assert(paginate && path.includes('head_sha=' + sha) && !path.includes('status=success'));
      return pages;
    }
    if (path.endsWith('/runs/22')) {
      rereads++;
      return current;
    }
    if (path.endsWith('/runs/22/attempts/1/jobs?per_page=100')) {
      assert(paginate);
      return [{ total_count: jobs.length, jobs }];
    }
    if (path.endsWith('/runs/22/artifacts?per_page=100')) {
      assert(paginate);
      return [{ total_count: artifacts.length, artifacts }];
    }
    throw Error('unexpected API read: ' + path);
  };
  const git = args => {
    if (args[0] === 'rev-parse') return sha;
    if (args[0] === 'merge-base') { assert.deepEqual(args, ['merge-base', '--is-ancestor', sha, 'origin/main']); return ''; }
    if (args[0] === 'show') return JSON.stringify({ version: '0.4.0' });
    throw Error('unexpected git read');
  };
  return { latest, older, artifacts, pages, current, api, git, jobs, reused, get rereads() { return rereads; },
    resolve: () => resolveReleaseSource(identity, { api, git }) };
}

test('one exact main run supplies the version and all immutable artifact identities', () => {
  const f = fixture();
  assert.deepEqual(f.resolve(), { sha, version: '0.4.0', ci_run_id: '22',
    compose_artifact: '100', npm_artifact: '101', catalog_artifact: '102' });
  assert.equal(f.rereads, 2);
});
test('a later failed or incomplete CI never falls back to older success', () => {
  for (const state of [{ conclusion: 'failure' }, { status: 'in_progress', conclusion: null }]) {
    const f = fixture(); Object.assign(f.latest, state);
    assert.throws(f.resolve, /Latest exact main CI/);
  }
});
test('foreign run, partial pagination and repeated run identities cannot authorize publication', () => {
  for (const change of [
    f => { f.latest.head_sha = 'c'.repeat(40); },
    f => { f.latest.event = 'pull_request'; },
    f => { f.latest.head_repository = { ...project, id: 99 }; },
    f => { f.pages.pop(); },
    f => { f.latest.id = f.older.id; },
    f => { f.latest.run_number = f.older.run_number; },
  ]) {
    const f = fixture(); change(f);
    assert.throws(f.resolve);
  }
});
test('all required artifacts must exist and belong to the same exact CI run', () => {
  for (const change of [
    f => { f.artifacts.pop(); },
    f => { f.artifacts[1].expired = true; },
    f => { f.artifacts[1].workflow_run.id = 21; },
    f => { f.artifacts[1].workflow_run.head_sha = 'c'.repeat(40); },
    f => { f.artifacts[1].digest = null; },
    f => { f.artifacts.push({ ...f.artifacts[0], id: 104 }); },
  ]) {
    const f = fixture(); change(f);
    assert.throws(f.resolve);
  }
});
test('a changed attempt or checkout cannot authorize publication', () => {
  const f = fixture(); f.current.run_attempt++;
  assert.throws(f.resolve, /unchanged/);
  const g = fixture();
  assert.throws(() => resolveReleaseSource(identity, { api: g.api, git: () => 'c'.repeat(40) }), /Checkout differs/);
  assert.throws(() => resolveReleaseSource({ ...identity, ref: 'refs/heads/other' }, { api: g.api, git: g.git }), /main dispatch/);
});

const before = 'd'.repeat(40);
function queued() {
  const f = fixture();
  const queue = run(24, 3, { event: 'merge_group', head_branch: 'gh-readonly-queue/main/pr-1-' + before });
  const current = structuredClone(queue);
  const artifacts = f.artifacts.map((item, index) => ({
    ...structuredClone(item), id: 200 + index,
    workflow_run: { ...item.workflow_run, id: queue.id, head_branch: queue.head_branch },
  }));
  const api = (path, paginate) => {
    if (path.includes('event=merge_group')) {
      assert(paginate && path.includes('head_sha=' + sha) && !path.includes('status=success'));
      return [{ total_count: 1, workflow_runs: [queue] }];
    }
    if (path.endsWith('/runs/24')) return current;
    if (path.endsWith('/runs/24/artifacts?per_page=100')) return [{ total_count: artifacts.length, artifacts }];
    return f.api(path, paginate);
  };
  const git = args => args[0] === 'show' && args[1] === '-s' ? before : f.git(args);
  return { f, queue, current, artifacts, api, git,
    qualify: value => resolveQueueQualification(identity, value ?? before, { api, git }),
    resolve: () => resolveReleaseSource(identity, { api, git }) };
}

test('ordinary protected push may reuse all immutable artifacts for its exact queue result', () => {
  const q = queued();
  assert.deepEqual(q.qualify(), { ci_run_id: '24', compose_artifact: '200', npm_artifact: '201', catalog_artifact: '202' });
  // A regular push keeps its qualified archive. A successful reused push has none.
  assert.equal(q.resolve().ci_run_id, '22');
  q.f.artifacts.length = 0;
  assert.throws(q.resolve, /did not prove queue reuse/);
  q.f.reused();
  assert.deepEqual(q.resolve(), { sha, version: '0.4.0', ...q.qualify() });
});

test('mismatched base, source, skipped/failed run or changed attempt forces a full push, not queue reuse', () => {
  assert.throws(() => queued().qualify('e'.repeat(40)), /main parent/);
  for (const mutate of [
    q => { q.queue.head_sha = 'c'.repeat(40); },
    q => { q.queue.head_branch = 'gh-readonly-queue/other/pr-1-' + before; },
    q => { q.queue.head_branch = 'gh-readonly-queue/main/pr-1-' + 'e'.repeat(40); },
    q => { q.queue.event = 'push'; },
    q => { q.queue.path = '.github/workflows/other.yml'; },
    q => { q.queue.head_repository = { ...project, id: 99 }; },
    q => { q.queue.conclusion = 'cancelled'; },
    q => { q.queue.conclusion = 'skipped'; },
    q => { q.queue.status = 'in_progress'; },
    q => { q.current.run_attempt++; },
  ]) {
    const q = queued();
    mutate(q);
    assert.throws(q.qualify);
    assert.equal(q.resolve().ci_run_id, '22');
  }
});

test('a missing, expired or foreign queue artifact cannot authorize reuse or release', () => {
  for (const mutate of [
    q => { q.artifacts.pop(); },
    q => { q.artifacts[1].expired = true; },
    q => { q.artifacts[1].digest = 'changed'; },
    q => { q.artifacts[1].workflow_run.id = 22; },
    q => { q.artifacts[1].workflow_run.head_sha = 'c'.repeat(40); },
    q => { q.artifacts[1].workflow_run.head_branch = 'main'; },
  ]) {
    const q = queued();
    mutate(q);
    assert.throws(q.qualify);
    q.f.artifacts.length = 0;
    q.f.reused();
    assert.throws(q.resolve, /Missing or ambiguous CI artifact|Unavailable or foreign CI artifact/);
  }
});

test('empty push inventory is not proof of reuse without exact-attempt jobs', () => {
  for (const mutate of [
    f => { f.jobs[0].status = 'in_progress'; },
    f => { f.jobs[1].conclusion = 'skipped'; },
    f => { f.jobs[2].run_attempt++; },
    f => { f.jobs[3].head_sha = 'c'.repeat(40); },
    f => { f.jobs[2].run_id = 24; },
    f => { f.jobs.pop(); },
    f => { f.jobs.push({ ...f.jobs[2], id: 300 }); },
  ]) {
    const q = queued();
    q.f.artifacts.length = 0;
    q.f.reused();
    mutate(q.f);
    assert.throws(q.resolve, /did not prove queue reuse/);
  }
});

test('a reused queue cannot hide a failed or partial latest protected push', () => {
  const failed = queued();
  failed.f.latest.conclusion = 'failure';
  failed.f.artifacts.length = 0;
  assert.throws(failed.resolve, /Latest exact main CI/);
  const partial = queued();
  partial.f.artifacts.pop();
  assert.throws(partial.resolve, /Missing or ambiguous CI artifact/);
});
