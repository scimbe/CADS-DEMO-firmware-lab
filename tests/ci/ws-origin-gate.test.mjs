// The two CI gates against base-image drift (incident 2026-12-05).
//
// Run: node --test tests/ci/ws-origin-gate.test.mjs   (needs node, bash, python3; no docker, no network)
//
//  1. .github/scripts/check-from-pins.sh: every FROM carries tag + digest.
//  2. e2e/ws-origin-probe.py: the header contract of code-server. Here against a
//     stand-in server that behaves like the good and like a changed code-server,
//     so the red case is proven without docker.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const LINT = join(ROOT, '.github/scripts/check-from-pins.sh');
const PROBE = join(ROOT, 'e2e/ws-origin-probe.py');
const D = '@sha256:' + 'a'.repeat(64);

function lint(t, dockerfiles) {
  const dir = mkdtempSync(join(tmpdir(), 'cads-pins-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, body] of Object.entries(dockerfiles)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return spawnSync('bash', [LINT, dir], { encoding: 'utf8' });
}

test('pins: the repository itself is pinned', () => {
  const r = spawnSync('bash', [LINT, ROOT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('pins: :latest, no tag and tag without digest are red', (t) => {
  for (const from of ['codercom/code-server:latest', 'debian', 'debian:stable-slim', 'ghcr.io/x/y:1.2.3', `ghcr.io/x/y${D}`]) {
    const r = lint(t, { Dockerfile: `FROM ${from} AS base\n` });
    assert.equal(r.status, 1, `${from}: ${r.stdout}`);
    assert.match(r.stdout, /UNPINNED Dockerfile:1/);
  }
});

test('pins: a variable in FROM is red, a registry port is not mistaken for a tag', (t) => {
  assert.equal(lint(t, { Dockerfile: 'ARG B=x\nFROM ${B}\n' }).status, 1);
  assert.equal(lint(t, { Dockerfile: `FROM localhost:5000/img${D}\n` }).status, 1);
  assert.equal(lint(t, { Dockerfile: `FROM localhost:5000/img:1.0${D}\n` }).status, 0);
});

test('pins: tag+digest, scratch, own stages and --platform are green; nested Dockerfiles are found', (t) => {
  const r = lint(t, {
    Dockerfile: `FROM --platform=linux/amd64 codercom/code-server:4.146.0${D} AS base\nFROM scratch AS empty\nFROM base AS seed\nfrom seed\n`,
    'a/b/Dockerfile.dev': `FROM debian:stable-slim${D}\n`,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /2 Dockerfile/);
  assert.equal(lint(t, { Dockerfile: `FROM debian:12${D}\n`, 'x/Dockerfile': 'FROM debian:12\n' }).status, 1);
});

// A stand-in for code-server's upgrade handler: `forwarded443` is what the
// reverse proxy has to send for an https Origin to be accepted.
function standIn(accepts) {
  return new Promise((resolve) => {
    const srv = createServer((sock) => {
      sock.once('data', (buf) => {
        const head = buf.toString('latin1');
        const port = (head.match(/^X-Forwarded-Port: (\d+)/im) || [])[1];
        sock.end(accepts(port) ? 'HTTP/1.1 101 Switching Protocols\r\n\r\n' : 'HTTP/1.1 403 Forbidden\r\n\r\n');
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
function probe(srv) {
  return new Promise((resolve) => {
    const p = spawn('python3', [PROBE, `127.0.0.1:${srv.address().port}`]);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', (code) => { srv.close(); resolve({ code, out }); });
  });
}

test('probe: green on the 4.146.0 contract (443 -> 101, 80 -> 403)', async () => {
  const r = await probe(await standIn((p) => p === '443'));
  assert.equal(r.code, 0, r.out);
});

test('probe: red when port 80 is accepted (contract loosened)', async () => {
  const r = await probe(await standIn(() => true));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /FAIL - X-Forwarded-Port 80/);
});

test('probe: red when 443 is refused (the incident, seen from the other side)', async () => {
  const r = await probe(await standIn(() => false));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /FAIL - X-Forwarded-Port 443/);
});

test('probe: red without an answer', async () => {
  const srv = await standIn(() => true);
  const port = srv.address().port;
  srv.close();
  const r = spawnSync('python3', [PROBE, `127.0.0.1:${port}`], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('workflows wire both gates', () => {
  const pins = readFileSync(join(ROOT, '.github/workflows/pins.yml'), 'utf8');
  assert.match(pins, /pull_request:/);
  assert.match(pins, /check-from-pins\.sh/);
  assert.match(pins, /ws-origin-smoke\.sh/);
  const image = readFileSync(join(ROOT, '.github/workflows/image.yml'), 'utf8');
  assert.match(image, /ws-origin-smoke\.sh/);
});
