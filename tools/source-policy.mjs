// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only

import Ajv2020 from 'ajv/dist/2020.js';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { parseJsonWithUniqueKeys } from './repository-format.mjs';

export const SOURCE_POLICY_PATH = 'assets/source-policy-v1.json';
const maximumBytes = 256 * 1024;
const ajv = new Ajv2020({ allErrors: true, strict: true });
const schema = JSON.parse(await readFile(new URL('../schemas/source-policy-v1.schema.json', import.meta.url), 'utf8'));
const validate = ajv.compile(schema);
const fail = (message) => { throw new Error(`Source policy: ${message}`); };
const supportsPolicy = (minimum, requiredMinor = 4) => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.*)?$/.exec(minimum ?? '');
  if (!match) return false;
  const [major, minor, patch] = match.slice(1, 4).map(Number);
  return major > 1 || major === 1 && (minor > requiredMinor || minor === requiredMinor && (patch > 0 || !match[4]));
};
const bookSegmentAccepts = (segment, literal) => {
  if (!literal.startsWith(segment.prefix) || !literal.endsWith(segment.suffix)) return false;
  const end = segment.suffix.length ? literal.length - segment.suffix.length : literal.length;
  return /^[1-9][0-9]{0,19}$/.test(literal.slice(segment.prefix.length, end));
};

// Conservative offline recognition quarantine, not transport admission. Query
// differences never make an account/history/favorite path a public book family.
const recognitionMayOverlapPrivate = (route, surface) => route.origin === surface.origin &&
  route.path.length === surface.path.length && route.path.every((segment, index) => {
    const privateSegment = surface.path[index];
    if (privateSegment.kind === 'literal') return segment.kind === 'literal'
      ? segment.value === privateSegment.value : bookSegmentAccepts(segment, privateSegment.value);
    if (segment.kind === 'bookId' || privateSegment.kind === 'template') return true;
    return privateSegment.type !== 'positiveInteger' || /^[1-9][0-9]*$/.test(segment.value) && Number(segment.value) <= 1000000000;
  });

const surfaces = (request) => [request, ...(request.referrer ? [request.referrer] : []),
  ...(request.redirects ?? []).map(({ destination }) => destination)];
const leaves = (value) => value.kind === 'template' ? value.parts.flatMap(leaves) : [value];
const uriValues = (uri) => [...uri.path, ...uri.query.map(({ value }) => value)].flatMap(leaves);
const validateNativeUpdates = (manifest, policy) => {
  const capability = manifest.capabilities.updateCheck;
  const native = capability?.nativeRouting !== undefined;
  if (native && (Object.keys(capability).sort().join(',') !== 'nativeRouting,version' || capability.version !== 2 ||
      Object.keys(capability.nativeRouting ?? {}).join(',') !== 'version' || capability.nativeRouting?.version !== 1)) {
    fail('native updateCheck requires only version:2 and nativeRouting version:1');
  }
  const routes = policy.nativeReads?.routes ?? [];
  const updates = routes.filter((route) => route.operation === 'update.check');
  if (native ? updates.length !== 1 : updates.length !== 0) fail('native update routing requires exactly one opted-in update.check route');
  for (const update of updates) {
    if (update.read.redirects.length || routes.filter((route) => route.operation === 'directory.read' &&
        isDeepStrictEqual(route.read, update.read)).length !== 1) fail('native update read must equal one entire directory.read without redirects');
    const values = surfaces(update.read).flatMap(uriValues);
    if (values.some((value) => value.kind !== 'literal' && (value.kind !== 'binding' || value.name !== 'bookId' || value.type !== 'id'))) {
      fail('native update permits only the captured bookId:id binding');
    }
  }
};

const decodePolicy = (bytes) => {
  if (bytes.length > maximumBytes) fail(`exceeds ${maximumBytes} UTF-8 bytes`);
  let json;
  try { json = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('malformed UTF-8'); }
  // Bound containers before the duplicate-key parser can recurse. Brackets in
  // strings (including escaped quotes) are data, not nesting.
  let depth = 0, quoted = false, escaped = false;
  for (const character of json) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{' || character === '[') {
      if (++depth > 16) fail('exceeds 16 nested JSON containers');
    } else if (character === '}' || character === ']') depth -= 1;
  }
  return parseJsonWithUniqueKeys(json, SOURCE_POLICY_PATH);
};

/** Offline generic package admission; runtime leases and one-mutation custody remain host-owned. */
export const validateSourcePolicyAssets = (manifest, fileEntries) => {
  for (const path of fileEntries.keys()) {
    if (path.normalize('NFKC').toLowerCase() === SOURCE_POLICY_PATH && path !== SOURCE_POLICY_PATH)
      fail(`reserved asset alias ${path}`);
  }
  const bytes = fileEntries.get(SOURCE_POLICY_PATH);
  if (bytes === undefined) {
    if (manifest.capabilities.updateCheck?.nativeRouting !== undefined) fail('native update routing requires the source-policy companion asset');
    if (['org.tsuyomi.esjzone', 'org.tsuyomi.yamibo'].includes(manifest.id) && supportsPolicy(manifest.hostApi?.minInclusive))
      fail(`${manifest.id} Host API 1.4 package requires ${SOURCE_POLICY_PATH}`);
    return null;
  }
  const policy = decodePolicy(bytes);
  if (!validate(policy)) fail(`violates pinned source-policy-v1.schema.json: ${ajv.errorsText(validate.errors)}`);
  if (policy.sourceId !== manifest.id) fail('sourceId must equal manifest.id');
  if (!supportsPolicy(manifest.hostApi?.minInclusive)) fail('requires Host API minInclusive >= 1.4.0');
  if (policy.forum?.pageVersion === 3 && !supportsPolicy(manifest.hostApi?.minInclusive, 6))
    fail('forum pageVersion 3 requires Host API minInclusive >= 1.6.0');
  if (policy.forum?.limits.maxCandidates > 256 &&
      (policy.forum.pageVersion === 1 || !supportsPolicy(manifest.hostApi?.minInclusive, 5)))
    fail('forum maxCandidates > 256 requires pageVersion 2 or 3 and Host API minInclusive >= 1.5.0 (1.6.0 for V3)');
  if (policy.home !== null && manifest.capabilities.home?.enabled !== true) fail('Home v2 requires manifest home.enabled');
  if ((policy.history !== null || policy.favorites !== null) && policy.account === null) fail('history/favorites require a separate account read grant');
  const origins = new Set(manifest.capabilities.network.origins);
  const admitOrigin = (origin) => {
    let uri; try { uri = new URL(origin); } catch { fail('invalid origin'); }
    if (uri.protocol !== 'https:' || uri.username || uri.password || uri.hash || uri.origin !== origin || !origins.has(origin))
      fail('origin is not a canonical declared HTTPS origin');
  };
  const requests = [];
  const privateRecognitionRequests = [];
  if (policy.account) { requests.push(policy.account.read); privateRecognitionRequests.push(policy.account.read); }
  if (policy.history) { requests.push(policy.history.read); privateRecognitionRequests.push(policy.history.read); }
  if (policy.favorites) {
    const legacy = manifest.capabilities.remoteLibrary;
    if (legacy?.read !== false || legacy.writeOperations?.length !== 0 || Object.values(legacy.policies ?? {}).some((value) => value !== null))
      fail('flat favorites and legacy remoteLibrary grants must be disjoint');
    requests.push(policy.favorites.read); privateRecognitionRequests.push(policy.favorites.read);
    for (const action of ['add', 'remove']) {
      const sequence = policy.favorites[action]; if (!sequence) continue;
      requests.push(sequence.stateRead, sequence.verifyRead); privateRecognitionRequests.push(sequence.stateRead, sequence.verifyRead);
      if (sequence.preflight) requests.push(sequence.preflight.request);
      admitOrigin(sequence.mutate.origin);
    }
  }
  const routes = policy.nativeReads?.routes ?? [];
  const routeKeys = new Set();
  for (const route of routes) {
    const key = JSON.stringify(route); if (routeKeys.has(key)) fail('duplicate native route'); routeKeys.add(key);
    if (route.operation === 'chapter.read') admitOrigin(route.read.origin);
    else requests.push(route.read);
  }
  for (const request of requests) {
    if (request.method === 'GET' && request.body !== null) fail('GET cannot have a body');
    for (const uri of surfaces(request)) {
      admitOrigin(uri.origin);
      const names = new Set();
      for (const field of uri.query) {
        if (names.has(field.name)) fail('duplicate query field'); names.add(field.name);
        if (field.presence === 'when-present' && (field.value.kind !== 'binding' || field.value.name !== 'cursor'))
          fail('only a cursor binding can be omitted');
      }
      for (const part of uri.path.flatMap(leaves)) {
        if (part.kind === 'literal' && (part.value === '.' || part.value === '..' || /[\/\\\s\u0000-\u001f\u007f]/u.test(part.value)))
          fail('unsafe path segment');
      }
    }
    if (request.body) {
      const names = request.body.fields.map(({ name }) => name);
      if (new Set(names.map((name) => name.replace(/\[\]$/, ''))).size !== names.length) fail('duplicate body field or scalar/array alias');
    }
  }
  validateNativeUpdates(manifest, policy);
  for (const route of policy.recognizedBookUrls?.routes ?? []) {
    admitOrigin(route.origin);
    const names = route.query.map(({ name }) => name);
    if (new Set(names).size !== names.length) fail('duplicate book recognition query name');
    const ids = [...route.path, ...route.query.map(({ value }) => value)].filter(({ kind }) => kind === 'bookId');
    if (ids.length !== 1) fail('public book recognition requires exactly one numeric bookId');
    if (privateRecognitionRequests.flatMap(surfaces).some((surface) => recognitionMayOverlapPrivate(route, surface)))
      fail('book recognition overlaps a private operation');
  }
  return policy;
};
