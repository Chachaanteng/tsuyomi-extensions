// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as esjzone from '../dist/modules/esjzone/index.mjs';
import * as yamibo from '../dist/modules/yamibo/index.mjs';
const load = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const responseUrl = (request) => `${request.url}${request.query?.length ? `?${new URLSearchParams(request.query.map(({ name, value }) => [name, value]))}` : ''}`;
const sources = [
  { name: 'esjzone', api: esjzone, bookId: '24680', detail: './fixtures/esjzone-detail-directory.html', chapter: './fixtures/esjzone-native-chapter.html', chapterId: '91', chapterUrl: 'https://www.esjzone.one/forum/24680/91.html' },
  { name: 'yamibo', api: yamibo, bookId: '86420', detail: './fixtures/yamibo-page-1.json', chapter: './fixtures/yamibo-page-1.json', chapterId: 'thread-86420-page-1' },
];
for (const source of sources) {
  test(`${source.name} explicitly negotiates v2 without widening v1`, async () => {
    const { api, bookId } = source;
    assert.equal(api.getSearchDescriptorV1().schemaVersion, 1);
    assert.equal(api.getSearchDescriptorV2().schemaVersion, 2);
    assert.equal(api.getSearchDescriptorV2().automaticReadRecovery, true);
    for (const name of ['getSearchDescriptorV2', 'buildSearchRequestV2', 'parseSearchStepV2', 'parseDetailV2', 'parseChapterV2']) assert.equal(api.default[name], api[name]);
    const request = { schemaVersion: 2, sourceId: `org.tsuyomi.${source.name}`, requestId: 'v2-direct', kind: 'bookId', value: bookId, authorId: null, filters: {}, cursor: null };
    const build = api.buildSearchRequestV2(request);
    assert.equal(build.semantics, 'read-only'); assert.equal(build.automaticReadRecovery, true);
    assert.equal(build.request.method, 'GET');
    const body = await load(source.detail);
    const page = api.parseSearchStepV2(body, responseUrl(build.request), request, 0);
    assert.equal(page.kind, 'page'); assert.equal(page.page.schemaVersion, 2);
    assert.equal(page.page.items[0].remoteBookId, bookId);
    assert.equal(Object.hasOwn(page.page.items[0], 'coverUrl'), false);
    if (page.page.items[0].cover) assert.equal(page.page.items[0].cover.purpose, 'public');
    const legacyRequest = { ...request, schemaVersion: 1 };
    const legacy = api.buildSearchRequestV1(legacyRequest);
    assert.equal(Object.hasOwn(legacy, 'semantics'), false);
    const legacyPage = api.parseSearchStepV1(body, responseUrl(legacy), legacyRequest, 0);
    assert.equal(legacyPage.page.schemaVersion, 1);
    assert.equal(Object.hasOwn(legacyPage.page.items[0], 'coverUrl'), true);
    if (source.name === 'yamibo') {
      assert.throws(() => api.parseSearchStepV2(body, build.request.url, request, 0), /MALFORMED_SOURCE_RESPONSE/);
      assert.throws(() => api.parseSearchStepV1(body, legacy.url, legacyRequest, 0), /MALFORMED_SOURCE_RESPONSE/);
    }
  });
  test(`${source.name} Reader-v2 carries public purpose through nested blocks and digest`, async () => {
    const doc = source.api.parseChapterV2(await load(source.chapter), source.bookId, source.chapterId, 'Controlled chapter', source.chapterUrl);
    assert.equal(doc.version, 2); assert.equal(doc.identity.sourceId, `org.tsuyomi.${source.name}`);
    const images = [];
    const visit = (blocks) => { for (const block of blocks) {
      assert.equal(typeof block.id, 'string'); assert.equal(Object.hasOwn(block, 'blockId'), false);
      if (block.kind === 'image') { images.push(block); assert.equal(Object.hasOwn(block, 'url'), false); assert.equal(block.resource.purpose, 'public'); }
      if (block.blocks) visit(block.blocks);
    } };
    visit(doc.blocks); assert(images.length > 0);
    assert.equal(doc.contentDigest, createHash('sha256').update(JSON.stringify(doc.blocks)).digest('hex'));
    assert.equal(doc.revision, `sha256:${doc.contentDigest}`);
  });
}
test('ESJ builds its bodyless favorite mutation from bounded raw preflight token', () => {
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.esjzone', requestId: 'favorite-token', bookId: '24680', accountId: null, action: 'add', recordId: null, current: { observedPresent: false, recordId: null, complete: true } };
  const result = esjzone.buildFavoriteMutationV1('<JinJing>synthetic-token</JinJing>', 'https://www.esjzone.one/detail/24680', request);
  assert.equal(result.request.url, 'https://www.esjzone.one/inc/mem_favorite.php');
  assert.deepEqual(result.request.headers, { Authorization: 'synthetic-token' });
  assert.equal(result.request.method, 'POST'); assert.equal(result.request.form, undefined);
  assert.equal(esjzone.buildFavoriteMutationV1('<JinJing>one</JinJing><JinJing>two</JinJing>', 'https://www.esjzone.one/detail/24680', request).code, 'malformed');
  assert.equal(esjzone.buildFavoriteMutationV1('<JinJing>token</JinJing>', 'https://www.esjzone.one/detail/24680', { ...request, current: { ...request.current, observedPresent: true } }).code, 'invalid-input');
});
test('Yamibo builds add/remove from raw formhash and actual same-account state', async () => {
  const fixtures = JSON.parse(await load('./fixtures/yamibo-projections.json'));
  fixtures.favorites.Variables.formhash = 'synthetic-formhash';
  const body = JSON.stringify(fixtures.favorites); const finalUrl = 'https://bbs.yamibo.com/api/mobile/index.php?module=myfavthread&version=1&page=1';
  for (const action of ['add', 'remove']) {
    const recordId = action === 'remove' ? '7001' : null;
    const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'favorite-token', bookId: '86420', accountId: '2468', action, recordId, current: { observedPresent: action === 'remove', recordId, complete: true } };
    const result = yamibo.buildFavoriteMutationV1(body, finalUrl, request);
    assert.equal(result.request.method, 'POST'); assert.equal(result.request.form.formhash, 'synthetic-formhash');
    if (action === 'remove') { assert.equal(result.request.form['favorite[]'], '7001'); assert.equal(result.request.form.delfavorite, 'true'); }
    assert.equal(yamibo.buildFavoriteMutationV1(body, finalUrl, { ...request, accountId: '9753' }).code, 'malformed');
  }
});
