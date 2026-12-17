import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const positive = value => Number.isSafeInteger(value) && value > 0;
const hash = /^[0-9a-f]{40}$/;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const roles = ['compose', 'npm', 'catalog'];

function inventory(pages, key) {
  assert(Array.isArray(pages) && pages.length > 0, 'Missing ' + key + ' inventory');
  const total = pages[0]?.total_count;
  assert(Number.isSafeInteger(total) && total >= 0
    && pages.every(p => p?.total_count === total && Array.isArray(p[key])),
    'Incomplete ' + key + ' inventory');
  const entries = pages.flatMap(p => p[key]);
  assert(entries.length === total && entries.every(x => positive(x.id))
    && new Set(entries.map(x => x.id)).size === entries.length,
    'Incomplete or ambiguous ' + key + ' inventory');
  return entries;
}

const github = (path, paginate = false) => JSON.parse(execFileSync('gh', [
  'api', path, ...(paginate ? ['--paginate', '--slurp'] : []),
], { encoding: 'utf8', timeout: 15_000 }));
const checkout = args => execFileSync('git', args, { encoding: 'utf8' }).trim();

function checkedRun(identity, { event, before }, api) {
  const { repository, repositoryId, sha } = identity;
  const base = 'repos/' + repository + '/actions';
  const expectedBranch = event === 'push'
    ? branch => branch === 'main'
    : branch => typeof branch === 'string' && /^gh-readonly-queue\/main\/pr-\d+-[0-9a-f]{40}$/.test(branch) && branch.endsWith('-' + before);
  const matches = run => run.repository?.id === repositoryId
    && run.repository?.full_name === repository && run.head_repository?.id === repositoryId
    && run.head_repository?.full_name === repository && run.head_sha === sha
    && expectedBranch(run.head_branch) && run.event === event
    && run.path === '.github/workflows/ci.yml'
    && positive(run.id) && positive(run.run_number) && positive(run.run_attempt)
    && positive(run.workflow_id);
  const scope = event === 'push' ? 'branch=main&' : '';
  const runs = inventory(api(base + '/workflows/ci.yml/runs?' + scope + 'event=' + event
    + '&head_sha=' + sha + '&per_page=100', true), 'workflow_runs');
  const label = event === 'push' ? 'Latest exact main CI' : 'Latest exact merge queue CI';
  assert(runs.length && runs.every(matches)
    && new Set(runs.map(run => run.run_number)).size === runs.length,
    'No unambiguous ' + label);
  // Do not filter by success: a new failed or in-progress run must not hide behind older success.
  const selected = runs.reduce((latest, run) => run.run_number > latest.run_number ? run : latest);
  const confirm = () => {
    const current = api(base + '/runs/' + selected.id);
    assert(matches(current) && current.id === selected.id && current.workflow_id === selected.workflow_id
      && current.head_branch === selected.head_branch && current.run_number === selected.run_number
      && current.run_attempt === selected.run_attempt && current.status === 'completed' && current.conclusion === 'success',
      label + ' must be successful and unchanged');
  };
  assert(selected.status === 'completed' && selected.conclusion === 'success', label + ' must be successful');
  confirm();

  const artifacts = inventory(api(base + '/runs/' + selected.id + '/artifacts?per_page=100', true), 'artifacts');
  const outputs = { ci_run_id: String(selected.id) };
  const names = roles.map(role => 'lab-icons-' + role + '-' + sha);
  if (event === 'push' && !artifacts.some(artifact => names.includes(artifact.name))) {
    // A deleted full-push archive set must not look like a push that skipped building.
    const jobs = inventory(api(base + '/runs/' + selected.id + '/attempts/'
      + selected.run_attempt + '/jobs?per_page=100', true), 'jobs');
    const finishedAs = (name, result) => {
      const found = jobs.filter(job => job.name === name);
      return found.length === 1 && found[0].conclusion === result;
    };
    // CI passes the reuse branch only if every heavy dependency skipped; use the
    // stable native/security job names rather than the expanded matrix names.
    assert(jobs.every(job => job.run_id === selected.id && job.run_attempt === selected.run_attempt
        && job.head_sha === sha && job.status === 'completed')
      && finishedAs('CI', 'success') && finishedAs('Reuse the exact merge queue result', 'success')
      && finishedAs('Installed Compose icons', 'skipped') && finishedAs('Dependency and source security', 'skipped'),
    'Missing CI artifacts: latest exact main CI did not prove queue reuse');
    confirm();
    return null;
  }
  for (const [index, role] of roles.entries()) {
    const matches = artifacts.filter(artifact => artifact.name === names[index]);
    assert.equal(matches.length, 1, 'Missing or ambiguous CI artifact: ' + role);
    const artifact = matches[0], origin = artifact.workflow_run;
    assert(artifact.expired === false && positive(artifact.size_in_bytes)
      && /^sha256:[0-9a-f]{64}$/.test(artifact.digest ?? '')
      && origin?.id === selected.id && origin.repository_id === repositoryId
      && origin.head_repository_id === repositoryId && origin.head_branch === selected.head_branch
      && origin.head_sha === sha, 'Unavailable or foreign CI artifact: ' + role);
    outputs[role + '_artifact'] = String(artifact.id);
  }
  confirm();
  return outputs;
}

export function resolveQueueQualification(identity, before, { api = github, git = checkout } = {}) {
  const { repository, repositoryId, ref, sha } = identity;
  assert(/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') && positive(repositoryId)
    && ref === 'refs/heads/main' && hash.test(sha ?? '') && hash.test(before ?? ''),
  'Queue reuse requires an exact main transition');
  assert.equal(git(['rev-parse', 'HEAD']), sha, 'Checkout differs from main push');
  assert.equal(git(['show', '-s', '--format=%P', sha]), before, 'Queue base differs from the main parent');
  return checkedRun(identity, { event: 'merge_group', before }, api);
}

export function resolveReleaseSource({ repository, repositoryId, ref, sha }, {
  api = github, git = checkout,
} = {}) {
  assert(/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') && positive(repositoryId)
    && ref === 'refs/heads/main' && hash.test(sha ?? ''), 'Release requires an exact main dispatch');
  assert.equal(git(['rev-parse', 'HEAD']), sha, 'Checkout differs from release source');
  git(['merge-base', '--is-ancestor', sha, 'origin/main']);
  const { version } = JSON.parse(git(['show', sha + ':package.json']));
  assert(typeof version === 'string' && versionPattern.test(version), 'Invalid package version');

  const artifacts = checkedRun({ repository, repositoryId, ref, sha }, { event: 'push' }, api)
    ?? resolveQueueQualification({ repository, repositoryId, ref, sha }, git(['show', '-s', '--format=%P', sha]), { api, git });
  return { sha, version, ...artifacts };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const identity = {
    repository: process.env.GITHUB_REPOSITORY,
    repositoryId: Number(process.env.GITHUB_REPOSITORY_ID),
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
  };
  let outputs;
  if (process.argv[2] === '--queue') {
    try {
      resolveQueueQualification(identity, process.env.BEFORE);
      outputs = { verified: 'true' };
    } catch (error) {
      console.log('Exact queue artifacts unavailable; run ordinary CI:', error.message);
      outputs = { verified: 'false' };
    }
  } else {
    outputs = resolveReleaseSource(identity);
  }
  appendFileSync(process.env.GITHUB_OUTPUT,
    Object.entries(outputs).map(([key, value]) => key + '=' + value + '\n').join(''));
}
