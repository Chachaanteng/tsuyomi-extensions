// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import test from 'node:test';
import * as esjzone from '../dist/modules/esjzone/index.mjs';
import * as yamibo from '../dist/modules/yamibo/index.mjs';
import { canonicalize, sha256 } from '../tools/repository-format.mjs';
import { SOURCE_POLICY_PATH, validateSourcePolicyAssets } from '../tools/source-policy.mjs';
import { prepareRelease } from '../tools/prepare-release.mjs';
import { parseReleaseBundle } from '../tools/publish-repository.mjs';

const execFile = promisify(execFileCallback);
const root = fileURLToPath(new URL('..', import.meta.url));
const configuration = JSON.parse(await readFile(new URL('../release/sources.json', import.meta.url), 'utf8'));
const source = (name) => configuration.packages.find(({ manifest }) => manifest.id === `org.tsuyomi.${name}`);
const asset = (name) => readFile(new URL(`../src/${name}/assets/source-policy-v1.json`, import.meta.url));
const policyFor = async (name) => JSON.parse(await asset(name));
const nativeManifest = (name) => structuredClone(source(name).manifest);
const policyEntries = (policy) => new Map([[SOURCE_POLICY_PATH, Buffer.from(JSON.stringify(policy))]]);

// Independent exact-request oracle over authenticated DATA and exported real
// builders, not an implementation or proof of the host transport gate. The host
// owner must additionally exercise ordinary-route denial and captured native
// operation custody with these same assets.
const value = (part, captured) => {
  if (part.kind === 'literal') return part.value;
  if (part.kind === 'filterValue') return captured.selectedFilters?.[part.id] ?? part.defaultValue;
  if (part.kind === 'template') return part.parts.map((item) => value(item, captured)).join('');
  const bound = captured[part.name];
  if (part.type === 'positiveInteger') {
    assert(Number.isSafeInteger(bound) && bound >= 1 && bound <= 1000000000);
  } else assert.equal(typeof bound, 'string');
  assert.notEqual(String(bound).trim(), '');
  return String(bound);
};
const uri = (rule, captured) => {
  const path = rule.path.map((part) => encodeURIComponent(value(part, captured))).join('/');
  const query = rule.query.map((field) => [field.name, value(field.value, captured)]);
  return `${rule.origin}/${path}${query.length ? `?${new URLSearchParams(query)}` : ''}`;
};
const expected = (rule, captured) => ({
  url: uri(rule, captured), method: rule.method, body: rule.body,
  queryEncoding: rule.queryEncoding,
  headers: rule.accept ? [['accept', rule.accept]] : [], decode: rule.decode,
  cache: rule.cache, referrer: rule.referrer === null ? null : uri(rule.referrer, captured),
});
const actual = (network) => ({
  url: `${network.url}${network.query?.length ? `?${new URLSearchParams(network.query.map(({ name, value }) => [name, value]))}` : ''}`,
  method: network.method, body: network.body ?? null,
  queryEncoding: network.queryEncoding ?? 'utf-8',
  headers: Object.entries(network.headers).map(([name, value]) => [name.toLowerCase(), value]),
  decode: network.decode, cache: network.cache,
  referrer: network.referrerUrl ?? null,
});
const filterParts = (part) => part.kind === 'template' ? part.parts.flatMap(filterParts) : [part];
const matchingRoutes = (policy, operation, captured, network) => {
  try {
    return (policy.nativeReads?.routes ?? []).filter((route) => {
      if (route.operation !== operation || route.filters.some((filter) =>
        (captured.selectedFilters?.[filter.id] ?? filter.defaultValue) !== filter.value)) return false;
      if (route.searchKinds && (!route.searchKinds.includes(captured.searchKind) || route.searchValue !== captured.searchValue)) return false;
      if (route.operation === 'chapter.read') return false; // Exact normalized membership is exercised separately below.
      const filterIds = new Set([...route.read.path, ...route.read.query.map((field) => field.value)]
        .flatMap(filterParts).filter((part) => part.kind === 'filterValue').map((part) => part.id));
      for (const constraint of route.filters) filterIds.add(constraint.id);
      if (Object.keys(captured.selectedFilters ?? {}).some((id) => !filterIds.has(id))) return false;
      return isDeepStrictEqual(expected(route.read, captured), actual(network));
    });
  } catch { return []; }
};
const home = (board = '49', type = 'all', cursor = null) => ({schemaVersion: 2, sourceId: 'org.tsuyomi.yamibo', requestId: 'home-policy', selectedFilters: { board, type }, cursor});
const forum = (page = 1) => ({schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'forum-policy', remoteBookId: '86420', threadId: '86420', target: { kind: 'physicalPage', page }, resolvedPhysicalPage: null});

const storedEntries = (archive) => {
  const entries = new Map();
  let offset = 0;
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(archive.readUInt16LE(offset + 8), 0);
    const size = archive.readUInt32LE(offset + 22), names = archive.readUInt16LE(offset + 26), extras = archive.readUInt16LE(offset + 28);
    const content = offset + 30 + names + extras;
    entries.set(archive.subarray(offset + 30, offset + 30 + names).toString('utf8'), archive.subarray(content, content + size));
    offset = content + size;
  }
  return entries;
};


test('revision2 keeps source-owned reads and removes native website token/profile parsing', async () => {
  for (const name of ['esjzone', 'yamibo']) {
    const policy = await policyFor(name); const manifest = nativeManifest(name);
    assert.deepEqual(validateSourcePolicyAssets(manifest, policyEntries(policy)), policy);
    assert.equal(policy.revision, 2);
    assert.equal(typeof ({ esjzone, yamibo })[name].buildFavoriteMutationV1, 'function');
    for (const action of ['add', 'remove']) {
      assert.deepEqual(Object.keys(policy.favorites[action].mutate).sort(), ['method', 'origin']);
      assert.deepEqual(Object.keys(policy.favorites[action].preflight).sort(), ['nonMutating', 'request']);
      assert.equal(policy.favorites[action].maxMutations, 1);
    }
    for (const mutate of [
      (value) => { delete value.revision; },
      (value) => { value.revision = 1; },
      (value) => { value.account.read.publicResponseView = { version: 1, profile: 'discuz-mobile' }; },
      (value) => { value.favorites.add.preflight.response = { slots: [] }; },
      (value) => { value.favorites.add.mutate.path = []; },
      (value) => { value.favorites.remove.maxMutations = 2; },
      (value) => { value.home.observedBoardTypes = []; },
      (value) => { value.favorites.add.preflight.request.headers = [{ name: 'Authorization', slot: 'token' }]; },
      (value) => { value.favorites.add.identity = { profile: 'discuz-mobile', field: 'member_uid' }; },
    ]) { const changed = structuredClone(policy); mutate(changed); assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(changed))); }
    for (const minimum of ['1.3.0', '1.4.0-alpha']) assert.throws(() => validateSourcePolicyAssets(
      { ...manifest, hostApi: { ...manifest.hostApi, minInclusive: minimum } }, policyEntries(policy)), /requires Host API/);
    const owner = structuredClone(policy); owner.sourceId = 'org.tsuyomi.other';
    assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(owner)), /sourceId/);
    const origin = structuredClone(policy); origin.favorites.add.mutate.origin = 'https://foreign.example';
    assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(origin)), /origin/);
    assert.throws(() => validateSourcePolicyAssets(manifest, new Map([['Assets/source-policy-v1.json', Buffer.from('{}')]])), /alias/);
  }
});

test('forum packaging negotiates V3 only at Host API 1.6 and preserves declared V1/V2 compatibility', async () => {
  const manifest = nativeManifest('yamibo'); const original = await policyFor('yamibo');
  for (const [pageVersion, maxCandidates, valid] of [
    [1, 256, true], [1, 257, false], [2, 257, true], [2, 4096, true], [2, 4097, false],
    [3, 1, true], [3, 256, true], [3, 4096, true], [3, 4097, false], [4, 256, false],
  ]) {
    const policy = structuredClone(original); policy.forum.pageVersion = pageVersion; policy.forum.limits.maxCandidates = maxCandidates;
    if (valid) assert.deepEqual(validateSourcePolicyAssets(manifest, policyEntries(policy)), policy);
    else assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(policy)), /pinned source-policy/);
  }
  for (const maxCandidates of [1, 256, 4096]) {
    const policy = structuredClone(original); policy.forum.limits.maxCandidates = maxCandidates;
    for (const minimum of ['1.4.0', '1.5.0', '1.5.99', '1.6.0-alpha']) {
      const older = { ...manifest, hostApi: { ...manifest.hostApi, minInclusive: minimum } };
      assert.throws(() => validateSourcePolicyAssets(older, policyEntries(policy)), /pageVersion 3 requires Host API minInclusive >= 1\.6\.0/);
    }
    for (const minimum of ['1.6.0', '1.6.1-alpha', '1.7.0']) {
      const compatible = { ...manifest, hostApi: { ...manifest.hostApi, minInclusive: minimum } };
      assert.deepEqual(validateSourcePolicyAssets(compatible, policyEntries(policy)), policy);
    }
  }
  const v2 = structuredClone(original); v2.forum.pageVersion = 2;
  for (const minimum of ['1.4.0', '1.4.99', '1.5.0-alpha']) {
    const older = { ...manifest, hostApi: { ...manifest.hostApi, minInclusive: minimum } };
    assert.throws(() => validateSourcePolicyAssets(older, policyEntries(v2)), /requires pageVersion 2 or 3 and Host API minInclusive >= 1\.5\.0/);
  }
  for (const minimum of ['1.4.0', '1.5.0', '1.6.0', '1.7.0']) {
    const compatible = { ...manifest, hostApi: { ...manifest.hostApi, minInclusive: minimum } };
    for (const pageVersion of [1, 2]) {
      const smaller = structuredClone(original); smaller.forum.pageVersion = pageVersion; smaller.forum.limits.maxCandidates = 256;
      assert.deepEqual(validateSourcePolicyAssets(compatible, policyEntries(smaller)), smaller);
    }
    if (minimum !== '1.4.0') assert.deepEqual(validateSourcePolicyAssets(compatible, policyEntries(v2)), v2);
  }
  const absent = structuredClone(original); delete absent.forum.pageVersion;
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(absent)), /pageVersion/);
});

test('chapter policy declares only used transport semantics, not site-family inverse templates', async () => {
  for (const name of ['esjzone', 'yamibo']) {
    const policy = await policyFor(name);
    const chapters = policy.nativeReads.routes.filter(({ operation }) => operation === 'chapter.read');
    assert.ok(chapters.length);
    for (const { read, filters, ...route } of chapters) {
      assert.deepEqual(route, { operation: 'chapter.read' }); assert.deepEqual(filters, []);
      assert.deepEqual(Object.keys(read).sort(), ['cache', 'decode', 'method', 'origin']);
      assert.ok(source(name).manifest.capabilities.network.origins.includes(read.origin));
      const obsolete = structuredClone(policy); obsolete.nativeReads.routes.find(({ operation }) => operation === 'chapter.read').directoryChapter = { version: 1, family: 'wenku8' };
      assert.throws(() => validateSourcePolicyAssets(nativeManifest(name), policyEntries(obsolete)));
    }
  }
  const request = home('55', '7'); // No default-page or observedBoardTypes bootstrap.
  assert.equal(yamibo.buildHomeRequestV2(request).method, 'GET');
});

test('policy JSON bytes are bounded and duplicate keys never select a different revision', async () => {
  const manifest = nativeManifest('yamibo'); const bytes = await asset('yamibo');
  const duplicate = JSON.stringify(JSON.parse(bytes)).replace('"revision":2', '"revision":1,"revision":2');
  assert.throws(() => validateSourcePolicyAssets(manifest, new Map([[SOURCE_POLICY_PATH, Buffer.from(duplicate)]])), /duplicate key "revision"/);
  assert.throws(() => validateSourcePolicyAssets(manifest, new Map([[SOURCE_POLICY_PATH, Buffer.alloc(256 * 1024 + 1, 32)]])), /exceeds 262144 UTF-8 bytes/);
  assert.throws(() => validateSourcePolicyAssets(manifest, new Map([[SOURCE_POLICY_PATH, Buffer.from([0xc3, 0x28])]])), /malformed UTF-8/);
  assert.deepEqual(validateSourcePolicyAssets(manifest, new Map([[SOURCE_POLICY_PATH, bytes]])), JSON.parse(bytes));
});
test('fixed SDK-owned read URLs feed real account/list parsers without manufacturing write identity', async () => {
  const policy = await policyFor('esjzone');
  const request = { schemaVersion: 1, sourceId: policy.sourceId, requestId: 'fresh-account-policy' };
  const accountHtml = await readFile(new URL('./fixtures/esjzone-projection-account.html', import.meta.url), 'utf8');
  const status = esjzone.parseAccountV1(accountHtml, uri(policy.account.read, {}), request);
  assert.equal(status.state, 'authenticated'); assert.equal(status.account.id, null);
  const historyHtml = await readFile(new URL('./fixtures/esjzone-projection-history.html', import.meta.url), 'utf8');
  const history = esjzone.parseReadHistoryPageV1(historyHtml, uri(policy.history.read, {}), { ...request, requestId: 'fresh-history-policy', cursor: null });
  assert.equal(history.complete, true); assert.equal(history.accountId, null);
  assert.notEqual(history.requestId, status.requestId);
  const favoritesHtml = await readFile(new URL('./fixtures/esjzone-projection-favorites.html', import.meta.url), 'utf8');
  const favorites = esjzone.parseFavoritesPageV1(favoritesHtml, uri(policy.favorites.read, { page: 1 }), { ...request, requestId: 'fresh-favorites-policy', cursor: null });
  assert.equal(favorites.topology, 'flat'); assert.equal(favorites.accountId, null);
  assert.notEqual(favorites.requestId, status.requestId);
  const state = esjzone.parseFavoriteStateV1(favoritesHtml, uri(policy.favorites.read, { page: 1 }), { ...request, requestId: 'no-write-proof', bookId: '24680', accountId: 'invented' });
  assert.equal(state.kind, 'error'); assert.equal(state.code, 'malformed');

  const yami = await policyFor('yamibo');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/yamibo-projections.json', import.meta.url), 'utf8'));
  const account = yamibo.parseAccountV1(JSON.stringify(fixture.account), uri(yami.account.read, {}), { schemaVersion: 1, sourceId: yami.sourceId, requestId: 'separate-yamibo-account' });
  assert.equal(account.state, 'authenticated'); assert.equal(account.account.id, '2468');
  const list = yamibo.parseFavoritesPageV1(JSON.stringify(fixture.favorites), uri(yami.favorites.read, { page: 1 }), { schemaVersion: 1, sourceId: yami.sourceId, requestId: 'separate-yamibo-favorites', cursor: null });
  assert.equal(list.complete, true); assert.equal(list.accountId, account.account.id);
  assert.notEqual(list.requestId, account.requestId);
  assert.deepEqual(yami.favorites.add.stateRead, yami.favorites.read); assert.deepEqual(yami.favorites.remove.verifyRead, yami.favorites.read);
});

test('Yamibo exact native route data matches maintained builders and host-captured traversal', async () => {
  const policy = await policyFor('yamibo');
  for (const board of ['49', '55', '60']) {
    for (const page of [1, 2, 10]) {
      const request = home(board, 'all', page === 1 ? null : `ym1:home:${encodeURIComponent(`${board}/all`)}:${page}`);
      const network = yamibo.buildHomeRequestV2(request);
      assert.equal(matchingRoutes(policy, 'home.read', { page, selectedFilters: request.selectedFilters }, network).length, 1);
    }
  }
  const board = JSON.parse(await readFile(new URL('./fixtures/yamibo-projections.json', import.meta.url), 'utf8')).board49;
  yamibo.parseHomeV2(JSON.stringify(board), 'https://bbs.yamibo.com/api/mobile/index.php?module=forumdisplay&fid=49&page=1&version=4', home());
  const filtered = home('49', '7');
  assert.equal(matchingRoutes(policy, 'home.read', { page: 1, selectedFilters: filtered.selectedFilters }, yamibo.buildHomeRequestV2(filtered)).length, 1);
  for (const bookId of ['86420', '12345']) {
    for (const [operation, builder] of [['detail.read', yamibo.buildDetailRequest], ['directory.read', yamibo.buildDirectoryRequest]]) {
      assert.equal(matchingRoutes(policy, operation, { bookId }, builder(bookId)).length, 1);
      assert.equal(matchingRoutes(policy, operation, { bookId }, { ...builder(bookId), cache: 'default' }).length, 0);
    }

    for (const kind of ['bookId', 'bookUrl']) {
      const direct = yamibo.buildSearchRequestV1({ schemaVersion: 1, sourceId: policy.sourceId, requestId: 'yamibo-direct-policy', kind, value: kind === 'bookId' ? bookId : `https://bbs.yamibo.com/thread-${bookId}-1-1.html`, authorId: null, filters: {}, cursor: null });
      assert.equal(matchingRoutes(policy, 'detail.read', { bookId }, direct).length, 1);
      assert.equal(matchingRoutes(policy, 'detail.read', { bookId: '999' }, direct).length, 0);
    }
  }
  const request = forum(2);
  assert.equal(matchingRoutes(policy, 'forum.page', { threadId: request.threadId, page: 2 }, yamibo.buildForumPageRequestV1(request)).length, 1);
  const unresolved = { ...forum(), target: { kind: 'post', pid: '9004' } };
  const findpost = yamibo.buildForumPageRequestV1(unresolved);
  assert.equal(matchingRoutes(policy, 'forum.resolve', { threadId: unresolved.threadId, pid: '9004' }, findpost).length, 1);
  const shell = '<html><head><meta http-equiv="refresh" content="0;url=/forum.php?mod=viewthread&amp;tid=86420&amp;page=2&amp;pid=9004#pid9004"></head><body>Controlled shell</body></html>';
  const resolution = yamibo.parseForumPostResolutionV1(shell, actual(findpost).url, unresolved);
  assert.equal(resolution.physicalPage, 2);
  const resolved = { ...unresolved, requestId: 'forum-policy-resolved', resolvedPhysicalPage: resolution.physicalPage };
  assert.equal(matchingRoutes(policy, 'forum.page', { threadId: resolved.threadId, page: resolution.physicalPage }, yamibo.buildForumPageRequestV1(resolved)).length, 1);
  assert.deepEqual(policy.nativeReads.routes.find(({ operation }) => operation === 'forum.resolve').read.redirects, [], 'unknown HTTP physical-page redirects are NOT granted');
  const author = { schemaVersion: 1, sourceId: policy.sourceId, requestId: 'yamibo-author-policy', kind: 'author', value: 'Fixture Author', authorId: '2468', filters: {}, cursor: null };
  const authorNetwork = yamibo.buildSearchRequestV1(author);
  assert.equal(matchingRoutes(policy, 'search.author', { authorId: '2468', page: 1 }, authorNetwork).length, 1);
  assert.equal(matchingRoutes(policy, 'search.author', { authorId: '9753', page: 1 }, authorNetwork).length, 0);
  assert.equal(matchingRoutes(policy, 'search.author', { authorId: '2468', page: 2 }, authorNetwork).length, 0);
  for (const patch of [{ method: 'POST' }, { headers: { Accept: 'application/json' } }, { referrerUrl: null }, { decode: 'utf-8' }]) {
    assert.equal(matchingRoutes(policy, 'search.author', { authorId: '2468', page: 1 }, { ...authorNetwork, ...patch }).length, 0);
  }
  assert.deepEqual(policy.nativeReads.routes.find(({ operation }) => operation === 'search.author').filters, []);
});

test('owner-filtered boundary routes bind captured thread owner and owner-page without a physical-page bypass', async () => {
  const policy = await policyFor('yamibo');
  const input = { schemaVersion: 1, sourceId: policy.sourceId, requestId: 'boundary-policy', remoteBookId: '86420', threadId: '86420', ownerId: '2468', ownerPage: 2 };
  const captured = { threadId: input.threadId, ownerId: input.ownerId, page: input.ownerPage };
  const built = yamibo.buildForumBoundaryRequestV1(input);
  assert.equal(matchingRoutes(policy, 'forum.boundary', captured, built).length, 1);
  for (const changed of [{ ownerId: '2469' }, { threadId: '86421' }, { page: 3 }]) {
    assert.equal(matchingRoutes(policy, 'forum.boundary', { ...captured, ...changed }, built).length, 0);
  }
  assert.equal(matchingRoutes(policy, 'forum.boundary', captured, { ...built, url: built.url + '&extra=1' }).length, 0);
  assert.equal(matchingRoutes(policy, 'forum.page', captured, built).length, 0);
});

test('native policy matching rejects alternate methods, changed binding, codec, Accept and undeclared routes', async () => {
  const policy = await policyFor('yamibo');
  const request = home(); const network = yamibo.buildHomeRequestV2(request);
  const captured = { page: 1, selectedFilters: request.selectedFilters };
  for (const patch of [
    { method: 'POST' }, { method: 'HEAD' }, { decode: 'utf-8' }, { body: 'write=1' },
    { queryEncoding: 'gb18030' }, { queryEncoding: 'big5-hkscs' },
    { headers: {} }, { headers: { Accept: 'text/html' } }, { headers: { Accept: 'application/json', Authorization: 'Bearer invented' } },
    { headers: { Accept: 'application/json', accept: 'application/json' } },
    { url: 'https://bbs.yamibo.com/' }, { referrerUrl: 'https://bbs.yamibo.com/?alias=1' },
    { query: [...network.query, { name: 'extra', value: '1' }] },
    { query: network.query.map((field) => field.name === 'version' ? { ...field, value: '2' } : field) },
    { query: [...network.query].reverse() },
  ]) assert.equal(matchingRoutes(policy, 'home.read', captured, { ...network, ...patch }).length, 0);
  for (const wrong of [
    { ...captured, page: 2 }, { ...captured, page: 0 }, { ...captured, page: 1000000001 },
    { ...captured, selectedFilters: { board: '55', type: 'all' } },
    { ...captured, selectedFilters: { board: '49', type: '7' } },
    { ...captured, selectedFilters: { ...request.selectedFilters, injected: '1' } },
  ]) assert.equal(matchingRoutes(policy, 'home.read', wrong, network).length, 0);
  for (const operation of ['ordinary', 'favorites.add', 'favorites.remove', 'account.read', 'history.read']) {
    assert.equal(matchingRoutes(policy, operation, captured, network).length, 0);
  }
  assert.equal(matchingRoutes(policy, 'detail.read', { bookId: '999' }, yamibo.buildDetailRequest('86420')).length, 0);
  assert.equal(matchingRoutes(policy, 'forum.resolve', { threadId: '86420', pid: '9005' }, yamibo.buildForumPageRequestV1({ ...forum(), target: { kind: 'post', pid: '9004' } })).length, 0);
});

test('packaging admission rejects missing identity, foreign egress, aliases and speculative writes', async () => {
  for (const name of ['esjzone', 'yamibo']) {
    const policy = await policyFor(name); const manifest = nativeManifest(name);
    assert.throws(() => validateSourcePolicyAssets(manifest, new Map()), /requires/);
    for (const mutate of [
      (value) => { value.account = null; },
      (value) => { value.account.read.origin = 'https://foreign.example'; },
      (value) => { value.favorites.add.preflight.request.referrer.origin = 'https://foreign.example'; },
      (value) => { value.favorites.add.preflight.nonMutating = false; },
      (value) => { value.favorites.add.mutate.method = 'DELETE'; },
      (value) => { value.favorites.move = structuredClone(value.favorites.add); },
      (value) => { value.favorites.remove.maxMutations = 0; },
      (value) => { value.account.read.body = { encoding: 'urlencoded-utf8', fields: [{ name: 'action', value: { kind: 'literal', value: 'read' } }] }; },
    ]) {
      const changed = structuredClone(policy); mutate(changed);
      assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(changed)));
    }
    for (const mutate of [
      (value) => { value.capabilities.remoteLibrary.read = true; },
      (value) => { value.capabilities.remoteLibrary.writeOperations = ['add']; },
      (value) => { value.capabilities.home.enabled = false; },
    ]) {
      const changed = structuredClone(manifest); mutate(changed);
      assert.throws(() => validateSourcePolicyAssets(changed, policyEntries(policy)));
    }
    assert.throws(() => validateSourcePolicyAssets(manifest, new Map([
      [SOURCE_POLICY_PATH, Buffer.from(JSON.stringify(policy))], ['Assets/source-policy-v1.json', Buffer.from('{}')],
    ])), /alias/);
  }
});

test('policy admission preserves strict native-object uniqueness and rejects prototype fields', async () => {
  const policy = await policyFor('yamibo'); const manifest = nativeManifest('yamibo');
  assert.deepEqual(validateSourcePolicyAssets(manifest, policyEntries(policy)), policy);
  for (const collection of ['recognizedBookUrls', 'nativeReads']) {
    const duplicate = structuredClone(policy);
    duplicate[collection].routes.push(structuredClone(duplicate[collection].routes[0]));
    assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(duplicate)), /duplicate items|duplicate native route/);
  }
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const hostile = structuredClone(policy);
    Object.defineProperty(hostile.nativeReads.routes[0], key, {
      value: { polluted: true }, enumerable: true,
    });
    assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(hostile)), /violates pinned/);
    assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
  }
});

test('signed and local-unsigned packages retain exact source-owned policy bytes in integrity', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tsuyomi-source-policy-package-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = generateKeyPairSync('ed25519').privateKey;
  const keyPath = join(directory, 'publisher.pem'); await writeFile(keyPath, key.export({ type: 'pkcs8', format: 'pem' }));
  for (const name of ['esjzone', 'yamibo']) {
    const original = await asset(name);
    const policyPath = join(directory, `${name}-policy.json`); await writeFile(policyPath, original);
    const entryPath = join(root, `dist/modules/${name}/index.mjs`);
    for (const unsigned of [false, true]) {
      const manifest = nativeManifest(name);
      if (unsigned) { manifest.manifestVersion = 2; manifest.signing = { algorithm: 'none' }; }
      const manifestPath = join(directory, `${name}-manifest-${unsigned}.json`); await writeFile(manifestPath, JSON.stringify(manifest));
      const output = join(directory, `${name}-${unsigned ? 'unsigned' : 'signed'}.hxp`);
      await execFile(process.execPath, [join(root, 'tools/package-hxp.mjs'), '--manifest', manifestPath,
        ...(unsigned ? ['--unsigned-local'] : ['--private-key', keyPath]),
        '--file', `index.mjs=${entryPath}`, '--file', `${SOURCE_POLICY_PATH}=${policyPath}`, '--file', `assets/icon.svg=${join(root, `src/${name}/assets/icon.svg`)}`, '--output', output], { cwd: root });
      const entries = storedEntries(await readFile(output));
      assert.deepEqual(entries.get(SOURCE_POLICY_PATH), original);
      const completed = JSON.parse(entries.get('manifest.json'));
      assert.equal(completed.integrity.files[SOURCE_POLICY_PATH], sha256(original));
      assert.notEqual(completed.integrity.files[SOURCE_POLICY_PATH], sha256(Buffer.concat([original, Buffer.from(' ')])));
      assert.equal(completed.integrity.contentDigest, sha256(Buffer.from(canonicalize(completed.integrity.files))));
      if (unsigned) assert.equal(entries.has('signature.ed25519'), false);
      else {
        const signedPayload = (value) => Buffer.concat([Buffer.from('tsuyomi-hxp-v1\0', 'ascii'), Buffer.from(canonicalize(value)), Buffer.from([0]), Buffer.from(value.integrity.contentDigest, 'ascii')]);
        assert.equal(verify(null, signedPayload(completed), createPublicKey(key), entries.get('signature.ed25519')), true);
        const tampered = structuredClone(completed); tampered.integrity.files[SOURCE_POLICY_PATH] = '0'.repeat(64);
        assert.equal(verify(null, signedPayload(tampered), createPublicKey(key), entries.get('signature.ed25519')), false);
      }
      assert.deepEqual(validateSourcePolicyAssets(completed, entries), JSON.parse(original));
    }
  }
});

test('release preparation and protected publisher preserve exact policy asset without changing Wenku8', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tsuyomi-source-policy-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'release-input.json');
  await prepareRelease({ root, revision: '0123456789abcdef0123456789abcdef01234567', output });
  const bytes = await readFile(output); const prepared = JSON.parse(bytes); const published = parseReleaseBundle(bytes);
  for (const candidate of prepared.packages) {
    const declared = source(candidate.manifest.id.split('.').at(-1));
    assert.deepEqual(candidate.manifest, declared.manifest);
    if (Object.hasOwn(declared.files, SOURCE_POLICY_PATH)) {
      const original = await readFile(join(root, declared.files[SOURCE_POLICY_PATH]));
      assert.deepEqual(Buffer.from(candidate.files[SOURCE_POLICY_PATH], 'base64'), original);
      const accepted = published.packages.find(({ id }) => id === candidate.manifest.id);
      assert.deepEqual(accepted.files.find(({ archivePath }) => archivePath === SOURCE_POLICY_PATH).bytes, original);
    }
  }
  const wenku = prepared.packages.find(({ manifest }) => manifest.id === 'org.tsuyomi.wenku8');
  assert.deepEqual(Object.keys(wenku.files).sort(), ['assets/icon.svg', 'index.mjs']);
  assert.deepEqual(wenku.manifest.capabilities.remoteLibrary.writeOperations, ['add', 'remove', 'move']);
});

test('ESJ exact Home templates bind four categories, eight sorts and fifteen once-encoded tag mappings', async () => {
  const policy = await policyFor('esjzone');
  const request = (selectedFilters = {}, cursor = null) => ({ schemaVersion: 2, sourceId: policy.sourceId, requestId: 'esj-home-policy', selectedFilters, cursor });
  assert.equal(matchingRoutes(policy, 'home.read', { page: 1, selectedFilters: {} }, esjzone.buildHomeRequestV2(request())).length, 1);
  const tags = ['異世界', '轉生', '奇幻', '冒險', '戀愛', '魔法', '日輕', '原創', 'R15', 'R18', '百合', 'TS', '戰鬥', '校園', '喜劇'];
  assert.equal(policy.nativeReads.routes.filter(({ operation }) => operation === 'home.read').length, 16);
  for (const category of ['0', '1', '2', '3']) for (const sort of ['1', '2', '3', '4', '5', '6', '7', '8']) for (const index of [-1, ...tags.keys()]) for (const page of [1, 2, 10]) {
    const tag = index < 0 ? 'all' : `tag-${index}`;
    const input = request({ category, sort, tag }, page === 1 ? null : `home2:${category}:${sort}:${tag}:${page}`);
    const network = esjzone.buildHomeRequestV2(input);
    const path = index < 0 ? `list-${category}${sort}` : `tags-${category}${sort}/${encodeURIComponent(tags[index])}`;
    assert.equal(network.url, `https://www.esjzone.one/${path}/${page}.html`);
    const captured = { page, selectedFilters: input.selectedFilters };
    assert.equal(matchingRoutes(policy, 'home.read', captured, network).length, 1);
    for (const wrong of [
      { ...captured, page: page + 1 },
      { ...captured, selectedFilters: { ...input.selectedFilters, category: String((Number(category) + 1) % 4) } },
      { ...captured, selectedFilters: { ...input.selectedFilters, sort: String(Number(sort) % 8 + 1) } },
      { ...captured, selectedFilters: { ...input.selectedFilters, tag: index < 0 ? 'tag-0' : 'all' } },
      { ...captured, selectedFilters: { ...input.selectedFilters, injected: '1' } },
    ]) assert.equal(matchingRoutes(policy, 'home.read', wrong, network).length, 0);
    assert.equal(matchingRoutes(policy, 'ordinary', captured, network).length, 0);
  }
});

test('ESJ decorated content routes consume exact book/chapter inputs and preserve direct #66 lookup shape', async () => {
  const policy = await policyFor('esjzone');
  for (const bookId of ['24680', '13579']) {
    for (const [operation, builder] of [['detail.read', esjzone.buildDetailRequest], ['directory.read', esjzone.buildDirectoryRequest], ['update.check', esjzone.buildUpdateCheckV2Request]]) {
      const network = builder(bookId);
      assert.equal(matchingRoutes(policy, operation, { bookId }, network).length, 1);
      assert.equal(matchingRoutes(policy, operation, { bookId: '999' }, network).length, 0);
      assert.equal(matchingRoutes(policy, operation, { bookId }, { ...network, method: 'POST' }).length, 0);
      assert.equal(matchingRoutes(policy, operation, { bookId }, { ...network, cache: 'default' }).length, 0);
    }
    for (const kind of ['bookId', 'bookUrl']) {
      const direct = esjzone.buildSearchRequestV1({ schemaVersion: 1, sourceId: policy.sourceId, requestId: 'esj-direct-policy', kind, value: kind === 'bookId' ? bookId : `https://www.esjzone.one/detail/${bookId}.html`, authorId: null, filters: {}, cursor: null });
      assert.equal(matchingRoutes(policy, 'detail.read', { bookId }, direct).length, 1);
      assert.equal(matchingRoutes(policy, 'ordinary', { bookId }, direct).length, 0);
    }
  }
  assert.deepEqual(policy.recognizedBookUrls.routes, [{ origin: 'https://www.esjzone.one', path: [{ kind: 'literal', value: 'detail' }, { kind: 'bookId', prefix: '', suffix: '.html' }], query: [] }]);
});

test('ESJ TAG search overlaps only its exact category-bound Home-tag observation', async () => {
  const policy = await policyFor('esjzone');
  const tags = ['異世界', '轉生', '奇幻', '冒險', '戀愛', '魔法', '日輕', '原創', 'R15', 'R18', '百合', 'TS', '戰鬥', '校園', '喜劇'];
  for (const category of ['0', '1', '2', '3']) for (const [index, name] of tags.entries()) {
    const search = { schemaVersion: 1, sourceId: policy.sourceId, requestId: 'exact-tag-search-policy', kind: 'tag', value: name, authorId: null, filters: { category, sort: '8' }, cursor: null };
    const network = esjzone.buildSearchRequestV1(search);
    const captured = { page: 1, selectedFilters: { category, sort: '8', tag: `tag-${index}` } };
    assert.equal(matchingRoutes(policy, 'home.read', captured, network).length, 1);
    for (const searchKind of ['keyword', 'tag']) {
      assert.equal(matchingRoutes(policy, 'search.read', { page: 1, searchKind, searchValue: name, selectedFilters: search.filters }, network).length, 1);
    }
    assert.equal(matchingRoutes(policy, 'ordinary', captured, network).length, 0);
    assert.equal(matchingRoutes(policy, 'home.read', { ...captured, selectedFilters: { ...captured.selectedFilters, tag: 'all' } }, network).length, 0);
    const wrongCategory = { ...captured, selectedFilters: { ...captured.selectedFilters, category: String((Number(category) + 1) % 4) } };
    assert.equal(matchingRoutes(policy, 'home.read', wrongCategory, network).length, 0);
    assert.equal(matchingRoutes(policy, 'search.read', { ...wrongCategory, searchKind: 'tag', searchValue: name, selectedFilters: { category: wrongCategory.selectedFilters.category, sort: '8' } }, network).length, 0);
  }
  // This is exact producer/policy overlap evidence. SDK-owned search context,
  // not this oracle or JavaScript, must carry query/filter/page custody.
});

test('ESJ finite native search binds keyword/TAG collision value, filters and admitted traversal ordinal', async () => {
  const policy = await policyFor('esjzone');
  for (const category of ['0', '1', '2', '3']) for (const kind of ['keyword', 'tag']) for (const sort of ['1', '2', '3', '4', '5', '6', '7', '8']) {
    const request = { schemaVersion: 1, sourceId: policy.sourceId, requestId: 'native-search-policy', kind, value: ' 異世界 ', authorId: null, filters: { category, sort }, cursor: null };
    const network = esjzone.buildSearchRequestV1(request);
    const captured = { searchKind: kind, searchValue: request.value.trim(), selectedFilters: request.filters, page: 1 };
    assert.equal(matchingRoutes(policy, 'search.read', captured, network).length, 1);
    assert.equal(matchingRoutes(policy, 'ordinary', captured, network).length, 0);
    for (const wrong of [
      { ...captured, searchKind: 'bookUrl' }, { ...captured, searchValue: '其他' }, { ...captured, searchValue: request.value },
      { ...captured, page: 2 }, { ...captured, selectedFilters: { ...captured.selectedFilters, injected: '1' } },
      { ...captured, selectedFilters: { ...captured.selectedFilters, category: String((Number(category) + 1) % 4) } },
      { ...captured, selectedFilters: { ...captured.selectedFilters, sort: String(Number(sort) % 8 + 1) } },
    ]) assert.equal(matchingRoutes(policy, 'search.read', wrong, network).length, 0);
  }
  const request = { schemaVersion: 1, sourceId: policy.sourceId, requestId: 'search-first-policy', kind: 'keyword', value: '異世界', authorId: null, filters: {}, cursor: null };
  const firstNetwork = esjzone.buildSearchRequestV1(request);
  const html = (await readFile(new URL('../fixtures/esjzone/search.html', import.meta.url), 'utf8')).replaceAll(encodeURIComponent('航线'), encodeURIComponent(request.value));
  const page = esjzone.parseSearchStepV1(html, firstNetwork.url, request, 0).page;
  assert.match(page.nextCursor, /^v1:[a-f0-9]{1,8}:2:-$/);
  const nextRequest = { ...request, requestId: 'search-next-policy', cursor: page.nextCursor };
  const continued = esjzone.buildSearchRequestV1(nextRequest);
  const captured = { searchKind: request.kind, searchValue: request.value, selectedFilters: {}, page: 2 };
  assert.equal(matchingRoutes(policy, 'search.read', captured, continued).length, 1);
  assert.equal(matchingRoutes(policy, 'search.read', { ...captured, page: 1 }, continued).length, 0);
  assert.deepEqual(esjzone.buildSearchRequestV1({ ...nextRequest, value: '其他' }), { kind: 'error', code: 'cursor-expired' });
  assert.deepEqual(esjzone.buildSearchRequestV1({ ...nextRequest, filters: { sort: '8' } }), { kind: 'error', code: 'cursor-expired' });
  assert.deepEqual(esjzone.buildSearchRequestV1({ ...nextRequest, filters: { category: '0' } }), { kind: 'error', code: 'cursor-expired' });
  const ordinary = esjzone.buildSearchRequestV1({ ...request, value: ' A/航线? ', cursor: null });
  assert.equal(ordinary.url, 'https://www.esjzone.one/tags-21/A%2F%E8%88%AA%E7%BA%BF%3F/1.html');
  assert.equal(matchingRoutes(policy, 'search.read', { ...captured, searchValue: 'A/航线?', page: 1 }, ordinary).length, 0);
  assert.equal(policy.nativeReads.routes.filter(({ operation }) => operation === 'search.read').length, 15);
});

test('altered authenticated policy rules cannot manufacture matching producer metadata or destinations', async () => {
  const policy = await policyFor('yamibo');
  const input = home(); const network = yamibo.buildHomeRequestV2(input);
  const captured = { page: 1, selectedFilters: input.selectedFilters };
  for (const mutate of [
    (read) => { read.decode = 'utf-8'; },
    (read) => { read.queryEncoding = 'gb18030'; },
    (read) => { read.accept = 'text/html'; },
    (read) => { delete read.accept; },
    (read) => { read.origin = 'https://foreign.example'; },
    (read) => { read.query.find(({ name }) => name === 'version').value.value = '2'; },
    (read) => { read.referrer = null; },
  ]) {
    const changed = structuredClone(policy);
    mutate(changed.nativeReads.routes.find(({ operation }) => operation === 'home.read').read);
    assert.equal(matchingRoutes(changed, 'home.read', captured, network).length, 0);
  }
});

test('Yamibo host-only canonical aliases perform unchanged lookup and return the actual source/book identity', async () => {
  const policy = await policyFor('yamibo');
  const bookId = '86420';
  const urls = policy.recognizedBookUrls.routes.map((route) => {
    const path = route.path.map((segment) => segment.kind === 'literal' ? segment.value : `${segment.prefix}${bookId}${segment.suffix}`).join('/');
    const query = route.query.map(({ name, value }) => [name, value.kind === 'bookId' ? bookId : value.value]);
    return `${route.origin}/${path}${query.length ? `?${new URLSearchParams(query)}` : ''}`;
  });
  assert.deepEqual(urls, [
    'https://bbs.yamibo.com/thread-86420-1-1.html',
    'https://bbs.yamibo.com/forum.php?mod=viewthread&tid=86420',
    'https://bbs.yamibo.com/forum.php?mod=viewthread&tid=86420&mobile=2',
  ]);
  const payload = await readFile(new URL('./fixtures/yamibo-page-1.json', import.meta.url), 'utf8');
  for (const url of urls) {
    const request = { schemaVersion: 1, sourceId: policy.sourceId, requestId: 'public-book-policy', kind: 'bookUrl', value: url, authorId: null, filters: {}, cursor: null };
    const network = yamibo.buildSearchRequestV1(request);
    const page = yamibo.parseSearchStepV1(payload, actual(network).url, request, 0).page;
    assert.equal(page.items.length, 1); assert.equal(page.nextCursor, null);
    assert.equal(page.items[0].sourceId, policy.sourceId); assert.equal(page.items[0].remoteBookId, bookId);
  }
  assert.equal(policy.recognizedBookUrls.routes.some((route) => Object.hasOwn(route, 'method')), false, 'recognition is not a network read rule');
});

test('offline package admission rejects recognition of account/favorites families and malformed book tokens', async () => {
  const policy = await policyFor('yamibo'); const manifest = nativeManifest('yamibo');
  const privateRoute = structuredClone(policy.recognizedBookUrls.routes[1]);
  privateRoute.path = structuredClone(policy.account.read.path);
  const privatePolicy = { ...policy, recognizedBookUrls: { version: 1, routes: [privateRoute] } };
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(privatePolicy)), /overlaps a private/);
  const missing = structuredClone(policy); missing.recognizedBookUrls.routes[0].path = [{ kind: 'literal', value: 'account' }];
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(missing)), /exactly one numeric bookId/);
  const doubled = structuredClone(policy); doubled.recognizedBookUrls.routes[1].query.push({ name: 'other', value: { kind: 'bookId' } });
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(doubled)), /exactly one numeric bookId/);
  const duplicate = structuredClone(policy); duplicate.recognizedBookUrls.routes[1].query.push({ name: 'mod', value: { kind: 'literal', value: 'viewthread' } });
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(duplicate)), /duplicate book recognition/);
});

test('native update package admission binds the opt-in, complete directory recipe and real exports', async () => {
  const manifest = nativeManifest('esjzone'); const policy = await policyFor('esjzone');
  assert.deepEqual(manifest.capabilities.updateCheck, { version: 2, nativeRouting: { version: 1 } });
  assert.deepEqual(validateSourcePolicyAssets(manifest, policyEntries(policy)), policy);
  for (const name of ['buildUpdateCheckV2Request', 'parseUpdateCheckV2', 'classifyPage']) {
    assert.equal(typeof esjzone[name], 'function'); assert.equal(esjzone.default[name], esjzone[name]);
  }
  assert.throws(() => validateSourcePolicyAssets(manifest, new Map()), /native update routing requires/);
  const noOptIn = structuredClone(manifest); delete noOptIn.capabilities.updateCheck;
  assert.throws(() => validateSourcePolicyAssets(noOptIn, policyEntries(policy)), /native update routing/);
  const mixed = structuredClone(manifest); mixed.capabilities.updateCheck.path = '/detail/24680.html';
  assert.throws(() => validateSourcePolicyAssets(mixed, policyEntries(policy)), /requires only version:2/);
  const wrongVersion = structuredClone(manifest); wrongVersion.capabilities.updateCheck.nativeRouting.version = 2;
  assert.throws(() => validateSourcePolicyAssets(wrongVersion, policyEntries(policy)), /requires only version:2/);
  const noRoute = structuredClone(policy); noRoute.nativeReads.routes = noRoute.nativeReads.routes.filter((route) => route.operation !== 'update.check');
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(noRoute)), /native update routing/);
  const duplicate = structuredClone(policy); duplicate.nativeReads.routes.push(structuredClone(duplicate.nativeReads.routes.find((route) => route.operation === 'update.check')));
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(duplicate)), /violates pinned source-policy-v1\.schema\.json: .*nativeReads\/routes must NOT have duplicate items/);
  const distinct = structuredClone(policy); const secondUpdate = structuredClone(distinct.nativeReads.routes.find((route) => route.operation === 'update.check'));
  secondUpdate.read.accept = 'text/html'; distinct.nativeReads.routes.push(secondUpdate);
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(distinct)), /native update routing/);
  const changed = structuredClone(policy); changed.nativeReads.routes.find((route) => route.operation === 'update.check').read.accept = 'text/html';
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(changed)), /entire directory.read/);
  const noDirectory = structuredClone(policy); noDirectory.nativeReads.routes = noDirectory.nativeReads.routes.filter((route) => route.operation !== 'directory.read');
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(noDirectory)), /entire directory.read/);
  const foreignBinding = structuredClone(policy);
  for (const route of foreignBinding.nativeReads.routes.filter((route) => ['directory.read', 'update.check'].includes(route.operation))) {
    route.read.path[1].parts[0] = { kind: 'binding', name: 'page', type: 'positiveInteger' };
  }
  assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(foreignBinding)), /captured bookId:id/);
  for (const patch of [
    { filters: [{ id: 'sort', value: '1', defaultValue: '1' }] },
    { searchKinds: ['keyword'], searchValue: 'test' },
    { directoryChapter: { version: 1, family: 'wenku8' } },
  ]) {
    const invalid = structuredClone(policy); Object.assign(invalid.nativeReads.routes.find((route) => route.operation === 'update.check'), patch);
    assert.throws(() => validateSourcePolicyAssets(manifest, policyEntries(invalid)), /violates pinned/);
  }
  const request = esjzone.buildUpdateCheckV2Request('24680');
  for (const patch of [{ decode: 'gb18030' }, { headers: { Accept: 'application/json' } }, { referrerUrl: `${request.url}` },
    { query: [{ name: 'bookId', value: '24680' }] }]) {
    assert.equal(matchingRoutes(policy, 'update.check', { bookId: '24680' }, { ...request, ...patch }).length, 0);
  }
  assert.equal(matchingRoutes(policy, 'ordinary', { bookId: '24680' }, request).length, 0);
  assert.equal(validateSourcePolicyAssets(source('wenku8').manifest, new Map()), null, 'legacy query update capability requires no native companion');
});
