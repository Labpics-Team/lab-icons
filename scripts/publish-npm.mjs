import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const kotlinName = /^[A-Z][A-Za-z0-9]*Symbol\.kt$/;

export function sealNpmArtifact(directory, tested, compose) {
  const bytes = readFileSync(tested.tarball);
  assert.equal(sha256(bytes), tested.tarballSha256, 'Verified tarball changed during qualification');
  const files = compose.map(({ file }) => file);
  assert(files.length && new Set(files).size === files.length && files.every(file => kotlinName.test(file)),
    'Expected distinct authored Compose sources');
  const folder = join(directory, 'compose');
  mkdirSync(directory);
  mkdirSync(folder);
  const authoredCompose = Object.fromEntries(compose.map(({ file, source }) => {
    writeFileSync(join(folder, file), source);
    return [file, sha256(source)];
  }));
  writeFileSync(join(directory, 'package.tgz'), bytes);
  writeFileSync(join(directory, 'source.json'), JSON.stringify({ name: '@labpics/icons', version: tested.packageVersion,
    sourceSha: tested.revision, sha256: tested.tarballSha256, authoredCompose,
    integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') }, null, 2) + '\n');
}

export function readNpmArtifact(directory, version, sourceSha) {
  assert(/^\d+\.\d+\.\d+$/.test(version) && /^[a-f0-9]{40}$/.test(sourceSha), 'Expected release identity is required');
  const root = resolve(directory), tarball = join(root, 'package.tgz');
  assert(lstatSync(tarball).isFile() && lstatSync(join(root, 'source.json')).isFile(), 'Expected regular package artifacts');
  const bytes = readFileSync(tarball), source = JSON.parse(readFileSync(join(root, 'source.json')));
  assert.equal(source.sourceSha, sourceSha, 'CI artifact belongs to another commit');
  assert.equal(source.name, '@labpics/icons');
  assert.equal(source.version, version);
  assert.equal(source.sha256, sha256(bytes), 'CI artifact SHA-256 differs');
  assert.equal(source.integrity, 'sha512-' + createHash('sha512').update(bytes).digest('base64'), 'CI artifact integrity differs');
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', tarball, 'package/package.json'], { windowsHide: true }));
  assert.equal(manifest.name, source.name, 'Packed package name differs');
  assert.equal(manifest.version, version, 'Packed package version differs');
  assert.equal(manifest.repository?.url, 'git+https://github.com/Labpics-Team/lab-icons.git', 'Packed repository differs');
  return { ...source, tarball };
}

/** The candidate that produced the Kotlin inputs is the same one npm will publish. */
export function readAuthoredComposeArtifact(directory, version, sourceSha) {
  const { tarball, authoredCompose } = readNpmArtifact(directory, version, sourceSha);
  const files = Object.keys(authoredCompose ?? {}).sort();
  assert(files.length && files.every(file => kotlinName.test(file)),
    'Expected authored Compose sources from the tested npm package');
  const compose = join(dirname(tarball), 'compose');
  assert.deepEqual(readdirSync(compose).sort(), files, 'Authored Compose sources differ from the CI receipt');
  for (const file of files) {
    const path = join(compose, file);
    assert(lstatSync(path).isFile(), 'Expected a regular Kotlin source file');
    assert.equal(sha256(readFileSync(path)),
      authoredCompose[file], `Authored Compose source differs: ${file}`);
  }
  return compose;
}

export async function publishNpmArtifact(artifact, { readRegistry = async () => {
  const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(artifact.name)}/${artifact.version}`, { signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) return null;
  assert(response.ok, `npm registry returned ${response.status}`);
  return response.json();
}, publish = () => execFileSync('npm', ['publish', artifact.tarball, '--access', 'public', '--provenance', '--ignore-scripts'], {
  stdio: 'inherit', windowsHide: true,
}) } = {}) {
  const verify = published => {
    assert(published, 'Published npm version is absent');
    assert.equal(published.name, artifact.name);
    assert.equal(published.version, artifact.version);
    assert.equal(published.dist?.integrity, artifact.integrity, 'Immutable npm version differs from the tested artifact');
  };
  const previous = await readRegistry();
  if (previous) verify(previous);
  else publish();
  verify(await readRegistry());
  console.log(`npm ${artifact.name}@${artifact.version}: tested tarball integrity confirmed`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, version, sourceSha] = process.argv.slice(2);
  assert.equal(process.env.GITHUB_SHA, sourceSha, 'npm provenance must refer to the tested source commit');
  assert(process.env.ACTIONS_ID_TOKEN_REQUEST_URL, 'npm release requires GitHub Actions OIDC');
  await publishNpmArtifact(readNpmArtifact(directory, version, sourceSha));
}
