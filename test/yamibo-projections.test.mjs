// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as yamibo from '../dist/modules/yamibo/index.mjs';

const sourceId = 'org.tsuyomi.yamibo';
const origin = 'https://bbs.yamibo.com';
const tid = '86420';
const fixture = async (name) => JSON.parse(await readFile(new URL('./fixtures/yamibo-projections.json', import.meta.url), 'utf8'))[name];
const threadFixture = (page) => readFile(new URL(`./fixtures/yamibo-page-${page}.json`, import.meta.url), 'utf8');
const serialize = (value) => JSON.stringify(value);
const alter = (value, mutation) => { const result = typeof value === 'string' ? JSON.parse(value) : structuredClone(value); mutation(result.Variables); return serialize(result); };
const accountRequest = (extra = {}) => ({ schemaVersion: 1, sourceId, requestId: 'account-1', ...extra });
const homeRequest = (board = '49', type = 'all', cursor = null) => ({ schemaVersion: 2, sourceId, requestId: 'home-1', selectedFilters: { board, type }, cursor });
const favoritesRequest = (cursor = null) => accountRequest({ requestId: 'favorites-1', cursor });
const stateRequest = (bookId = tid, accountId = '2468') => accountRequest({ requestId: 'state-1', bookId, accountId });
const forumRequest = (page = 1) => accountRequest({ requestId: 'forum-1', remoteBookId: tid, threadId: tid, target: { kind: 'physicalPage', page }, resolvedPhysicalPage: null });
const postRequest = (pid = '9004', resolvedPhysicalPage = null) => ({ ...forumRequest(), target: { kind: 'post', pid }, resolvedPhysicalPage });
const apiUrl = (module, values = {}) => `${origin}/api/mobile/index.php?${new URLSearchParams({ module, version: '1', ...values })}`;
const boardUrl = (fid = '49', page = 1, type = null) => `${origin}/api/mobile/index.php?${new URLSearchParams({ module: 'forumdisplay', fid, page: String(page), ...(type === null ? {} : { filter: 'typeid', typeid: type }), version: '4' })}`;
const accountUrl = () => apiUrl('profile');
const favoriteUrl = (page = 1) => apiUrl('myfavthread', { page: String(page) });
const pageUrl = (page = 1) => apiUrl('viewthread', { tid, page: String(page) });
const findpostUrl = (pid = '9004') => `${origin}/forum.php?mod=redirect&goto=findpost&ptid=${tid}&pid=${pid}`;
const resolvedUrl = (page = 2, pid = '9004') => `${origin}/forum.php?mod=viewthread&tid=${tid}&page=${page}&pid=${pid}#pid${pid}`;
const html = (inside = '') => `<html><head>${inside}</head><body>Controlled redirect evidence</body></html>`;
const failure = (result, code) => { assert.deepEqual(result, { kind: 'error', sourceId, requestId: result.requestId, code }); };
const query = (network) => Object.fromEntries(network.query.map(({ name, value }) => [name, value]));

// These cases exercise independently authored source grammar, not live-site,
// credential, mutation, signed-grant, installer or installed-app acceptance.
test('Home emits exact GETs for boards 49/55/60 and closed real thread metadata', async () => {
  for (const board of ['49', '55', '60']) {
    const request = homeRequest(board);
    const network = yamibo.buildHomeRequestV2(request);
    assert.equal(network.method, 'GET'); assert.equal(network.cache, 'network-only');
    assert.equal(network.url, `${origin}/api/mobile/index.php`);
    assert.deepEqual(query(network), { module: 'forumdisplay', fid: board, page: '1', version: '4' });
    const result = yamibo.parseHomeV2(serialize(await fixture(`board${board}`)), boardUrl(board), request);
    assert.equal(result.schemaVersion, 2); assert.equal(result.sourceId, sourceId);
    assert.deepEqual(result.selectedFilters, request.selectedFilters);
    assert.equal(result.filters.find((filter) => filter.id === 'board').options.length, 3);
    assert.deepEqual(result.filters.find((filter) => filter.id === 'board').resetFilters, ['type']);
    assert.equal(Object.hasOwn(result.filters.find((filter) => filter.id === 'type'), 'resetFilters'), false);
    assert.equal(result.filters.some((filter) => 'scope' in filter), false);
  }
  const result = yamibo.parseHomeV2(serialize(await fixture('board49')), boardUrl(), homeRequest());
  const item = result.sections[0].items[0];
  assert.equal(item.summary.remoteBookId, tid);
  assert.deepEqual(item.thread.authorReference, { sourceId, id: '2468', name: 'Fixture owner' });
  assert.equal(item.thread.boardId, '49'); assert.equal(item.thread.typeId, '7'); assert.equal(item.thread.typeLabel, '原创');
  assert.equal(item.thread.replyCount, 5); assert.equal(item.thread.viewCount, 42);
  assert.equal(item.thread.lastActivity, new Date(1791720000 * 1000).toISOString());
  assert.equal(item.thread.pinned, true); assert.equal(item.thread.digest, true);
  assert.equal(result.sections[0].items[1].thread.lastActivity, null);
  assert.deepEqual(result.features, []); assert.deepEqual(result.tagReferences, []);
});

test('article titles agree across Home, Search, Detail, favorites and physical reading without erasing work names', async () => {
  const home = await fixture('board49'), favorites = await fixture('favorites'), thread = await threadFixture(1);
  const search = { schemaVersion: 1, sourceId, requestId: 'article-search', kind: 'keyword', value: '航线', authorId: null, filters: {}, cursor: null };
  assert.deepEqual(query(yamibo.buildHomeRequestV2(homeRequest())), { module: 'forumdisplay', fid: '49', page: '1', version: '4' });
  assert.deepEqual(query(yamibo.buildSearchRequestV1(search)), { mod: 'forum' });
  for (const [raw, expected, expectedTags] of [
    ['[原创] Synthetic physical thread', 'Synthetic physical thread', ['原创']],
    ['[原创]【慢热】《受控作品》', '《受控作品》', ['原创', '慢热']],
    ['[原创]【慢热】 Identifiable article （第二部）', 'Identifiable article （第二部）', ['原创', '慢热']],
    ['Identifiable [原创] article [完结]', 'Identifiable article', ['原创', '完结']],
    // Audit title examples only; no captured site body or private prose.
    ['[个人翻译][长篇][羽田宇佐]一周一次买下同班同学的那些事（2026.10.30更新至第433话）', '一周一次买下同班同学的那些事（2026.10.30更新至第433话）', ['个人翻译', '长篇', '羽田宇佐']],
    ['【夢怜龍華组】【短篇】[にゃー]虽然师傅说「你只是为了复仇的工具而已」但是无论怎么看这个人都超级喜欢我啊', '虽然师傅说「你只是为了复仇的工具而已」但是无论怎么看这个人都超级喜欢我啊', ['夢怜龍華组', '短篇', 'にゃー']],
    ['【授权转载】[みかみてれん]我怎么可能成为你的恋人，不行不行！(※不是不可能!?)8(10.12 更新Melonbooks特典)', '我怎么可能成为你的恋人，不行不行！(※不是不可能!?)8(10.12 更新Melonbooks特典)', ['授权转载', 'みかみてれん']],
    ['家猫的恋事 ［野水はた］个人翻译 11.5(19/34)', '家猫的恋事 个人翻译 11.5(19/34)', ['野水はた']],
    ['［個人翻譯］［長篇］［合成作者］合成作品与她的约定（第二部）', '合成作品与她的约定（第二部）', ['個人翻譯', '長篇', '合成作者']],
    ['【合成翻譯組】【中篇】［合成作者］合成作品与她的约定', '合成作品与她的约定', ['合成翻譯組', '中篇', '合成作者']],
    ['［授權轉載］[合成作者]合成作品与她的约定', '合成作品与她的约定', ['授權轉載', '合成作者']],
    ['［个人汉化］［個人漢化］［自购］［自購］［校对］［校對］［百合］合成作品与她的约定', '合成作品与她的约定', ['个人汉化', '個人漢化', '自购', '自購', '校对', '校對', '百合']],
    ['合成作品与她的约定 ［合成作者］個人翻譯 11.5', '合成作品与她的约定 個人翻譯 11.5', ['合成作者']],
    ['［未命名之夜］足够明确的受控作品', '［未命名之夜］足够明确的受控作品', []],
    ['【合成翻譯組】足够明确的受控作品', '【合成翻譯組】足够明确的受控作品', []],
    ['[个人翻译]【未命名之夜】 第二部分', '【未命名之夜】 第二部分', ['个人翻译']],
    ['[个人翻译]【未命名之夜】［12］（中）', '【未命名之夜】［12］（中）', ['个人翻译']],
    ['[个人翻译]【名字［原创］】合成作品与她的约定', '【名字［原创］】合成作品与她的约定', ['个人翻译']],
    ['[个人翻译]《作品［有意义的名字］》［12］', '《作品［有意义的名字］》［12］', ['个人翻译']],
    ['合成作品与她的约定 ［未命名之夜］ 翻译 11.5', '合成作品与她的约定 ［未命名之夜］ 翻译 11.5', []],
    ['［个人翻译］［长篇］', '［个人翻译］［长篇］', []],
    ['［合成作者］个人翻译 11.5', '［合成作者］个人翻译 11.5', []],
    ['第二部分 ［合成作者］个人翻译 11.5', '第二部分 ［合成作者］个人翻译 11.5', []],
    ['【原创】【Tags：校园、慢热】《原创与完结》——「她」 （第二部） [完结]', '《原创与完结》——「她」 （第二部）'],
    ['[同人] 【作者：另一位作者】 《受控作品》 （状态：連載中）', '《受控作品》'],
    ['[原创]【未命名之夜】（下卷）', '【未命名之夜】（下卷）', ['原创']],
    ['[未命名之夜]', '[未命名之夜]', []],
    ['【未命名之夜】 第二部', '【未命名之夜】 第二部', []],
    ['[原创]【未命名之夜】 第二部', '【未命名之夜】 第二部', ['原创']],
    ['【原创之夜】 第二部', '【原创之夜】 第二部', []],
    ['【《未命名之夜》】 第二部', '【《未命名之夜》】 第二部', []],
    ['【红/蓝】 第二部', '【红/蓝】 第二部'],
    ['【红/蓝】第十二部', '【红/蓝】第十二部'],
    ['【红/蓝】第二部分', '【红/蓝】第二部分'],
    ['【红/蓝】第十二部分', '【红/蓝】第十二部分'],
    ['【短篇/姐妹】第一章她来到我家', '第一章她来到我家', ['短篇/姐妹']],
    ['【红\\蓝】 下卷', '【红\\蓝】 下卷'],
    ['【红/蓝】（中）', '【红/蓝】（中）'],
    ['【红/蓝】［12］（中）', '【红/蓝】［12］（中）'],
    ['【红/蓝】', '【红/蓝】'],
    ['【未命名之夜】足够明确的受控作品', '【未命名之夜】足够明确的受控作品'],
    ['【甲/乙】足够明确的受控作品', '足够明确的受控作品', ['甲/乙']],
    ['【短篇\\姐妹\\骨科】受控作品与她的故事［12］（中）', '受控作品与她的故事［12］（中）', ['短篇\\姐妹\\骨科']],
    // Exact title observed by the parent in the current native Home smoke.
    ['【短篇/姐妹/骨科】不知不觉与姐姐沉浸其中……［12］（中）', '不知不觉与姐姐沉浸其中……［12］（中）', ['短篇/姐妹/骨科']],
    // Retained title examples only, not board membership or current readability evidence.
    ['【原创/后宫】我一定会平等地爱着你们的！！（11月3日更新至第47话）', '我一定会平等地爱着你们的！！（11月3日更新至第47话）', ['原创/后宫']],
    ['【原创中篇/校园/幼驯染】描摹爱的形状的青梅竹马的故事（完结）', '描摹爱的形状的青梅竹马的故事（完结）', ['原创中篇/校园/幼驯染']],
    ['【未命名之夜】（下卷）', '【未命名之夜】（下卷）'],
    ['【未命名之夜】（下卷（修订））', '【未命名之夜】（下卷（修订））'],
    ['[原创]【未命名之夜】（下卷（修订））', '【未命名之夜】（下卷（修订））'],
    ['[未命名之夜] / [另一个名字]', '[未命名之夜] / [另一个名字]'],
    ['《作品【有意义的名字】》 （第二部）', '《作品【有意义的名字】》 （第二部）', []],
    ['《[原创]》 （完结之夜）', '《[原创]》 （完结之夜）', []],
    ['【名字[原创]】 第二部', '【名字[原创]】 第二部', []],
    ['在原创年代等完结', '在原创年代等完结', []],
    ['[原创][完结]', '[原创][完结]', []],
    ['【原创】', '【原创】', []],
    ['《受控作品》（下）（同人）', '《受控作品》（下）（同人）'],
    ['《受控作品》 [未知说明]', '《受控作品》'],
  ]) {
    const response = alter(thread, (v) => { v.thread.subject = raw; });
    const detail = yamibo.parseDetail(response, tid);
    if (expectedTags) assert.deepEqual(detail.tags, expectedTags);
    assert.equal(detail.summary.author, 'Fixture owner');
    assert.equal(detail.summary.authorReference.id, '2468');
    assert.equal(detail.status, null);
    const homeResult = yamibo.parseHomeV2(alter(home, (v) => { v.forum_threadlist[0].subject = raw; }), boardUrl(), homeRequest());
    const favoriteResult = yamibo.parseFavoritesPageV1(alter(favorites, (v) => { v.list[0].title = raw; }), favoriteUrl(), favoritesRequest());
    const row = `<li class="list"><a href="thread-${tid}-1-1.html">${raw}</a><a href="home.php?mod=space&amp;uid=2468">Fixture owner</a></li>`;
    // Normalized card text must still satisfy the real missing-pager membership proof.
    const html = `<html><body><div class="threadlist_box"><h2>结果: <em>找到 “<span class="emfont">航线</span>” 相关内容 1 个</em></h2><div class="threadlist cl"><ul>${row}</ul></div></div></body></html>`;
    const searchResult = yamibo.parseSearchStepV1(html, `${origin}/search.php?mod=forum&searchid=76543`, search, 1);
    const authorRequest = { ...search, kind: 'author', value: 'Fixture owner', authorId: '2468' };
    const authorHtml = `<html><body><div class="tl"><ul>${row}</ul></div><div class="pg"><strong>1</strong></div></body></html>`;
    const authorResult = yamibo.parseSearchStepV1(authorHtml, `${origin}/home.php?mod=space&uid=2468&do=thread&page=1`, authorRequest, 0);
    const direct = { ...search, kind: 'bookId', value: tid };
    const directResult = yamibo.parseSearchStepV1(response, pageUrl(), direct, 0);
    assert.equal(searchResult.kind, 'page'); assert.equal(searchResult.page.nextCursor, null);
    for (const summary of [detail.summary, homeResult.sections[0].items[0].summary, favoriteResult.items[0].summary,
      searchResult.page.items[0], authorResult.page.items[0], directResult.page.items[0]]) {
      assert.equal(summary.title, expected, raw);
      assert.equal(summary.remoteBookId, tid); assert.equal(summary.canonicalUrl, `${origin}/thread-${tid}-1-1.html`);
    }
    assert.equal(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, 'Unused fallback').title, `${expected} · 第 1 页`);
    assert.equal(yamibo.parseForumPageV3(response, pageUrl(), forumRequest()).document.title, `${expected} · 第 1 页`);
  }
});

test('recognized title decorations retain tags and labeled metadata rather than reinterpreting owner or status', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.thread.subject = '[原创]【Tags：校园、慢热、原创】《受控作品》（第二部）【作者：另一位作者】[完结]（状态：已完結）';
  });
  const detail = yamibo.parseDetail(response, tid);
  assert.equal(detail.summary.title, '《受控作品》（第二部）');
  assert.deepEqual(detail.tags, ['原创', '校园', '慢热', '作者：另一位作者', '完结', '状态：已完結']);
  assert.equal(detail.summary.author, 'Fixture owner'); assert.equal(detail.summary.authorReference.id, '2468');
  assert.equal(detail.status, null);
});

test('Home paging has board-bound continuation and explicit bounded exhaustion', async () => {
  const first = yamibo.parseHomeV2(serialize(await fixture('board49')), boardUrl(), homeRequest());
  assert.equal(first.complete, false); assert.notEqual(first.nextCursor, null);
  const request = homeRequest('49', 'all', first.nextCursor);
  assert.equal(query(yamibo.buildHomeRequestV2(request)).page, '2');
  const last = yamibo.parseHomeV2(serialize(await fixture('board49page2')), boardUrl('49', 2), request);
  assert.equal(last.complete, true); assert.equal(last.nextCursor, null);
  assert.equal(last.sections[0].items[0].thread.authorReference, null);
  assert.equal(last.sections[0].items[0].thread.replyCount, null);
  failure(yamibo.buildHomeRequestV2(homeRequest('55', 'all', first.nextCursor)), 'cursor-expired');
  failure(yamibo.parseHomeV2(alter(await fixture('board49'), (v) => { v.forum_threadlist.pop(); }), boardUrl(), homeRequest()), 'incomplete');
});

test('Home retains filtered items and terminates short or final physical pages', async () => {
  failure(yamibo.parseHomeV2(serialize(await fixture(`board${'49'}`)), boardUrl('49', 1, '999'), homeRequest('49', '999')), 'invalid-input');
  yamibo.parseHomeV2(serialize(await fixture('board49')), boardUrl(), homeRequest());
  const request = homeRequest('49', '7');
  assert.deepEqual(query(yamibo.buildHomeRequestV2(request)), { module: 'forumdisplay', fid: '49', page: '1', filter: 'typeid', typeid: '7', version: '4' });
  const filtered = alter(await fixture('board49'), (v) => { v.forum_threadlist[1].typeid = '7'; });
  const result = yamibo.parseHomeV2(filtered, boardUrl('49', 1, '7'), request);
  assert.equal(result.complete, false);
  const last = homeRequest('49', '7', result.nextCursor);
  const final = yamibo.parseHomeV2(alter(await fixture('board49page2'), (v) => { v.forum_threadlist[0].typeid = '7'; }), boardUrl('49', 2, '7'), last);
  assert.equal(final.complete, true); assert.equal(final.nextCursor, null); assert.equal(final.sections[0].items.length, 1);
  for (const length of [0, 1]) {
    const short = yamibo.parseHomeV2(alter(filtered, (v) => { v.forum_threadlist = v.forum_threadlist.slice(0, length); }), boardUrl('49', 1, '7'), request);
    assert.equal(short.complete, true); assert.equal(short.nextCursor, null); assert.equal(short.sections[0].items.length, length);
  }
  const fullLast = yamibo.parseHomeV2(alter(filtered, (v) => { v.forum.threads = v.tpp; }), boardUrl('49', 1, '7'), request);
  assert.equal(fullLast.complete, true); assert.equal(fullLast.nextCursor, null); assert.equal(fullLast.sections[0].items.length, 2);
  failure(yamibo.parseHomeV2(serialize(await fixture(`board${'55'}`)), boardUrl('55', 1, '7'), homeRequest('55', '7')), 'invalid-input');
  failure(yamibo.parseHomeV2(serialize(await fixture('board49')), boardUrl('49', 1, '7'), request), 'malformed');
  for (const displayOrder of ['0', '2']) {
    const unknownLabel = alter(await fixture('board49'), (v) => { v.forum_threadlist[0].typeid = '999'; v.forum_threadlist[0].displayorder = displayOrder; });
    const page = yamibo.parseHomeV2(unknownLabel, boardUrl(), homeRequest());
    assert.equal(page.sections[0].items[0].thread.typeId, '999');
    assert.equal(page.sections[0].items[0].thread.typeLabel, null);
    assert.equal(page.sections[0].items[0].thread.pinned, displayOrder !== '0');
    assert.deepEqual(page.filters.find((filter) => filter.id === 'type').options, result.filters.find((filter) => filter.id === 'type').options);
  failure(yamibo.parseHomeV2(serialize(await fixture(`board${'49'}`)), boardUrl('49', 1, '999'), homeRequest('49', '999')), 'invalid-input');
    failure(yamibo.parseHomeV2(unknownLabel, boardUrl('49', 1, '7'), request), 'malformed');
  }
});

test('Home declared board reset obtains fresh types and board-bound continuation without weakening producer admission', async () => {
  const original = yamibo.parseHomeV2(serialize(await fixture('board49')), boardUrl(), homeRequest());
  assert.deepEqual(original.filters.find((filter) => filter.id === 'board').resetFilters, ['type']);
  for (const board of ['55', '60']) {
    const request = homeRequest(board, original.filters.find((filter) => filter.id === 'type').defaultValue);
    assert.equal(query(yamibo.buildHomeRequestV2(request)).typeid, undefined);
    const result = yamibo.parseHomeV2(serialize(await fixture(`board${board}`)), boardUrl(board), request);
    const sourceTypes = Object.keys((await fixture(`board${board}`)).Variables.threadtypes.types);
    assert.deepEqual(result.filters.find((filter) => filter.id === 'type').options.map((option) => option.value), ['all', ...sourceTypes]);
  failure(yamibo.parseHomeV2(serialize(await fixture(`board${board}`)), boardUrl(board, 1, '7'), homeRequest(board, '7')), 'invalid-input');
    failure(yamibo.buildHomeRequestV2(homeRequest(board, 'all', original.nextCursor)), 'cursor-expired');
    if (result.nextCursor !== null) assert.equal(query(yamibo.buildHomeRequestV2(homeRequest(board, 'all', result.nextCursor))).page, '2');
  }
});

test('Home rejects wrong board/thread, conflicting identity, duplicate and oversized evidence', async () => {
  const data = await fixture('board49');
  for (const mutate of [
    (v) => { v.forum.fid = '55'; },
    (v) => { v.page = '2'; },
    (v) => { v.forum_threadlist[0].fid = '55'; },
    (v) => { v.forum_threadlist[1].tid = tid; },
    (v) => { v.forum_threadlist[0].replies = '-1'; },
  ]) failure(yamibo.parseHomeV2(alter(data, mutate), boardUrl(), homeRequest()), 'malformed');
  failure(yamibo.parseHomeV2(alter(data, (v) => { v.forum_threadlist = Array.from({ length: 101 }, () => v.forum_threadlist[0]); }), boardUrl(), homeRequest()), 'capped');
  failure(yamibo.buildHomeRequestV2({ ...homeRequest(), selectedFilters: { board: '49', order: 'guessed' } }), 'invalid-input');
});

test('Account is fresh recognized status, independent from a favorites list', async () => {
  const request = accountRequest();
  assert.deepEqual(yamibo.parseAccountV1(serialize(await fixture('account')), accountUrl(), request), {
    schemaVersion: 1, sourceId, requestId: request.requestId, state: 'authenticated', account: { id: '2468', displayName: 'Fixture account' },
  });
  assert.deepEqual(yamibo.parseAccountV1(serialize(await fixture('anonymous')), accountUrl(), request), {
    schemaVersion: 1, sourceId, requestId: request.requestId, state: 'anonymous', account: null,
  });
  const withoutId = alter(await fixture('account'), (v) => { delete v.member_uid; });
  assert.equal(yamibo.parseAccountV1(withoutId, accountUrl(), request).account.id, null);
  failure(yamibo.parseAccountV1('{"Variables":{}}', accountUrl(), request), 'incomplete');
  failure(yamibo.parseAccountV1(serialize(await fixture('account')), accountUrl().replace(origin, 'https://unreviewed.invalid'), request), 'access-denied');
});

test('Account profile consumes only identity and preserves same-response favorites identity', async () => {
  const request = accountRequest(); const data = await fixture('account');
  const expected = yamibo.parseAccountV1(serialize(data), accountUrl(), request);
  const privateSiblings = alter(data, (v) => {
    v.space = { uid: '9753', username: 'Private synthetic member', email: 'synthetic@example.invalid' };
    v.extcredits = { credits: '999' }; v.auth = 'synthetic-auth'; v.saltkey = 'synthetic-salt'; v.formhash = 'synthetic-token';
    v.unknown = { member_uid: '9753', member_username: 'Not current member' };
  });
  assert.deepEqual(yamibo.parseAccountV1(privateSiblings, accountUrl(), request), expected);
  failure(yamibo.parseAccountV1(alter(privateSiblings, (v) => { delete v.member_uid; delete v.member_username; }), accountUrl(), request), 'incomplete');
  assert.deepEqual(yamibo.parseAccountV1(alter(privateSiblings, (v) => { v.member_uid = '0'; v.member_username = ''; }), accountUrl(), request), {
    schemaVersion: 1, sourceId, requestId: request.requestId, state: 'anonymous', account: null,
  });
  const favorites = serialize(await fixture('favorites'));
  assert.deepEqual(yamibo.parseAccountV1(favorites, favoriteUrl(), request), expected);
  assert.equal(yamibo.parseFavoritesPageV1(favorites, favoriteUrl(), favoritesRequest()).accountId, expected.account.id);
  assert.equal(yamibo.parseFavoriteStateV1(favorites, favoriteUrl(), stateRequest()).accountId, expected.account.id);
  failure(yamibo.parseAccountV1(alter(data, (v) => { v.member = { uid: '9753', username: 'Other' }; }), accountUrl(), request), 'malformed');
  failure(yamibo.parseAccountV1(serialize({ ...data, Message: { messageval: 'server-unavailable', messagestr: '' } }), accountUrl(), request), 'server-unavailable');
  // Public account output is not a substitute for native filtering; these inputs are synthetic only.
  failure(yamibo.parseAccountV1('{"Variables":{"member_uid":"2468","member_username":"Fixture","space":{"x":1,"x":2}}}', accountUrl(), request), 'malformed');
});

test('Account rejects retired preflight and profile selectors or altered query grammar', async () => {
  const response = serialize(await fixture('account'));
  for (const url of [
    apiUrl('forumdisplay', { fid: '49', page: '1' }), boardUrl(), pageUrl(),
    accountUrl().replace('module=profile&version=1', 'version=1&module=profile'),
    accountUrl().replace('version=1', 'version=4'), accountUrl().replace('&version=1', ''),
    accountUrl().replace('module=profile', 'module=pro%66ile'), `${accountUrl()}&`,
    ...['uid=2468', 'username=Fixture', 'page=1', 'module=profile', 'version=1', 'extra=1'].map((query) => `${accountUrl()}&${query}`),
  ]) failure(yamibo.parseAccountV1(response, url, accountRequest()), 'malformed');
  failure(yamibo.parseFavoritesPageV1(response, accountUrl(), favoritesRequest()), 'malformed');
  failure(yamibo.parseFavoriteStateV1(response, accountUrl(), stateRequest()), 'malformed');
  failure(yamibo.parseHomeV2(response, accountUrl(), homeRequest()), 'malformed');
});

test('Flat favorites bind stable account/book/record and expose only the listed activity time as revision', async () => {
  const result = yamibo.parseFavoritesPageV1(serialize(await fixture('favorites')), favoriteUrl(), favoritesRequest());
  assert.equal(result.accountId, '2468'); assert.equal(result.topology, 'flat');
  assert.equal(result.complete, true); assert.equal(result.nextCursor, null);
  assert.equal(result.membershipComplete, true);
  assert.deepEqual(result.items.map((item) => [item.summary.remoteBookId, item.recordId]), [[tid, '7001'], ['86423', '7002']]);
  assert.equal(result.items[0].metadataRevision, 'yamibo1:1791720000');
  const undated = alter(await fixture('favorites'), (v) => { v.list.forEach((item) => { delete item.lastpost; delete item.dateline; }); });
  assert(yamibo.parseFavoritesPageV1(undated, favoriteUrl(), favoritesRequest()).items.every((item) => item.metadataRevision === null));
  failure(yamibo.parseFavoritesPageV1(alter(await fixture('favorites'), (v) => { v.list[0].lastpost = '昨天'; }), favoriteUrl(), favoritesRequest()), 'malformed');
  assert(result.items.every((item) => !('remoteTargetId' in item.summary)));
  const empty = alter(await fixture('favorites'), (v) => { v.count = '0'; v.list = []; });
  assert.deepEqual(yamibo.parseFavoritesPageV1(empty, favoriteUrl(), favoritesRequest()).items, []);
});

test('Favorites retain incomplete paging and cannot change account or infer an empty unrecognized page', async () => {
  const data = await fixture('favorites');
  const first = yamibo.parseFavoritesPageV1(alter(data, (v) => { v.perpage = '1'; v.list = [v.list[0]]; }), favoriteUrl(), favoritesRequest());
  assert.equal(first.complete, false);
  const last = yamibo.parseFavoritesPageV1(alter(data, (v) => { v.perpage = '1'; v.list = [v.list[1]]; }), favoriteUrl(2), favoritesRequest(first.nextCursor));
  assert.equal(last.complete, true); assert.equal(last.nextCursor, null);
  failure(yamibo.parseFavoritesPageV1(alter(data, (v) => { v.member_uid = '9753'; }), favoriteUrl(2), favoritesRequest(first.nextCursor)), 'cursor-expired');
  failure(yamibo.parseFavoritesPageV1(alter(data, (v) => { delete v.list; }), favoriteUrl(), favoritesRequest()), 'malformed');
  const sparse = alter(data, (v) => { v.list.pop(); });
  const sparsePage = yamibo.parseFavoritesPageV1(sparse, favoriteUrl(), favoritesRequest());
  assert.deepEqual(sparsePage.items.map((item) => [item.summary.remoteBookId, item.recordId]), [[tid, '7001']]);
  assert.equal(sparsePage.complete, true); assert.equal(sparsePage.nextCursor, null);
  assert.equal(sparsePage.membershipComplete, false);
  failure(yamibo.parseFavoriteStateV1(sparse, favoriteUrl(), stateRequest('9999')), 'incomplete');
  failure(yamibo.parseFavoritesPageV1(alter(data, (v) => { delete v.member_uid; }), favoriteUrl(), favoritesRequest()), 'incomplete');
});

test('Sparse favorites share usable account, list and positive target evidence from the same response', async () => {
  const fixtureData = await fixture('favorites');
  for (const [count, page, complete] of [[2, 1, true], [3, 1, false], [4, 2, true]]) {
    const response = alter(fixtureData, (v) => { v.count = String(count); v.perpage = '2'; v.page = String(page); v.list = [v.list[0]]; });
    const url = favoriteUrl(page);
    const account = yamibo.parseAccountV1(response, url, accountRequest());
    assert.equal(account.state, 'authenticated'); assert.equal(account.account.id, '2468');
    const request = favoritesRequest(page === 1 ? null : `ym1:favorites:2468:${page}`);
    const list = yamibo.parseFavoritesPageV1(response, url, request);
    assert.equal(list.accountId, account.account.id);
    assert.deepEqual(list.items.map((item) => [item.summary.remoteBookId, item.recordId]), [[tid, '7001']]);
    assert.equal(list.complete, complete);
    assert.equal(list.nextCursor, complete ? null : 'ym1:favorites:2468:2');
    assert.deepEqual(yamibo.parseFavoriteStateV1(response, url, stateRequest()), {
      sourceId, requestId: 'state-1', bookId: tid, accountId: account.account.id, observedPresent: true, recordId: list.items[0].recordId, complete: true,
    });
    failure(yamibo.parseFavoriteStateV1(response, url, stateRequest('9999')), 'incomplete');
  }
});

test('Favorite state is the seven-field account/book/record proof, not a write outcome', async () => {
  const data = serialize(await fixture('favorites'));
  assert.deepEqual(yamibo.parseFavoriteStateV1(data, favoriteUrl(), stateRequest()), {
    sourceId, requestId: 'state-1', bookId: tid, accountId: '2468', observedPresent: true, recordId: '7001', complete: true,
  });
  assert.deepEqual(yamibo.parseFavoriteStateV1(data, favoriteUrl(), stateRequest('9999')), {
    sourceId, requestId: 'state-1', bookId: '9999', accountId: '2468', observedPresent: false, recordId: null, complete: true,
  });
  const partial = alter(data, (v) => { v.perpage = '1'; v.list = [v.list[0]]; });
  assert.deepEqual(yamibo.parseFavoriteStateV1(partial, favoriteUrl(), stateRequest()), {
    sourceId, requestId: 'state-1', bookId: tid, accountId: '2468', observedPresent: true, recordId: '7001', complete: true,
  });
  assert.equal(yamibo.parseFavoriteStateV1(partial, favoriteUrl(), stateRequest('9999')).observedPresent, null);
  const second = alter(partial, (v) => { v.page = '2'; });
  assert.deepEqual(yamibo.parseFavoriteStateV1(second, favoriteUrl(2), stateRequest()), {
    sourceId, requestId: 'state-1', bookId: tid, accountId: '2468', observedPresent: true, recordId: '7001', complete: true,
  });
  assert.equal(yamibo.parseFavoriteStateV1(second, favoriteUrl(2), stateRequest('9999')).complete, false);
  const sparse = alter(data, (v) => { v.list = [v.list[0]]; });
  assert.equal(yamibo.parseFavoriteStateV1(sparse, favoriteUrl(), stateRequest()).observedPresent, true);
  failure(yamibo.parseFavoriteStateV1(sparse, favoriteUrl(), stateRequest('9999')), 'incomplete');
  const noRecord = alter(data, (v) => { delete v.list[0].favid; });
  assert.equal(yamibo.parseFavoriteStateV1(noRecord, favoriteUrl(), stateRequest()).complete, false);
  failure(yamibo.parseFavoriteStateV1(data, favoriteUrl(), stateRequest(tid, '9753')), 'access-denied');
});

test('Favorites reject contradictory record/book/account evidence and duplicates', async () => {
  const data = await fixture('favorites');
  for (const mutate of [
    (v) => { v.list[0].tid = '9999'; },
    (v) => { v.list[1].tid = tid; },
    (v) => { v.list[1].favId = '7001'; },
  ]) failure(yamibo.parseFavoritesPageV1(alter(data, mutate), favoriteUrl(), favoritesRequest()), 'malformed');
  failure(yamibo.parseFavoriteStateV1(alter(data, (v) => { v.list[0].uid = '9753'; }), favoriteUrl(), stateRequest()), 'access-denied');
});

test('Favorites omit bad title/book rows without losing valid membership or inventing absence', async () => {
  const raw = await fixture('favorites');
  for (const patch of [{ title: ' ' }, { id: 'not-a-book', tid: 'not-a-book' }]) {
    const changed = alter(raw, (v) => { Object.assign(v.list[1], patch); });
    const page = yamibo.parseFavoritesPageV1(changed, favoriteUrl(), favoritesRequest());
    assert.deepEqual(page.items.map((item) => item.summary.remoteBookId), [tid]);
    assert.equal(page.complete, true); assert.equal(page.nextCursor, null);
    assert.equal(page.membershipComplete, false);
    assert.equal(yamibo.parseFavoriteStateV1(changed, favoriteUrl(), stateRequest()).observedPresent, true);
    failure(yamibo.parseFavoriteStateV1(changed, favoriteUrl(), stateRequest('9999')), 'incomplete');
  }
  const continuedRaw = alter(raw, (v) => { v.count = '3'; v.perpage = '2'; v.list[1].subject = ''; });
  const continued = yamibo.parseFavoritesPageV1(continuedRaw, favoriteUrl(), favoritesRequest());
  assert.deepEqual(continued.items.map((item) => item.summary.remoteBookId), [tid]);
  assert.equal(continued.complete, false); assert.equal(continued.nextCursor, 'ym1:favorites:2468:2');
  assert.equal(yamibo.parseFavoriteStateV1(continuedRaw, favoriteUrl(), stateRequest()).observedPresent, true);
  failure(yamibo.parseFavoriteStateV1(continuedRaw, favoriteUrl(), stateRequest('9999')), 'incomplete');
  const later = alter(continuedRaw, (v) => { v.page = '2'; v.perpage = '1'; v.list = [v.list[1]]; });
  failure(yamibo.parseFavoriteStateV1(later, favoriteUrl(2), stateRequest('9999')), 'incomplete');
});

test('bounded owner evidence requires explicit filtered totals and includes final owner discussion', async () => {
  const request = (ownerPage) => accountRequest({ requestId: `boundary-${ownerPage}`, remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage });
  const url = (page) => `${pageUrl(page)}&authorid=2468`;
  const first = alter(await threadFixture(1), (v) => { v.totalpage = '2'; v.postlist = v.postlist.filter((p) => p.authorid === '2468'); });
  const terminal = alter(await threadFixture(2), (v) => { v.postlist = v.postlist.filter((p) => p.authorid === '2468'); });
  const built = yamibo.buildForumBoundaryRequestV1(request(1));
  assert.deepEqual(built.query.map(({ name }) => name), ['module', 'tid', 'page', 'authorid', 'version']);
  assert.equal(yamibo.parseForumBoundaryV1(first, url(1), request(1)).ownerPages, 2);
  const last = yamibo.parseForumBoundaryV1(terminal, url(2), request(2));
  assert.equal(last.lastPid, '9006'); assert.equal(last.kind, 'lastOwner');
  failure(yamibo.parseForumBoundaryV1(alter(first, (v) => { delete v.totalpage; }), url(1), request(1)), 'incomplete');
  failure(yamibo.parseForumBoundaryV1(terminal, pageUrl(2), request(2)), 'malformed');
  failure(yamibo.parseForumBoundaryV1(alter(terminal, (v) => { v.postlist[1].authorid = '9753'; }), url(2), request(2)), 'malformed');
  // Even explicit totals cannot make an original/earlier owner batch belong to owner page 2.
  failure(yamibo.parseForumBoundaryV1(alter(first, (v) => { v.page = '2'; }), url(2), request(2)), 'incomplete');
  failure(yamibo.parseForumBoundaryV1(alter(terminal, (v) => { v.postlist[0].number = '3'; }), url(2), request(2)), 'incomplete');
  for (const unavailable of [undefined, null, '']) {
    const floorless = alter(terminal, (v) => { for (const post of v.postlist) post.number = post.position = post.floor = unavailable; });
    failure(yamibo.parseForumBoundaryV1(floorless, url(2), request(2)), 'incomplete');
  }
});

test('owner-filtered responses without totalpage derive the filtered total from their own rewritten reply count', async () => {
  const request = (ownerPage) => accountRequest({ requestId: `boundary-r${ownerPage}`, remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage });
  const url = (page) => `${pageUrl(page)}&authorid=2468`;
  // Site shape: no page/totalpage; thread.replies is the filtered post count minus one.
  const owner = async (page, count, replies = '3') => alter(await threadFixture(1), (v) => {
    delete v.page; delete v.totalpage; v.ppp = '2'; v.thread.replies = replies;
    const base = v.postlist.find((p) => p.authorid === '2468');
    v.postlist = Array.from({ length: count }, (_, i) => ({ ...base, pid: String(9100 + (page - 1) * 2 + i), number: String((page - 1) * 2 + i + 1) }));
  });
  const first = yamibo.parseForumBoundaryV1(await owner(1, 2), url(1), request(1));
  assert.equal(first.ownerPages, 2); assert.equal(first.kind, 'lastOwner');
  const last = yamibo.parseForumBoundaryV1(await owner(2, 2), url(2), request(2));
  assert.equal(last.ownerPages, 2); assert.equal(last.lastPid, '9103');
  // The derived total must agree with the observed page: short middle or long/short terminal pages are not proof.
  failure(yamibo.parseForumBoundaryV1(await owner(1, 1), url(1), request(1)), 'incomplete');
  failure(yamibo.parseForumBoundaryV1(await owner(2, 1), url(2), request(2)), 'incomplete');
  failure(yamibo.parseForumBoundaryV1(await owner(2, 2, '2'), url(2), request(2)), 'incomplete');
  failure(yamibo.parseForumBoundaryV1(await owner(1, 2, '-1'), url(1), request(1)), 'malformed');
  failure(yamibo.parseForumBoundaryV1(await owner(3, 2), url(3), request(3)), 'malformed');
  // Matching terminal arithmetic is not owner-page lineage: replayed first batches still fail.
  failure(yamibo.parseForumBoundaryV1(await owner(1, 2), url(2), request(2)), 'incomplete');
  failure(yamibo.parseForumBoundaryV1(alter(await owner(2, 2), (v) => { v.postlist[0].number = '2'; }), url(2), request(2)), 'incomplete');
  // An inflated count has the same terminal remainder as this earlier one-post batch.
  failure(yamibo.parseForumBoundaryV1(await owner(2, 1, '4'), url(3), request(3)), 'incomplete');
});

test('one-page owner boundary retains the terminal PID when its original has no floor aliases', async () => {
  const request = accountRequest({ requestId: 'boundary-floorless', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 1 });
  const raw = await threadFixture(1);
  for (const unavailable of [undefined, null, '']) {
    const response = alter(raw, (v) => {
      delete v.page; v.thread.replies = '1'; v.postlist = v.postlist.filter((post) => post.authorid === '2468');
      v.postlist[0].number = v.postlist[0].position = v.postlist[0].floor = unavailable;
    });
    assert.deepEqual(yamibo.parseForumBoundaryV1(response, `${pageUrl()}&authorid=2468`, request), {
      schemaVersion: 1, sourceId, requestId: request.requestId, remoteBookId: tid, threadId: tid, ownerId: '2468',
      ownerPage: 1, ownerPages: 1, lastPid: '9003', kind: 'lastOwner',
    });
  }
});

test('floorless original does not relax owner identity, supplied floor evidence or known-floor ordering', async () => {
  const request = accountRequest({ requestId: 'boundary-floor-trust', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 1 });
  const response = alter(await threadFixture(1), (v) => {
    v.thread.replies = '1'; v.postlist = v.postlist.filter((post) => post.authorid === '2468'); delete v.postlist[0].number;
  });
  for (const mutate of [
    (v) => { delete v.thread.authorid; },
    (v) => { v.thread.authorid = '9753'; },
    (v) => { v.postlist[0].authorid = '9753'; },
    (v) => { delete v.postlist[0].authorid; },
    (v) => { v.postlist[0].tid = '123'; },
    (v) => { v.postlist[0].position = '2'; v.postlist[0].floor = '3'; },
    (v) => { v.postlist[0].floor = '0'; },
    (v) => { v.postlist[0].position = 'bad'; },
    (v) => { v.postlist[0].floor = {}; },
    (v) => { v.postlist[0].number = ''; v.postlist[0].floor = {}; },
    (v) => { v.postlist[1].number = '1'; },
    (v) => { v.postlist[0].number = '1'; v.postlist[1].number = '1'; },
    (v) => { v.postlist.push({ ...v.postlist[1], pid: '9007', number: '2' }); v.thread.replies = '2'; },
    (v) => { v.postlist.push({ ...v.postlist[1], pid: '9007' }); v.thread.replies = '2'; },
  ]) failure(yamibo.parseForumBoundaryV1(alter(response, mutate), `${pageUrl()}&authorid=2468`, request), 'malformed');
  for (const mutate of [
    (v) => { v.postlist[0].number = '2'; },
    (v) => { v.postlist[0].number = ''; v.postlist[0].position = '2'; },
    (v) => { v.postlist[0].message = null; },
  ]) failure(yamibo.parseForumBoundaryV1(alter(response, mutate), `${pageUrl()}&authorid=2468`, request), 'incomplete');
});

test('Unfinished UI anchors cannot swallow neighboring starts or split an explicit inline end label', async () => {
  const raw = alter(await threadFixture(1), (v) => {
    const ui = '<a title=">" class="post-actions" href="#pid9002">Menu';
    v.postlist[0].message = '<a href="#pid9001">Start</a><a href="#pid9005">Unfinished' + ui +
      '<blockquote><a href="#pid9006">Quoted</a></blockquote><a href="#pid9004">Next</a>' +
      '<a href="#pid9003">正文<span class="pstatus"></span>完结</a>' + ui;
  });
  const page = yamibo.parseForumPageV3(raw, pageUrl(), forumRequest());
  assert.deepEqual(page.candidates.map((c) => c.startPid), ['9001', '9004']);
  assert.deepEqual(yamibo.parseDirectory(raw, tid, 'forumCatalogue').chapters.map((c) => c.title), ['Start', 'Next']);
  const filtered = alter(raw, (v) => { v.postlist = v.postlist.filter((p) => p.authorid === '2468'); });
  const request = accountRequest({ remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 1 });
  const end = yamibo.parseForumBoundaryV1(filtered, `${pageUrl()}&authorid=2468`, request);
  assert.equal(end.kind, 'explicitEnd'); assert.equal(end.lastPid, '9003');
});

test('reliable explicit end link wins without inventing a filtered total or catalogue start', async () => {
  const raw = alter(await threadFixture(1), (v) => {
    delete v.postlist[0].number;
    v.postlist[0].message += '<!-- <a href="#pid9002">全文完</a> --><span title="<a href=\'#pid9003\'>全文完</a>"></span>' +
      '<a title="1 > 0" href="forum.php?mod=redirect&goto=findpost&ptid=86420&pid=9004">正文已完结</a>';
  });
  const filtered = alter(raw, (v) => { v.postlist = v.postlist.filter((p) => p.authorid === '2468'); });
  const request = accountRequest({ requestId: 'boundary-explicit', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 1 });
  const end = yamibo.parseForumBoundaryV1(filtered, `${pageUrl()}&authorid=2468`, request);
  assert.equal(end.kind, 'explicitEnd'); assert.equal(end.lastPid, '9004'); assert.equal(end.ownerPages, null);
  const page = yamibo.parseForumPageV3(raw, pageUrl(), forumRequest());
  assert(!page.candidates.some((c) => c.label === '正文已完结'));
  for (const href of [
    'forum.php?mod=viewthread&tid=123&pid=9004',
    'forum.php?mod=viewthread&tid=86420&pid=9004#pid9005',
    'forum.php?mod=viewthread&tid=86420&pid=9004&authorid=2468',
  ]) {
    const untrusted = alter(filtered, (v) => { v.postlist[0].message = `<a href="${href}">正文已完结</a>`; });
    failure(yamibo.parseForumBoundaryV1(untrusted, `${pageUrl()}&authorid=2468`, request), 'incomplete');
  }
  for (const marker of ['Quote123', 'SIGNATURE-area', 'UserAvatar', 'PSTATUS-note', 'POST-ACTIONS-menu', 'post_action', 'postaction']) {
    const excluded = alter(filtered, (v) => { v.postlist[0].message = `<p>Owner introduction.</p><div id="${marker}"><a href="#pid9004">正文已完结</a></div>`; });
    failure(yamibo.parseForumBoundaryV1(excluded, `${pageUrl()}&authorid=2468`, request), 'incomplete');
  }
});

test('later physical page without Variables.page is admitted only when its own floors prove the requested page', async () => {
  // Site shape: pages after 1 omit `page`/`totalpage`; replies + ppp still give the physical count.
  // Full occupancy retains the existing known-floor window proof without inventing its unknown floor.
  const later = async (mutate = () => {}) => alter(await threadFixture(2), (v) => { delete v.page; delete v.totalpage; v.postlist[2].number = '6'; mutate(v); });
  const page = yamibo.parseForumPageV3(await later(), pageUrl(2), forumRequest(2));
  assert.equal(page.physicalPage, 2); assert.equal(page.document.identity.contentId, `thread-${tid}-page-2`);
  assert.deepEqual(page.document.blocks.map((post) => post.floor), [4, undefined, 6]);
  // A page-1 body served for a page-2 request (silent clamp) must not borrow the requested number.
  failure(yamibo.parseForumPageV3(await later((v) => { v.postlist.forEach((post, i) => { post.number = String(i + 1); }); }), pageUrl(2), forumRequest(2)), 'malformed');
  failure(yamibo.parseForumPageV3(await later((v) => { v.postlist.forEach((post) => { delete post.number; delete post.position; }); }), pageUrl(2), forumRequest(2)), 'malformed');
  failure(yamibo.parseForumPageV3(await later((v) => { v.postlist[0].number = '3'; }), pageUrl(2), forumRequest(2)), 'malformed');
  // A later page cannot borrow an earlier page number either, even with a full expected batch.
  const substituted = await later((v) => { v.thread.replies = '8'; v.postlist.forEach((post, i) => { post.number = String(i + 7); }); });
  failure(yamibo.parseForumPageV3(substituted, pageUrl(2), forumRequest(2)), 'malformed');
  failure(yamibo.parseForumPageV3(substituted, pageUrl(2), postRequest('9004', 2)), 'malformed');
  // Deleted floors remain gaps inside the same position-mode window; they do not shift later floors in.
  const gap = await later((v) => { v.postlist = [v.postlist[0], v.postlist[2]]; });
  const complete = yamibo.parseForumPageV3(gap, pageUrl(2), forumRequest(2));
  assert.equal(complete.physicalPage, 2); assert.equal(complete.pageComplete, true);
  assert.equal(complete.threadEnd, true); assert.equal(complete.nextPhysicalPage, null);
  assert.deepEqual(complete.document.blocks.map((post) => [post.postId, post.floor]), [['9004', 4], ['9006', 6]]);
  failure(yamibo.parseForumPageV3(alter(gap, (v) => { delete v.postlist[1].number; }), pageUrl(2), forumRequest(2)), 'malformed');
});

// Sanitized response shapes: nominal positions are topology, not visible row totals.
const visibleWindow = async (floors, replies = '7', perPage = '20') => alter(await threadFixture(1), (v) => {
  delete v.page; delete v.totalpage; v.ppp = perPage; v.thread.replies = replies;
  v.postlist = floors.map((floor, index) => ({ pid: String(9301 + index), tid, authorid: '2468', author: 'Fixture owner',
    first: index === 0 ? '1' : '0', ...(floor === null ? {} : { number: String(floor) }), message: `<p>Synthetic visible row ${index + 1}.</p>` }));
});

// Independently authored rows reproduce only the observed floor geometry, not site content or IDs.
const reorderedFirstWindow = async () => alter(await visibleWindow([1, 19, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20], '46'), (v) => {
  for (const post of v.postlist) post.pid = String(9400 + Number(post.number));
});

test('Full known first window preserves all twenty reordered source rows, bodies and actual floors', async () => {
  const response = await reorderedFirstWindow(); const listed = JSON.parse(response).Variables.postlist;
  const expected = listed.map((post, index) => [post.pid, post.authorid, Number(post.number), [['paragraph', `Synthetic visible row ${index + 1}.`]]]);
  for (const request of [forumRequest(), postRequest('9419', 1)]) {
    const result = yamibo.parseForumPageV3(response, pageUrl(), request);
    assert.equal(result.schemaVersion, 3); assert.equal(result.physicalPage, 1); assert.equal(result.pageComplete, true);
    assert.equal(result.nextPhysicalPage, 2); assert.equal(result.threadEnd, false);
    assert.deepEqual(result.document.blocks.map((post) => [post.postId, post.authorId, post.floor, post.blocks.map((block) => [block.kind, block.text])]), expected);
    assert.deepEqual(result.document.anchors.map((anchor) => [anchor.id, anchor.blockId]), listed.map((post) => [`pid${post.pid}`, `post-${post.pid}`]));
    assert.deepEqual(result.postOrder, Array.from({ length: 20 }, (_, index) => String(9401 + index)));
    assert.equal(result.document.contentDigest, createHash('sha256').update(serialize(result.document.blocks)).digest('hex'));
  }
});

test('Forum V3 adds order evidence without mutating immutable V2 output shape', async () => {
  for (const response of [await threadFixture(1), await reorderedFirstWindow()]) {
    const legacy = yamibo.parseForumPageV2(response, pageUrl(), forumRequest());
    const current = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.equal(legacy.schemaVersion, 2); assert.equal(current.schemaVersion, 3);
    assert.equal(Object.hasOwn(legacy, 'postOrder'), false);
    const { postOrder, ...base } = current;
    assert.equal(postOrder.length, current.document.blocks.length);
    assert.deepEqual(legacy, { ...base, schemaVersion: 2 });
  }
});

test('Reordered highest ordinary floor retains every admitted physical row and PID target', async () => {
  for (const floors of [[1, 3, 2], [1, 20, ...Array.from({ length: 18 }, (_, index) => index + 2)]]) {
    const response = await visibleWindow(floors, String(floors.length - 1), String(floors.length));
    const listed = JSON.parse(response).Variables.postlist;
    for (const request of [forumRequest(), postRequest(listed[1].pid, 1)]) {
      const page = yamibo.parseForumPageV3(response, pageUrl(), request);
      assert.equal(page.pageComplete, true);
      assert.deepEqual(page.document.blocks.map((post) => [post.postId, post.floor]), listed.map((post) => [post.pid, Number(post.number)]));
      assert.deepEqual(page.document.blocks.map((post) => post.blocks[0].text), listed.map((_, index) => `Synthetic visible row ${index + 1}.`));
    }
    assert.deepEqual(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks.map((post) => post.postId), listed.map((post) => post.pid));
  }
});

test('Complete ordinary window excludes only independently displaced outside-floor copies', async () => {
  const response = await visibleWindow([1, 50, ...Array.from({ length: 19 }, (_, index) => index + 2)], '59', '20');
  const listed = JSON.parse(response).Variables.postlist;
  const ordinary = listed.filter((post) => post.number !== '50');
  const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(page.pageComplete, true); assert.equal(page.nextPhysicalPage, 2);
  assert.deepEqual(page.document.blocks.map((post) => [post.postId, post.floor]), ordinary.map((post) => [post.pid, Number(post.number)]));
  assert.deepEqual(page.postOrder, ordinary.map((post) => post.pid));
  assert.deepEqual(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks.map((post) => post.postId), ordinary.map((post) => post.pid));
  failure(yamibo.parseForumPageV3(response, pageUrl(), postRequest(listed[1].pid, 1)), 'malformed');
});

test('Complete reordered owner window selects greatest actual floor rather than final source row', async () => {
  const response = await visibleWindow([1, 8, 3, 6], '3', '20');
  const listed = JSON.parse(response).Variables.postlist;
  const request = accountRequest({ requestId: 'boundary-reordered', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 1 });
  const url = `${pageUrl()}&authorid=2468`;
  for (const body of [response, alter(response, (v) => { v.totalpage = '1'; })]) {
    const boundary = yamibo.parseForumBoundaryV1(body, url, request);
    assert.equal(boundary.ownerPages, 1); assert.equal(boundary.kind, 'lastOwner');
    assert.equal(boundary.lastPid, listed[1].pid); assert.notEqual(boundary.lastPid, listed.at(-1).pid);
  }
  for (const mutation of [
    (v) => { v.postlist[2].number = '8'; },
    (v) => { delete v.postlist[2].number; },
    (v) => { delete v.postlist[0].number; },
    (v) => { v.postlist[1].authorid = '9753'; },
    (v) => { v.thread.replies = '4'; },
    (v) => { v.totalpage = '2'; },
  ]) failure(yamibo.parseForumBoundaryV1(alter(response, mutation), url, request), 'malformed');
});

test('terminal owner pages retain pinned rows without using abnormal floors as chronological ends', async () => {
  const request = accountRequest({ requestId: 'boundary-pinned-later', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 2 });
  for (const pinFloor of ['99', '4294967295', '9999999999']) {
    const response = alter(await visibleWindow([1, 2], '4', '3'), (v) => {
      v.page = '2'; v.totalpage = '2';
      v.postlist[0].number = pinFloor;
      v.postlist[1].number = '6';
    });
    const listed = JSON.parse(response).Variables.postlist;
    const result = yamibo.parseForumBoundaryV1(response, `${pageUrl(2)}&authorid=2468`, request);
    assert.equal(result.kind, 'lastOwner'); assert.equal(result.ownerPage, 2); assert.equal(result.ownerPages, 2);
    assert.equal(result.lastPid, listed.at(-1).pid);
    failure(yamibo.parseForumBoundaryV1(alter(response, (v) => { v.postlist[0].authorid = '9753'; }), `${pageUrl(2)}&authorid=2468`, request), 'malformed');
  }
});

test('single-page sparse and pinned threads preserve every source row despite high or nonconsecutive floors', async () => {
  for (const floors of [[1, 2, 5, 12], [1, 12, 2, 5], [1, 30, 2, 5], [1, 21]]) {
    const response = await visibleWindow(floors);
    const listed = JSON.parse(response).Variables.postlist;
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.equal(page.pageComplete, true); assert.equal(page.threadEnd, true); assert.equal(page.nextPhysicalPage, null);
    assert.deepEqual(page.document.blocks.map((post) => [post.postId, post.floor]), listed.map((post) => [post.pid, Number(post.number)]));
    assert.deepEqual(new Set(page.postOrder), new Set(listed.map((post) => post.pid)));
  }
  for (const floors of [[2, 5, 12], [1, 5, 5]]) {
    failure(yamibo.parseForumPageV3(await visibleWindow(floors), pageUrl(), forumRequest()), 'malformed');
  }
  failure(yamibo.parseForumPageV3(alter(await visibleWindow([1]), (v) => { v.postlist = []; }), pageUrl(), forumRequest()), 'empty-content');
});

test('explicit multi-page sparse pinned windows retain all rows without relaxing ordinary floor order', async () => {
  const response = alter(await visibleWindow([1, 30, 2, 5], '46'), (v) => { v.page = '1'; });
  const listed = JSON.parse(response).Variables.postlist;
  for (const request of [forumRequest(), postRequest(listed[1].pid, 1)]) {
    const result = yamibo.parseForumPageV3(response, pageUrl(), request);
    assert.equal(result.pageComplete, true); assert.equal(result.threadEnd, false); assert.equal(result.nextPhysicalPage, 2);
    assert.deepEqual(result.document.blocks.map((post) => [post.postId, post.floor]), listed.map((post) => [post.pid, Number(post.number)]));
    assert.deepEqual(result.postOrder, listed.map((post) => post.pid));
  }
  for (const mutate of [
    (v) => { delete v.page; },
    (v) => { v.page = '2'; },
    (v) => { delete v.postlist[0].number; },
    (v) => { v.postlist[2].number = '5'; v.postlist[3].number = '2'; },
    (v) => { v.postlist[3].number = '30'; },
    (v) => { v.postlist[3].pid = v.postlist[1].pid; },
    (v) => { v.postlist[1].tid = '999'; },
  ]) failure(yamibo.parseForumPageV3(alter(response, mutate), pageUrl(), forumRequest()), 'malformed');
});

test('Post order is independent exact chronology for all authors and valid unknown floors', async () => {
  const pids = ['9007199254740993', '10', '9007199254740992', '2'];
  const response = alter(await visibleWindow([1, null, 3, 4], '3', '4'), (v) => {
    v.page = '1';
    v.postlist.forEach((post, index) => { post.pid = pids[index]; });
    v.postlist[1].authorid = '9753'; v.postlist[1].author = 'Fixture reader';
    v.postlist[0].message += '<a href="#pid10">Nonowner exclusive delimiter</a>';
  });
  const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(page.document.blocks.map((post) => post.postId), pids);
  assert.deepEqual(page.document.blocks.map((post) => post.floor), [1, undefined, 3, 4]);
  assert.deepEqual(page.postOrder, ['2', '10', '9007199254740992', '9007199254740993']);
  assert.deepEqual(new Set(page.postOrder), new Set(pids));
  assert.equal(page.document.blocks[1].authorId, '9753');
  assert.equal(page.candidates[0].startPid, '10');
  assert.equal(page.document.contentDigest, createHash('sha256').update(serialize(page.document.blocks)).digest('hex'));
  const omittedImage = alter(response, (v) => { v.postlist[2].message = '<img src="javascript:invalid">'; });
  const withoutImage = yamibo.parseForumPageV3(omittedImage, pageUrl(), forumRequest());
  assert.deepEqual(withoutImage.document.blocks.map((post) => post.postId), [pids[0], pids[1], pids[3]]);
  assert.deepEqual(withoutImage.postOrder, ['2', '10', '9007199254740993']);
  assert(!serialize(withoutImage.document).includes('javascript:'));
});

test('Reordered full first window preserves raw listed-second catalogue provenance and authored link order', async () => {
  const response = alter(await reorderedFirstWindow(), (v) => {
    v.postlist[1].message += `<a href="forum.php?mod=viewthread&tid=${tid}&page=1&pid=9403">Authored first chapter</a><a href="forum.php?mod=viewthread&tid=${tid}&page=1&pid=9402">Authored second chapter</a>`;
    v.postlist[2].message += '<a href="#pid9404">Later discovery source</a>';
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.catalogueSource, { kind: 'listedSecond', postId: '9419', authorId: '2468', listedIndex: 1, floor: 19 });
  assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.label, entry.provenancePostId, entry.displayOrder]), [
    ['9403', 'Authored first chapter', '9419', 0], ['9402', 'Authored second chapter', '9419', 1],
  ]);
  assert.deepEqual(result.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias').map((entry) => entry.postId), ['9403', '9402']);
  assert.deepEqual(result.document.blocks.slice(0, 3).map((post) => [post.postId, post.floor]), [['9401', 1], ['9419', 19], ['9402', 2]]);
});

test('A floor-order violation still rejects sparse, unknown, duplicate, foreign-floor and later windows', async () => {
  const response = await reorderedFirstWindow();
  for (const change of [
    (v) => { v.postlist.splice(10, 1); }, // Missing floor 10: source rows no longer cover the first window.
    (v) => { delete v.postlist[10].number; }, // Full count alone cannot prove an unknown floor.
    (v) => { v.postlist[10].number = '9'; }, // Distinct PIDs do not make duplicate floors complete coverage.
    (v) => { v.postlist.at(-1).number = '21'; }, // Full count with floor 20 missing and an outside floor is not coverage.
  ]) failure(yamibo.parseForumPageV3(alter(response, change), pageUrl(), forumRequest()), 'malformed');
  const later = alter(response, (v) => { for (const post of v.postlist) post.number = String(Number(post.number) + 20); });
  failure(yamibo.parseForumPageV3(later, pageUrl(2), forumRequest(2)), 'malformed');
});

test('Seven visible owner rows complete one whole-thread window despite eight nominal positions', async () => {
  const response = await visibleWindow([1, 2, 3, 4, 5, 6, 7]);
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.threadEnd, true); assert.equal(result.nextPhysicalPage, null);
  assert.deepEqual(result.document.blocks.map((post) => [post.postId, post.authorId, post.floor]),
    Array.from({ length: 7 }, (_, index) => [String(9301 + index), '2468', index + 1]));
  assert.equal(result.document.anchors.length, 7); assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.coverEvidence, { state: 'absent' });
  assert.deepEqual(result.navigation.catalogueEntries.map((entry) => entry.physicalPage), [1]);
  assert.equal(yamibo.parseForumPageV3(response, pageUrl(), postRequest('9307', 1)).pageComplete, true);
  failure(yamibo.parseForumPageV3(response, pageUrl(), postRequest('9308', 1)), 'malformed');
});

test('One visible original exhausts real discovery sources and proves cover absence without a nominal second row', async () => {
  const response = await visibleWindow([1]);
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.threadEnd, true); assert.equal(result.nextPhysicalPage, null);
  assert.deepEqual(result.document.blocks.map((post) => [post.postId, post.floor]), [['9301', 1]]);
  assert.equal(result.candidatesComplete, true); assert.deepEqual(result.candidates, []); assert.equal(result.catalogueSource, null);
  assert.deepEqual(result.coverEvidence, { state: 'absent' });
  const linked = alter(response, (v) => { v.postlist[0].message += '<a href="#pid9301">Actual visible chapter link</a>'; });
  const withLink = yamibo.parseForumPageV3(linked, pageUrl(), forumRequest());
  assert.equal(withLink.candidatesComplete, true); assert.deepEqual(withLink.coverEvidence, { state: 'absent' });
  assert.deepEqual(withLink.catalogueSource, { kind: 'first', postId: '9301', authorId: '2468', listedIndex: 0, floor: 1 });
  assert.deepEqual(withLink.candidates, [{ entryId: 'candidate-9301', label: 'Actual visible chapter link', startPid: '9301', provenancePostId: '9301', displayOrder: 0, nextStartPid: null }]);
  const ambiguous = alter(response, (v) => { v.postlist[0].message += `<a href="forum.php?mod=viewthread&tid=${tid}&page=2&pid=9302">Contradictory page nomination</a>`; });
  assert.equal(yamibo.parseForumPageV3(ambiguous, pageUrl(), forumRequest()).candidatesComplete, true);
  const unknownWindow = alter(response, (v) => { v.ppp = '3'; delete v.postlist[0].number; });
  failure(yamibo.parseForumPageV3(unknownWindow, pageUrl(), forumRequest()), 'malformed');
});

test('Internal nominal position gaps preserve every visible PID and its original source floor', async () => {
  const response = await visibleWindow([1, 3, 4, 7, 8]);
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.threadEnd, true);
  assert.deepEqual(result.document.blocks.map((post) => [post.postId, post.floor]), [['9301', 1], ['9302', 3], ['9303', 4], ['9304', 7], ['9305', 8]]);
  assert.equal(result.document.contentDigest, createHash('sha256').update(serialize(result.document.blocks)).digest('hex'));
  const unknown = yamibo.parseForumPageV3(await visibleWindow([1, null, 8]), pageUrl(), forumRequest());
  assert.equal(unknown.pageComplete, true); assert.equal(unknown.document.blocks[1].floor, undefined);
});

test('Sparse completion requires physical identity rather than nominal occupancy or a guessed page', async () => {
  const response = await visibleWindow([1, 3], '7', '3');
  const first = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(first.pageComplete, true); assert.equal(first.nextPhysicalPage, 2); assert.equal(first.threadEnd, false);
  for (const floors of [[1, null], [1, 4]]) {
    failure(yamibo.parseForumPageV3(await visibleWindow(floors, '7', '3'), pageUrl(), forumRequest()), 'malformed');
  }
  // Explicit source page identity admits this sparse page; its unknown floor is not invented.
  const explicit = alter(response, (v) => { v.page = '1'; delete v.postlist[1].number; });
  assert.equal(yamibo.parseForumPageV3(explicit, pageUrl(), forumRequest()).pageComplete, true);
  failure(yamibo.parseForumPageV3(alter(response, (v) => { v.page = '2'; }), pageUrl(), forumRequest()), 'malformed');
  failure(yamibo.parseForumPageV3(response.slice(0, -1), pageUrl(), forumRequest()), 'malformed');
  failure(yamibo.parseForumPageV3(await visibleWindow([1, 2, 3], '1'), pageUrl(), forumRequest()), 'malformed');
  failure(yamibo.parseForumPageV3(alter(response, (v) => { v.totalpage = '2'; }), pageUrl(), forumRequest()), 'malformed');
  const later = alter(await threadFixture(2), (v) => { v.postlist.pop(); });
  const explicitLater = yamibo.parseForumPageV3(later, pageUrl(2), forumRequest(2));
  assert.equal(explicitLater.pageComplete, true); assert.equal(explicitLater.threadEnd, true);
  assert.deepEqual(explicitLater.document.blocks.map((post) => [post.postId, post.floor]), [['9004', 4], ['9005', undefined]]);
  // The historical exact-count explicit page retains floor 9, but it cannot prove a newly admitted sparse window.
  const outsideLater = alter(await threadFixture(2), (v) => { v.postlist.splice(1, 1); });
  failure(yamibo.parseForumPageV3(outsideLater, pageUrl(2), forumRequest(2)), 'malformed');
});

test('Physical forum initial page1 produces canonical full Reader-v2 plus navigation from the same response', async () => {
  const response = await threadFixture(1); const request = forumRequest();
  const network = yamibo.buildForumPageRequestV1(request);
  assert.equal(network.cache, 'network-only'); assert.equal(network.method, 'GET');
  assert.deepEqual(query(network), { module: 'viewthread', tid, page: '1', version: '1' });
  const result = yamibo.parseForumPageV3(response, pageUrl(), request);
  assert.equal(result.schemaVersion, 3); assert.equal(yamibo.parseForumPageV1, undefined);
  assert.deepEqual(result.catalogueSource, { kind: 'first', postId: '9001', authorId: '2468', listedIndex: 0, floor: 1 });
  assert.equal(result.physicalPage, 1); assert.equal(result.ownerId, '2468');
  assert.equal(result.pageComplete, true); assert.equal(result.nextPhysicalPage, 2); assert.equal(result.threadEnd, false);
  assert.equal(result.document.version, 2); assert.equal(result.document.kind, 'threadPage');
  assert.deepEqual(result.document.identity, { sourceId, remoteBookId: tid, contentId: `thread-${tid}-page-1` });
  assert.equal(result.document.contentDigest, createHash('sha256').update(serialize(result.document.blocks)).digest('hex'));
  assert.deepEqual(result.document.blocks.map((post) => post.postId), ['9001', '9002', '9003']);
  assert.deepEqual(result.postOrder, ['9001', '9002', '9003']);
  assert(result.document.blocks.every((post) => post.kind === 'post' && 'id' in post && !('blockId' in post)));
  assert.equal(result.navigation.catalogueEntries[0].contentId, result.document.identity.contentId);
  assert.equal(result.navigation.ownerCatalogue, undefined); assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.candidates, [{ entryId: 'candidate-9004', label: 'Explicit unverified directory link', startPid: '9004', provenancePostId: '9001', displayOrder: 0, nextStartPid: null }]);
  assert.deepEqual(result.coverEvidence, { state: 'present', resource: { url: `${origin}/data/attachment/forum/cover.png`, purpose: 'public' }, postId: '9001' });
  assert(result.postPresentation[0].signature.some((block) => block.text?.includes('Signature decoration')));
  assert(!serialize(result.document.blocks).includes('Signature decoration'));
});

test('Navigation revision spans real physical pages while body revisions invalidate independently', async () => {
  const first = yamibo.parseForumPageV3(await threadFixture(1), pageUrl(), forumRequest());
  const response = await threadFixture(2);
  const second = yamibo.parseForumPageV3(response, pageUrl(2), forumRequest(2));
  assert.equal(first.navigation.revision, second.navigation.revision);
  assert.notEqual(first.document.revision, second.document.revision);
  const changed = yamibo.parseForumPageV3(alter(response, (v) => { v.postlist[0].message += '<p>Edited chapter body.</p>'; }), pageUrl(2), forumRequest(2));
  assert.equal(changed.navigation.revision, first.navigation.revision);
  assert.notEqual(changed.document.revision, second.document.revision);
  assert.notEqual(changed.document.contentDigest, second.document.contentDigest);
  const expanded = yamibo.parseForumPageV3(alter(response, (v) => { v.thread.replies = '8'; v.totalpage = '3'; }), pageUrl(2), forumRequest(2));
  assert.equal(expanded.physicalPage, 2);
  assert.notEqual(expanded.navigation.revision, first.navigation.revision);
});


test('Forum canonical quote/image-only replies, source floors and explicit reply references remain ordered', async () => {
  const first = yamibo.parseForumPageV3(await threadFixture(1), pageUrl(), forumRequest());
  assert.equal(first.document.blocks[1].replyToPostId, '9001');
  assert(first.document.blocks[1].blocks.every((block) => block.kind === 'quote'));
  assert.equal(first.document.blocks[2].blocks[0].kind, 'image');
  const last = yamibo.parseForumPageV3(await threadFixture(2), pageUrl(2), forumRequest(2));
  assert.equal(last.threadEnd, true); assert.equal(last.nextPhysicalPage, null); assert.equal(last.candidatesComplete, false);
  assert.equal(last.catalogueSource, null);
  assert.deepEqual(last.coverEvidence, { state: 'unresolved' });
  assert.equal(last.document.blocks[1].floor, undefined); assert.equal(last.document.blocks[2].floor, 9);
  assert.equal(last.document.blocks[1].replyToPostId, '9004');
  const cross = alter(await threadFixture(1), (v) => { v.postlist[1].message = v.postlist[1].message.replace('ptid=86420', 'ptid=123'); });
  assert.equal(yamibo.parseForumPageV3(cross, pageUrl(), forumRequest()).document.blocks[1].replyToPostId, undefined);
});

test('Forum owner reply IDs require unambiguous same-thread links and separate sign decoration', async () => {
  const page = await threadFixture(2);
  const project = (message) => yamibo.parseForumPageV3(alter(page, (v) => { v.postlist[0].message = message; }), pageUrl(2), forumRequest(2));
  const quote = (id, href) => `<div id="${id}"><a href="${href}">引用</a></div>`;
  const reply = quote('reply_wrap', '#pid9002');
  const result = project(`${reply}答复<div id="sign">签名</div>`);
  const post = result.document.blocks[0];
  assert.equal(post.replyToPostId, '9002');
  assert.deepEqual(post.blocks.map(({ kind, text }) => [kind, text]), [['quote', '引用'], ['paragraph', '答复']]);
  assert.deepEqual(result.postPresentation.find((item) => item.postId === post.postId).signature.map((block) => block.text), ['签名']);
  for (const message of [reply + quote('reply_content', '#pid9003'), quote('reply_content', '/thread-123-1-1.html#pid9002')]) {
    const other = project(message).document.blocks[0];
    assert.equal(other.replyToPostId, undefined);
    assert(other.blocks.every((block) => block.kind === 'quote'));
  }
  const plain = project(`${quote('reply_wrap_extra', '#pid9002')}<div id="design">正文</div>`).document.blocks[0];
  assert.equal(plain.replyToPostId, undefined);
  assert.deepEqual(plain.blocks.map((block) => block.text), ['引用', '正文']);
});

test('Forum V3 owner replies reject query-like and nested PID fragments', async () => {
  const page = await threadFixture(2);
  for (const [href, expected] of [
    ['/forum.php?mod=viewthread&tid=86420&page=2&pid=9005', '9005'],
    ['/forum.php?mod=viewthread&tid=86420&pid=9005#notes', '9005'],
    ['/forum.php?mod=viewthread&tid=86420&pid=9005#', '9005'],
    ['/forum.php?mod=viewthread&tid=86420&pid=9005#pid9004', undefined],
    ['/thread-86420-2-1.html#pid9005', '9005'],
    ['/thread-86420-2-1.html#notes?pid=9005', undefined],
    ['/thread-86420-2-1.html#notes#pid9005', undefined],
    ['/forum.php?mod=viewthread&tid=86420#notes&pid=9005', undefined],
  ]) {
    const response = alter(page, (v) => { v.postlist[2].message = `<a id="reply_content" href="${href}">引用</a>答复`; });
    const owner = yamibo.parseForumPageV3(response, pageUrl(2), forumRequest(2)).document.blocks.find((post) => post.postId === '9006');
    assert.deepEqual(owner.blocks.map(({ kind, text }) => [kind, text]), [['quote', '引用'], ['paragraph', '答复']]);
    assert.equal(owner.replyToPostId, expected, href);
  }
});

test('Forum reply markers on anchors and images retain their own targets and media', async () => {
  const page = await threadFixture(2);
  const project = (links) => yamibo.parseForumPageV3(alter(page, (v) => {
    v.postlist[0].message = `<div class="reply_wrap">${links}</div>答复<img id="reply_content" src="/data/attachment/forum/quoted.png" width="900" height="700">`;
  }), pageUrl(2), forumRequest(2)).document.blocks[0];
  const link = '<a id="reply_content" href="#pid9002">引用</a>';
  const post = project(link);
  assert.equal(post.replyToPostId, '9002');
  assert.deepEqual(post.blocks.map((block) => block.kind), ['quote', 'paragraph', 'image']);
  assert.equal(post.blocks[2].resource.url, `${origin}/data/attachment/forum/quoted.png`);
  assert.equal(project(`${link}<a href="#pid9003">另引</a>`).replyToPostId, undefined);
  assert.equal(project(link.replace('#pid9002', '/thread-123-1-1.html#pid9002')).replyToPostId, undefined);
});

test('Owner-pinned reply listed on page 1 stays on its own physical page', async () => {
  // The site repeats a stickreply on page 1 although its floor belongs later.
  const pinned = { pid: '9006', tid, authorid: '2468', author: 'Fixture owner', number: '9', dateline: '1791633900', message: '<p>Pinned owner note.</p>' };
  const response = alter(await threadFixture(1), (v) => { v.postlist.splice(1, 0, pinned); });
  const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(page.document.blocks.map((post) => post.postId), ['9001', '9002', '9003']);
  assert.equal(page.pageComplete, true); assert.equal(page.nextPhysicalPage, 2);
  assert.deepEqual(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks.map(({ postId }) => postId), ['9001', '9002', '9003']);
  failure(yamibo.parseForumPageV3(alter(response, (v) => { v.postlist[1].number = '2'; }), pageUrl(), forumRequest()), 'malformed');
});

const floorlessPrefixPage = async () => alter(await threadFixture(1), (v) => {
  const original = v.postlist[0];
  v.ppp = '20'; v.thread.replies = '46';
  v.postlist = Array.from({ length: 20 }, (_, index) => ({ ...original, pid: String(9201 + index), number: String(index + 1),
    message: `<p>Synthetic ordinary floor ${index + 1}.</p>` }));
  v.postlist.splice(1, 0,
    { pid: '9901', tid, authorid: '2468', status: '8', message: `<p>Synthetic inserted manifest.</p><a href="forum.php?mod=viewthread&tid=${tid}&page=1&pid=9902">Unproved copy page</a><a href="forum.php?mod=viewthread&tid=${tid}&page=1&pid=9202">Ordinary member</a>` },
    { pid: '9902', tid, authorid: '2468', status: '8', message: '<p>Synthetic inserted copy.</p>' });
});

test('Full ordinary window excludes only the proved leading floorless copies and legacy chapter agrees', async () => {
  const response = await floorlessPrefixPage();
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  const ordinary = Array.from({ length: 20 }, (_, index) => [String(9201 + index), index + 1]);
  assert.equal(result.pageComplete, true); assert.equal(result.nextPhysicalPage, 2); assert.equal(result.threadEnd, false);
  assert.deepEqual(result.document.blocks.map((post) => [post.postId, post.floor]), ordinary);
  assert.deepEqual(result.postOrder, ordinary.map(([pid]) => pid));
  assert.deepEqual(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks.map((post) => [post.postId, post.floor]), ordinary);
  assert.equal(yamibo.parseDirectory(response, tid).chapters.length, 3);
  assert.equal(yamibo.parseDetail(response, tid).description, 'Synthetic ordinary floor 1.');
  assert.equal(yamibo.classifyPage(response, pageUrl(), 'chapter', tid, `thread-${tid}-page-1`), 'ok');
  // MOBILE status is not pin evidence and cannot be necessary for the proof.
  const noStatus = alter(response, (v) => { for (const post of v.postlist) delete post.status; });
  assert.deepEqual(yamibo.parseForumPageV3(noStatus, pageUrl(), forumRequest()).document, result.document);
});

test('Excluded floorless copies retain raw listed-second source index and provenance but no physical alias or target', async () => {
  const response = await floorlessPrefixPage();
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(result.catalogueSource, { kind: 'listedSecond', postId: '9901', authorId: '2468', listedIndex: 1, floor: null });
  assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.provenancePostId, entry.displayOrder]), [['9902', '9901', 0], ['9202', '9901', 1]]);
  assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias').map((entry) => entry.postId), ['9202']);
  for (const pid of ['9901', '9902']) failure(yamibo.parseForumPageV3(response, pageUrl(), postRequest(pid, 1)), 'malformed');
  assert.equal(yamibo.parseForumPageV3(response, pageUrl(), postRequest('9202', 1)).pageComplete, true);
  assert(!serialize(result).includes('listedPosts')); assert(!serialize(result).includes('message'));
});

test('Forum retains Tutu body images across physical pages without changing BBS navigation or cover provenance', async () => {
  const first = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Controlled introduction.</p><img src="//t.tutu.to/synthetic/cover.png" width="800" height="1200">';
    v.postlist[2].message = '<p>Controlled later post.</p><img src="https://t.tutu.to/synthetic/later.png">';
  });
  const result = yamibo.parseForumPageV3(first, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.nextPhysicalPage, 2);
  assert.deepEqual(result.document.blocks.map((post) => post.postId), ['9001', '9002', '9003']);
  assert.deepEqual(result.document.blocks[0].blocks.map((block) => block.text ?? block.resource?.url), ['Controlled introduction.', 'https://t.tutu.to/synthetic/cover.png']);
  assert.deepEqual(result.document.blocks[2].blocks.map((block) => block.text ?? block.resource?.url), ['Controlled later post.', 'https://t.tutu.to/synthetic/later.png']);
  assert.deepEqual(result.coverEvidence, { state: 'present', resource: { url: 'https://t.tutu.to/synthetic/cover.png', purpose: 'public' }, postId: '9001' });
  const second = alter(await threadFixture(2), (v) => { v.postlist[2].message += '<img src="//t.tutu.to/synthetic/end.png">'; });
  const last = yamibo.parseForumPageV3(second, pageUrl(2), forumRequest(2));
  assert.equal(last.threadEnd, true); assert.equal(last.nextPhysicalPage, null);
  assert.deepEqual(last.document.blocks[2].blocks.map((block) => block.text ?? block.resource?.url), ['Final owner post, with a source floor gap.', 'https://t.tutu.to/synthetic/end.png']);
  assert.equal(last.document.blocks[0].blocks[1].resource.url, `${origin}/data/attachment/forum/page-two.png`);
});

// Independently authored metadata shapes, not retained website payload/IDs/paths.
const imageAttachment = (key, pid, path, extra = {}) => ({ aid: key, tid, pid, isimage: '1', price: '0', readperm: '0',
  url: 'data/attachment/forum/', attachment: path, width: '800', height: '1200', ...extra });

test('Forum attachment rows retain four plain relative images only in admitted physical posts', async () => {
  const response = alter(await floorlessPrefixPage(), (v) => {
    v.postlist[1].attachments = { 8100: imageAttachment('8100', '9901', 'excluded.jpg', { url: 'https://unreviewed.invalid/' }) };
    v.postlist[3].authorid = '9753'; v.postlist[3].author = 'Fixture reader';
    for (const [index, start] of [[3, 8101], [16, 8103]]) {
      const post = v.postlist[index];
      post.attachments = Object.fromEntries([0, 1].map((offset) => {
        const aid = String(start + offset); return [aid, imageAttachment(aid, post.pid, `synthetic/${aid}.${offset ? 'png' : 'jpg'}`)];
      }));
    }
  });
  const before = yamibo.parseForumPageV3(alter(response, (v) => { for (const post of v.postlist) delete post.attachments; }), pageUrl(), forumRequest());
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.document.blocks.length, 20);
  assert.deepEqual(result.navigation, before.navigation); assert.deepEqual(result.catalogueSource, before.catalogueSource);
  for (const [index, post] of result.document.blocks.entries()) {
    assert.deepEqual({ ...post, blocks: post.blocks.filter((block) => block.kind !== 'image') }, before.document.blocks[index]);
  }
  assert.deepEqual(result.document.blocks.flatMap((post) => post.blocks.filter((block) => block.kind === 'image').map((block) => [post.postId, block.resource?.url])), [
    ['9202', `${origin}/data/attachment/forum/synthetic/8101.jpg`], ['9202', `${origin}/data/attachment/forum/synthetic/8102.png`],
    ['9215', `${origin}/data/attachment/forum/synthetic/8103.jpg`], ['9215', `${origin}/data/attachment/forum/synthetic/8104.png`],
  ]);
  assert.equal(result.document.contentDigest, createHash('sha256').update(serialize(result.document.blocks)).digest('hex'));
  assert.notEqual(result.document.contentDigest, before.document.contentDigest);
  const legacy = yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '');
  assert.deepEqual(legacy.blocks.map((post) => [post.postId, post.blocks.map((block) => block.kind)]), result.document.blocks.map((post) => [post.postId, post.blocks.map((block) => block.kind)]));
});

test('Long equivalent mobile strings preserve all twenty posts and exact scoped attachment order', async () => {
  const base = alter(await visibleWindow(Array.from({ length: 20 }, (_, i) => i + 1), '83'), (v) => {
    v.postlist[0].message = 'Intro "}][{\\"';
    v.postlist[0].attachments = 'RAW';
    v.postlist[0].nested = { attachments: { 2: {}, 10: {} } };
    v.postlist[18].message = 'LONG';
  });
  const images = ['10', '2', '3'].map((key) => imageAttachment(key, '9301', key === '3' ? '10.jpg' : `${key}.jpg`));
  const raw = base.replace('"attachments":"RAW"', `"att\\u0061chments":{"1\\u0030":${serialize(images[0])},"2":${serialize(images[1])},"3":${serialize(images[2])}}`)
    .replace(/}$/, ',"decoy":{"Variables":{"postlist":[{"attachments":{"2":{},"10":{}}}]}}}');
  const tail = 'a'.repeat(279233 - 6 * 33368 - 2 * 3593);
  const long = '一'.repeat(33368) + '/'.repeat(3593) + tail;
  const urls = ['10', '2'].map((id) => `${origin}/data/attachment/forum/${id}.jpg`);
  const expected = JSON.parse(base).Variables.postlist.map((post, index) => [post.pid, index + 1, index === 18 ? long : post.message.replace(/<\/?p>/g, '')]);
  let previous;
  for (const literal of [0, 438, 439, 33368]) {
    const encoded = '一'.repeat(literal) + '\\u4e00'.repeat(33368 - literal) + '\\/'.repeat(3593) + tail;
    const wire = raw.replace('LONG', encoded) + ' '.repeat(literal * 3);
    for (const operation of ['detail', 'directory', 'chapter']) {
      assert.equal(yamibo.classifyPage(wire, pageUrl(), operation, tid, `thread-${tid}-page-1`), 'ok');
    }
    assert.equal(yamibo.parseDetailV2(wire, tid).summary.cover.url, urls[0]);
    assert.deepEqual(yamibo.parseDirectory(wire, tid, 'forumCatalogue').chapters.map((c) => c.chapterId),
      [1, 2, 3, 4, 5].map((n) => `thread-${tid}-page-${n}`));
    const page = yamibo.parseForumPageV3(wire, pageUrl(), forumRequest());
    assert.equal(page.threadId, tid);
    assert.deepEqual(page.document.blocks.map((post) => [post.postId, post.floor, post.blocks[0].text]), expected);
    assert.deepEqual(page.document.blocks[0].blocks.slice(1).map((b) => b.resource.url), urls);
    assert.equal(page.coverEvidence.resource.url, urls[0]);
    assert.deepEqual(page.postOrder, expected.map(([pid]) => pid));
    if (previous) assert.deepEqual(page, previous);
    previous = page;
  }
});

test('Mobile keys and values reject malformed escapes, scoped duplicates and unpaired surrogates at the depth boundary', async () => {
  const base = await visibleWindow([1], '0');
  const withExtra = (extra) => base.replace(/}$/, `,"extra":${extra}}`);
  const page = (extra) => yamibo.parseForumPageV3(withExtra(extra), pageUrl(), forumRequest());
  for (const value of ['\\ud800', '\\udfff', '\ud800', '\udfff', '\\u12xx', '\\v', 'a\tb', '\\ud800\\u0041']) {
    failure(page(`"${value}"`), 'malformed');
    failure(page(`{"${value}":true}`), 'malformed');
  }
  for (const extra of ['{"a":false,"\\u0061":1}', '{"𠀀":0,"\\ud840\\udc00":null}', '[1,]', '01']) {
    failure(page(extra), 'malformed');
    assert.equal(yamibo.classifyPage(withExtra(extra), pageUrl(), 'detail', tid), 'malformed');
  }
  const extra = '[{"a":"\\ud840\\udc00"},{"\\u0061":"𠀀"}]';
  assert.deepEqual(page('['.repeat(13) + extra + ']'.repeat(13)), yamibo.parseForumPageV3(base, pageUrl(), forumRequest()));
  failure(page('['.repeat(14) + extra + ']'.repeat(14)), 'capped');
});

test('Mobile runtime faults escape classification and projection even when their text resembles business errors', async () => {
  const response = await visibleWindow([1], '0');
  const parse = JSON.parse;
  for (const fault of [new RangeError('MALFORMED_SOURCE_RESPONSE'), new Error('TSUYOMI_PROJECTION:login-required')]) {
    try {
      JSON.parse = () => { throw fault; };
      assert.throws(() => yamibo.classifyPage(response, pageUrl(), 'detail', tid), (error) => error === fault);
      assert.throws(() => yamibo.parseForumPageV3(response, pageUrl(), forumRequest()), (error) => error === fault);
      assert.throws(() => yamibo.parseDetailV2(response, tid), (error) => error === fault);
    } finally { JSON.parse = parse; }
    assert.equal(yamibo.classifyPage(response, pageUrl(), 'detail', tid), 'ok');
  }
});

test('Large canonical pages retain independently computed UTF-8 content and navigation digests', async () => {
  const base = await visibleWindow(Array.from({ length: 20 }, (_, i) => i + 1), '19');
  const hash = (value) => createHash('sha256').update(serialize(value)).digest('hex');
  for (const length of [228627, 228628]) {
    const lines = Array.from({ length: 200 }, (_, i) => '𠀀éa' + '文'.repeat(Math.floor(length / 200) + Number(i < length % 200) - 3));
    const raw = alter(base, (v) => v.postlist.forEach((post, i) => {
      post.message = lines.slice(i * 10, i * 10 + 10).map((line) => `<p>${line}</p>`).join('');
    }));
    const page = yamibo.parseForumPageV3(raw, pageUrl(), forumRequest());
    const chapter = yamibo.parseChapterV2(raw, tid, `thread-${tid}-page-1`, '');
    for (const document of [page.document, chapter]) {
      assert.deepEqual(document.blocks.flatMap((post) => post.blocks.map((b) => b.text)), lines);
      const digest = hash(document.blocks);
      assert.equal(document.contentDigest, digest);
      assert.equal(document.revision, `sha256:${digest}`);
    }
    assert.equal(page.navigation.revision, `sha256:${hash(['forum-navigation-v1', sourceId, tid, tid, '2468', 1, 20])}`);
  }
});
test('Forum raw attachment member order preserves mixed-range keys first cover and deduplication', async () => {
  const keys = ['8102', '8101', '4294967295', '3', '9007199254740991', '1'];
  const base = alter(await threadFixture(1), (v) => {
    const post = v.postlist[0]; post.message = '<p>Introduction</p>';
    delete post.attachments;
  });
  const rawAttachments = `{${keys.map((key, index) => `${JSON.stringify(key)}:${JSON.stringify(imageAttachment(key, '9001', index === 5 ? 'synthetic/8102.jpg' : `synthetic/${key}.jpg`))}`).join(',')}}`;
  const response = base.replace('\"message\":\"<p>Introduction</p>\"', `\"message\":\"<p>Introduction</p>\",\"attachments\":${rawAttachments}`);
  const expected = keys.slice(0, -1).map((key) => `${origin}/data/attachment/forum/synthetic/${key}.jpg`);
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(result.document.blocks[0].blocks.filter((block) => block.kind === 'image').map((block) => block.resource?.url), expected);
  assert.equal(yamibo.parseDetail(response, tid).summary.coverUrl, expected[0]);
  assert.deepEqual(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks[0].blocks.filter((block) => block.kind === 'image').map((block) => block.url), expected);
});

test('Excluded images and foreign attachments neither invent PIDs nor drop readable peers', async () => {
  const base = await threadFixture(1);
  for (const message of ['', '<div class="signature"><img src="/sig.png"></div>', '<!--<img src="/hidden.png">-->']) {
    const raw = alter(base, (v) => {
      const post = v.postlist[2]; post.message = message;
      if (!message) post.attachments = { 41: imageAttachment('41', '9001', 'foreign.png') };
    });
    const page = yamibo.parseForumPageV3(raw, pageUrl(), forumRequest());
    assert.deepEqual(page.document.blocks.map((post) => post.postId), ['9001', '9002']);
    assert.deepEqual(page.postOrder, ['9001', '9002']);
    assert(!page.postPresentation.some((post) => post.postId === '9003'));
    failure(yamibo.parseForumPageV3(raw, pageUrl(), postRequest('9003', 1)), 'empty-content');
  }
});

test('Rejected attachment-only PID remains an exact alias and exclusive delimiter, never readable content', async () => {
  const reject = (post) => {
    post.message = '[attachimg]41[/attachimg]';
    post.attachments = { 41: { aid: '41', pid: post.pid, tid, isimage: '1', url: `${origin}/`, attachment: 'bad.png', readperm: '1' } };
  };
  const raw = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = ['9001', '9003'].map((pid) => `<a href="forum.php?mod=viewthread&tid=${tid}&page=1&pid=${pid}">Chapter ${pid}</a>`).join('');
    reject(v.postlist[2]);
  });
  for (const request of [forumRequest(), postRequest('9003', 1)]) {
    const page = yamibo.parseForumPageV3(raw, pageUrl(), request);
    assert.deepEqual(page.postOrder, ['9001', '9002', '9003']);
    assert.equal(page.candidates[0].nextStartPid, '9003');
    assert(page.navigation.catalogueEntries.some((entry) => entry.selectionRole === 'alias' && entry.postId === '9003'));
    assert.deepEqual(page.document.blocks[2].blocks, [{ id: 'post-9003-body-1', kind: 'divider' }]);
    assert.deepEqual(page.document.anchors[2], { id: 'pid9003', blockId: 'post-9003', codePointOffset: 0 });
  }
  const empty = alter(raw, (v) => v.postlist.forEach(reject));
  assert.equal(yamibo.classifyPage(empty, pageUrl(), 'chapter', tid, `thread-${tid}-page-1`), 'empty-content');
  failure(yamibo.parseForumPageV3(empty, pageUrl(), forumRequest()), 'empty-content');
});

test('Forum V3 signatures resolve only explicit admitted post images without copying loose body media', async () => {
  const response = alter(await threadFixture(2), (v) => {
    const owner = v.postlist[2];
    owner.message = '答复<div id="sign">[attachimg]41[/attachimg][attach]42[/attach][attachimg]43[/attachimg]</div>';
    owner.attachments = {
      41: imageAttachment('41', owner.pid, 'signature.png'),
      42: imageAttachment('42', owner.pid, 'signature.png'),
      43: imageAttachment('43', owner.pid, 'restricted.png', { readperm: '1' }),
      44: imageAttachment('44', owner.pid, 'loose.png'),
      45: imageAttachment('45', owner.pid, 'signature.png'),
    };
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(2), forumRequest(2));
  const ordinary = yamibo.parseChapter(response, tid, `thread-${tid}-page-2`, '');
  for (const document of [ordinary, result.document]) {
    const owner = document.blocks.find((post) => post.postId === '9006');
    assert.deepEqual(owner.blocks.map((block) => block.text ?? block.resource?.url ?? block.url), ['答复', `${origin}/data/attachment/forum/loose.png`]);
  }
  const { signature } = result.postPresentation.find((post) => post.postId === '9006');
  assert.deepEqual(signature.map(({ kind, resource }) => [kind, resource]), [
    ['image', { purpose: 'public', url: `${origin}/data/attachment/forum/signature.png` }],
  ]);
});

test('Forum attachment placement deduplicates inline images and never promotes excluded signature references', async () => {
  for (const base of ['data/attachment/forum/', '/data/attachment/forum/', `${origin}/data/attachment/forum/`, '//bbs.yamibo.com/data/attachment/forum/', 'http://bbs.yamibo.com/data/attachment/forum/', 'https://t.tutu.to/data/attachment/forum/', '//t.tutu.to/data/attachment/forum/']) {
    const mediaOrigin = base.includes('t.tutu.to') ? 'https://t.tutu.to' : origin;
    const inline = `<img src="${mediaOrigin === origin ? '' : '//t.tutu.to'}/data/attachment/forum/synthetic/one.jpg">`;
    const response = alter(await threadFixture(1), (v) => {
      const post = v.postlist[0];
      post.message = `<p>Before</p>[attachimg]8101[/attachimg]<p>Between</p>${inline}<p>After</p>[attach]8102[/attach]<p>Tail</p><div class="signature">[attachimg]8104[/attachimg]</div>`;
      post.attachments = Object.fromEntries(['one.jpg', 'two.png', 'two.png', 'signature.jpg', 'loose.png'].map((path, index) => {
        const aid = String(8101 + index); return [aid, imageAttachment(aid, post.pid, `synthetic/${path}`, { url: base, width: '32', height: '32' })];
      }));
    });
    const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.deepEqual(result.document.blocks[0].blocks.map((block) => block.text ?? block.resource?.url), [
      'Before', `${mediaOrigin}/data/attachment/forum/synthetic/one.jpg`, 'Between', 'After', `${mediaOrigin}/data/attachment/forum/synthetic/two.png`, 'Tail', `${mediaOrigin}/data/attachment/forum/synthetic/loose.png`,
    ]);
    assert.deepEqual(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks[0].blocks.map((block) => block.text ?? block.url), result.document.blocks[0].blocks.map((block) => block.text ?? block.resource?.url));
    assert.equal(new Set(result.document.blocks[0].blocks.map((block) => block.id)).size, result.document.blocks[0].blocks.length);
    assert(!serialize(result.document).includes('signature.jpg'));
    for (const markup of ['[attachimg]8101[/attachimg]', inline]) {
      const quote = alter(response, (v) => {
        const post = v.postlist[0]; post.message = `<p>Introduction</p><blockquote>${markup}</blockquote>`;
        post.attachments = { 8101: post.attachments['8101'], 8199: imageAttachment('8199', post.pid, 'synthetic/one.jpg', { url: base }) };
      });
      assert.equal(yamibo.parseForumPageV3(quote, pageUrl(), forumRequest()).document.blocks[0].blocks[1].kind, 'image');
      assert.equal(yamibo.parseDetail(quote, tid).summary.coverUrl, null);
      const signature = alter(quote, (v) => { v.postlist[0].message = `<p>Introduction</p><div class="signature">${markup}</div>`; });
      assert.deepEqual(yamibo.parseForumPageV3(signature, pageUrl(), forumRequest()).document.blocks[0].blocks.map((block) => block.kind), ['paragraph']);
      assert.equal(yamibo.parseDetail(signature, tid).summary.coverUrl, null);
      const explicit = alter(signature, (v) => { v.postlist[0].message += '<p>Body occurrence</p>[attachimg]8199[/attachimg]'; });
      assert.equal(yamibo.parseForumPageV3(explicit, pageUrl(), forumRequest()).document.blocks[0].blocks.filter((block) => block.kind === 'image').length, 1);
      assert.equal(yamibo.parseDetail(explicit, tid).summary.coverUrl, `${mediaOrigin}/data/attachment/forum/synthetic/one.jpg`);
    }
  }
});

test('Forum raw attachment maps preserve public CDNs and locally omit malformed or unavailable images', async () => {
  const response = alter(await threadFixture(1), (v) => {
    const post = v.postlist[2]; post.message = '<p>Controlled body.</p>';
    post.attachments = { 8101: imageAttachment('8101', post.pid, 'synthetic/image.png', { url: 'https://new-cdn.example/' }) };
  });
  const accepted = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(accepted.document.blocks[2].blocks[1].resource, { url: 'https://new-cdn.example/synthetic/image.png', purpose: 'public' });
  for (const patch of [{ isimage: '0' }, { price: '1' }, { readperm: '10' }, { aid: '8102' }, { pid: '9001' }, { tid: '123' },
    { url: 'http://new-cdn.example/' }, { url: '' }, { attachment: '../private.png' }, { attachment: 'image%2fprivate.png' }, { width: '100001' }]) {
    const changed = alter(response, (v) => { Object.assign(v.postlist[2].attachments['8101'], patch); });
    assert.deepEqual(yamibo.parseForumPageV3(changed, pageUrl(), forumRequest()).document.blocks[2].blocks.map((block) => block.kind), ['paragraph']);
  }
  for (const attachments of [null, {}, [], 'unexpected', { 8101: null }]) {
    assert.deepEqual(yamibo.parseForumPageV3(alter(response, (v) => { v.postlist[2].attachments = attachments; }), pageUrl(), forumRequest()).document.blocks[2].blocks.map((block) => block.kind), ['paragraph']);
  }
  const many = alter(response, (v) => { v.postlist[2].attachments = Object.fromEntries(Array.from({ length: 5001 }, (_, index) => {
    const aid = String(10000 + index); return [aid, imageAttachment(aid, '9003', `synthetic/${aid}.png`)];
  })); });
  failure(yamibo.parseForumPageV3(many, pageUrl(), forumRequest()), 'capped');
});

test('Floorless prefix proof uses the exact smaller terminal window and preserves known-floor displacement', async () => {
  const response = await floorlessPrefixPage();
  const terminal = alter(response, (v) => { v.thread.replies = '2'; v.postlist = v.postlist.slice(0, 5); });
  const last = yamibo.parseForumPageV3(terminal, pageUrl(), forumRequest());
  assert.equal(last.pageComplete, true); assert.equal(last.threadEnd, true); assert.equal(last.nextPhysicalPage, null);
  assert.deepEqual(last.document.blocks.map((post) => post.floor), [1, 2, 3]);
  const mixed = alter(response, (v) => { v.postlist.splice(3, 0, { pid: '9903', authorid: '2468', number: '40', message: '<p>Synthetic known-floor copy.</p>' }); });
  const page = yamibo.parseForumPageV3(mixed, pageUrl(), forumRequest());
  assert.equal(page.pageComplete, true);
  assert.deepEqual(page.document, yamibo.parseForumPageV3(response, pageUrl(), forumRequest()).document);
});

test('Floorless prefix cannot relax excess count, floor gaps, order, aliases or identity', async () => {
  const response = await floorlessPrefixPage();
  for (const change of [
    (v) => { v.postlist.push({ ...v.postlist.at(-1), pid: '9903', number: '21' }); },
    (v) => { v.postlist.pop(); },
    // Fewer ordinary rows cannot let the ambiguous insertion prefix hide inside capacity.
    (v) => { v.postlist.splice(-3); },
    (v) => { v.postlist.at(-1).number = '21'; },
    (v) => { [v.postlist[3], v.postlist[4]] = [v.postlist[4], v.postlist[3]]; },
    (v) => { v.postlist[4].number = '2'; },
    (v) => { delete v.postlist[0].number; },
    (v) => { v.postlist[1].position = '2'; },
    (v) => { v.postlist[3].position = '3'; },
    (v) => { v.postlist[1].id = '9999'; },
    (v) => { v.postlist[1].pid = v.postlist[3].pid; },
    (v) => { v.postlist[1].tid = '123'; },
    (v) => { v.postlist[0].authorid = '9753'; },
    (v) => { v.postlist.splice(3, 0, v.postlist.splice(2, 1)[0]); },
    (v) => { v.page = '2'; },
  ]) {
    const changed = alter(response, change); const page = JSON.parse(changed).Variables.page === '2' ? 2 : 1;
    failure(yamibo.parseForumPageV3(changed, pageUrl(page), forumRequest(page)), 'malformed');
  }
});

test('Ordinary floorless posts and legacy reads without independent counts are never trimmed', async () => {
  const raw = await threadFixture(1);
  for (const unavailable of [undefined, null, '']) {
    const response = alter(raw, (v) => { v.postlist[1].number = unavailable; });
    const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.equal(result.pageComplete, true);
    assert.deepEqual(result.document.blocks.map((post) => [post.postId, post.floor]), [['9001', 1], ['9002', undefined], ['9003', 3]]);
    assert.deepEqual(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks.map((post) => post.postId), ['9001', '9002', '9003']);
  }
  for (const missing of ['ppp', 'replies']) {
    const response = alter(await floorlessPrefixPage(), (v) => {
      v.totalpage = '3'; if (missing === 'ppp') delete v.ppp; else delete v.thread.replies;
    });
    assert.equal(yamibo.parseChapter(response, tid, `thread-${tid}-page-1`, '').blocks.length, 22);
    assert.equal(yamibo.parseDirectory(response, tid).chapters.length, 3);
    failure(yamibo.parseForumPageV3(response, pageUrl(), forumRequest()), 'malformed');
  }
});

test('Forum public avatars retain actual CDN URLs without inferred UID fallback', async () => {
  const response = alter(await threadFixture(1), (v) => { v.postlist[1].avatar_middle = '/uc_server/data/avatar/fixture.png'; });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(result.postPresentation.find((post) => post.postId === '9002').avatar, { url: `${origin}/uc_server/data/avatar/fixture.png`, purpose: 'public' });
  assert.equal(result.postPresentation.some((post) => post.postId === '9003'), false);
  for (const avatar of ['https://new-cdn.example/profile.png', '//new-cdn.example/profile.png']) {
    const page = yamibo.parseForumPageV3(alter(response, (v) => { v.postlist[1].avatar_middle = avatar; }), pageUrl(), forumRequest());
    assert.deepEqual(page.postPresentation.find((post) => post.postId === '9002').avatar, { url: avatar.startsWith('//') ? `https:${avatar}` : avatar, purpose: 'public' });
  }
});

test('Reviewed Tutu media origin never becomes an API final URL or a thread link destination', async () => {
  const response = await threadFixture(1);
  failure(yamibo.parseForumPageV3(response, pageUrl().replace(origin, 'https://t.tutu.to'), forumRequest()), 'access-denied');
  failure(yamibo.parseAccountV1(serialize(await fixture('account')), accountUrl().replace(origin, 'https://t.tutu.to'), accountRequest()), 'access-denied');
  failure(yamibo.parseForumPostResolutionV1(html(), resolvedUrl().replace(origin, 'https://t.tutu.to'), postRequest()), 'access-denied');
  assert.throws(() => yamibo.buildChapterRequest(pageUrl().replace(origin, 'https://t.tutu.to'), tid, `thread-${tid}-page-1`), /ORIGIN_NOT_GRANTED/);
  const linked = alter(response, (v) => {
    v.postlist[0].message = '<p>Controlled introduction.</p><a href="https://t.tutu.to/forum.php?mod=viewthread&tid=86420&page=2&pid=9004">Unadmitted candidate</a>';
    v.postlist[1].message = '<blockquote><a href="https://t.tutu.to/forum.php?mod=redirect&goto=findpost&ptid=86420&pid=9001">Controlled quotation</a></blockquote>';
  });
  const result = yamibo.parseForumPageV3(linked, pageUrl(), forumRequest());
  assert.deepEqual(result.candidates, []);
  assert.equal(result.document.blocks[1].replyToPostId, undefined);
  assert.equal(yamibo.parseChapter(linked, tid, `thread-${tid}-page-1`, '').blocks[1].replyToPostId, null);
});

test('Forum rejects wrong thread/page/PID/owner while public and malformed media stay local', async () => {
  const response = await threadFixture(1);
  for (const mutate of [
    (v) => { v.thread.tid = '123'; },
    (v) => { v.page = '2'; },
    (v) => { v.postlist[0].authorid = '9753'; },
    (v) => { v.postlist[1].pid = '9001'; },
    (v) => { v.postlist[0].tid = '123'; },
    (v) => { delete v.thread.authorid; },
    (v) => { v.postlist[0].number = ''; v.postlist[0].floor = {}; },
  ]) failure(yamibo.parseForumPageV3(alter(response, mutate), pageUrl(), forumRequest()), 'malformed');
  failure(yamibo.parseForumPageV3(response, pageUrl(), postRequest('9004', 1)), 'malformed');
  failure(yamibo.parseForumPageV3(response, `${pageUrl()}&authorid=2468`, forumRequest()), 'malformed');
  const cdn = yamibo.parseForumPageV3(alter(response, (v) => { v.postlist[0].message = '<img src="https://unreviewed.invalid/image.png">'; }), pageUrl(), forumRequest());
  assert.deepEqual(cdn.document.blocks[0].blocks[0].resource, { url: 'https://unreviewed.invalid/image.png', purpose: 'public' });
  assert.deepEqual(cdn.coverEvidence, { state: 'present', resource: { url: 'https://unreviewed.invalid/image.png', purpose: 'public' }, postId: '9001' });
  for (const url of ['http://unreviewed.invalid/image.png', 'https://user:password@unreviewed.invalid/image.png', 'https://unreviewed.invalid/image.png#fragment']) {
    const malformed = yamibo.parseForumPageV3(alter(response, (v) => { v.postlist[0].message = `<p>Usable text.</p><img src="${url}">`; }), pageUrl(), forumRequest());
    assert.deepEqual(malformed.document.blocks[0].blocks.map(({ kind, text }) => ({ kind, text })), [{ kind: 'paragraph', text: 'Usable text.' }]);
    assert.equal(malformed.pageComplete, true);
  }
  failure(yamibo.parseForumPageV3(alter(response, (v) => { v.postlist[0].message = '<hr>'; }), pageUrl(), forumRequest()), 'empty-content');
  failure(yamibo.buildForumPageRequestV1({ ...forumRequest(), threadId: '123' }), 'invalid-input');
  const missingResolved = forumRequest(); delete missingResolved.resolvedPhysicalPage;
  failure(yamibo.buildForumPageRequestV1(missingResolved), 'invalid-input');
});

for (const [aliases, change] of [
  ['pid/id', (post) => { post.id = '9904'; }],
  ['number/position', (post) => { post.position = Number(post.number) + 1; }],
  ['number/floor', (post) => { post.floor = String(Number(post.number) + 1); }],
  ['position/floor', (post) => { post.position = post.number; post.floor = Number(post.number) + 1; delete post.number; }],
]) {
  for (const target of ['physicalPage', 'post']) {
    test(`Forum ${target} rejects conflicting usable post aliases: ${aliases}`, async () => {
      const response = alter(await threadFixture(2), (v) => { change(v.postlist[0]); });
      const request = target === 'post' ? postRequest('9004', 2) : forumRequest(2);
      failure(yamibo.parseForumPageV3(response, pageUrl(2), request), 'malformed');
    });
  }
  test(`Owner boundary rejects conflicting usable post aliases: ${aliases}`, async () => {
    const response = alter(await threadFixture(2), (v) => {
      v.postlist = v.postlist.filter((post) => post.authorid === '2468');
      change(v.postlist[v.postlist.length - 1]);
    });
    const request = accountRequest({ requestId: 'boundary-aliases', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 2 });
    failure(yamibo.parseForumBoundaryV1(response, `${pageUrl(2)}&authorid=2468`, request), 'malformed');
  });
}

test('Forum and owner boundary preserve equal numeric/string post aliases and unavailable fallback aliases', async () => {
  const raw = await threadFixture(2);
  for (const unavailable of [undefined, null, '']) {
    const response = alter(raw, (v) => {
      for (const post of v.postlist) {
        post.id = Number(post.pid); if (unavailable === null) post.pid = null;
        if (post.number !== undefined) {
          post.floor = Number(post.number); post.position = unavailable === undefined ? Number(post.number) : unavailable;
          if (unavailable !== undefined) post.number = unavailable;
        }
      }
    });
    for (const request of [forumRequest(2), postRequest('9004', 2)]) {
      const page = yamibo.parseForumPageV3(response, pageUrl(2), request);
      assert.deepEqual(page.document.blocks.map((post) => post.postId), ['9004', '9005', '9006']);
      assert.deepEqual(page.document.blocks.map((post) => post.floor), [4, undefined, 9]);
    }
    const filtered = alter(response, (v) => { v.postlist = v.postlist.filter((post) => post.authorid === '2468'); });
    const request = accountRequest({ requestId: 'boundary-alias-compatible', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 2 });
    const boundary = yamibo.parseForumBoundaryV1(filtered, `${pageUrl(2)}&authorid=2468`, request);
    assert.equal(boundary.lastPid, '9006'); assert.equal(boundary.kind, 'lastOwner'); assert.equal(boundary.ownerPages, 2);
  }
});

test('Forum physical completeness is independent from untrusted candidate discovery completeness', async () => {
  const response = await threadFixture(1);
  const sparse = yamibo.parseForumPageV3(alter(response, (v) => { v.postlist.pop(); }), pageUrl(), forumRequest());
  assert.equal(sparse.pageComplete, true); assert.equal(sparse.threadEnd, false); assert.equal(sparse.nextPhysicalPage, 2);
  assert.equal(sparse.candidatesComplete, true);
  assert.deepEqual(sparse.document.blocks.map((post) => post.postId), ['9001', '9002']);
  assert.deepEqual(sparse.coverEvidence, { state: 'present', resource: { url: `${origin}/data/attachment/forum/cover.png`, purpose: 'public' }, postId: '9001' });
  const originalOnly = yamibo.parseForumPageV3(alter(response, (v) => { v.postlist = [v.postlist[0]]; }), pageUrl(), forumRequest());
  assert.equal(originalOnly.pageComplete, true); assert.equal(originalOnly.nextPhysicalPage, 2);
  assert.equal(originalOnly.candidatesComplete, true);
  const duplicate = alter(response, (v) => { v.postlist[0].message += '<a href="forum.php?mod=viewthread&tid=86420&pid=9004">Later label</a>'; });
  const deduplicated = yamibo.parseForumPageV3(duplicate, pageUrl(), forumRequest());
  assert.equal(deduplicated.pageComplete, true); assert.equal(deduplicated.candidatesComplete, true);
  assert.equal(deduplicated.candidates[0].label, 'Explicit unverified directory link');
  const invalidPage = alter(response, (v) => { v.postlist[0].message += '<a href="forum.php?mod=viewthread&tid=86420&page=3&pid=9005">Outside physical budget</a>'; });
  const result = yamibo.parseForumPageV3(invalidPage, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.candidatesComplete, true);
  assert.equal(result.navigation.ownerCatalogue, undefined);
  const fallback = alter(invalidPage, (v) => {
    v.postlist[1].authorid = '2468'; v.postlist[1].message = '<a href="#pid9005">Other A</a><a href="#pid9006">Other B</a>';
  });
  const selected = yamibo.parseForumPageV3(fallback, pageUrl(), forumRequest());
  assert.equal(selected.catalogueSource.kind, 'first');
  assert.deepEqual(selected.candidates.map((entry) => entry.startPid), ['9004']);
  assert.equal(selected.pageComplete, true); assert.equal(selected.candidatesComplete, true);
});

test('First/second owner-post candidate display order is not chronological or physical-alias authority', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner first post.</p>';
    v.postlist[1].authorid = '2468'; v.postlist[1].author = 'Fixture owner';
    v.postlist[1].message = '<a href="forum.php?mod=redirect&goto=findpost&ptid=86420&pid=9006">Later display first</a><a href="forum.php?mod=viewthread&tid=86420&page=2&pid=9004">Earlier display second</a><a href="forum.php?mod=viewthread&tid=86420&page=1&pid=9003">Same-page image</a>';
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(result.catalogueSource, { kind: 'declaredFloorTwo', postId: '9002', authorId: '2468', listedIndex: 1, floor: 2 });
  assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.provenancePostId, entry.displayOrder]), [['9006', '9002', 0], ['9004', '9002', 1], ['9003', '9002', 2]]);
  assert.deepEqual(result.candidates.map(({ startPid, nextStartPid }) => [startPid, nextStartPid]), [['9006', null], ['9004', '9006'], ['9003', '9004']]);
  const aliases = result.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias');
  assert.deepEqual(aliases.map((entry) => [entry.postId, entry.physicalPage, entry.contentId]), [['9003', 1, `thread-${tid}-page-1`]]);
  assert.equal(result.navigation.ownerCatalogue, undefined);
});

test('Ordinal-evidenced four-column catalogue changes only table slots and retains independent PID boundaries', async () => {
  const original = await threadFixture(1);
  const pid = (number) => String(50000 - number * 7); // Deliberately opposite to chapter order.
  const chinese = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九'];
  const rowMajor = Array.from({ length: 5 }, (_, row) => Array.from({ length: 4 }, (_, column) => row + column * 5 + 1)).flat().filter((number) => number <= 19);
  for (const label of [(number) => `第${chinese[number - 1]}话`, (number) => `第${chinese[number - 1]}話`, (number) => `第${number}话`, (number) => `${number}話`]) {
    const rows = Array.from({ length: 5 }, (_, row) => '<tr>' + Array.from({ length: 4 }, (_, column) => {
      const number = row + column * 5 + 1;
      return `<td>${number <= 19 ? `<a href="#pid${pid(number)}">${label(number)}</a>` : '&nbsp;'}</td>`;
    }).join('') + '</tr>').join('');
    const response = alter(original, (v) => {
      v.postlist[0].message = `<a href="forum.php?mod=viewthread&tid=${tid}&page=1&pid=9003">Outside introduction</a>` +
        `<table><tbody>${rows}</tbody></table><a href="#pid9002">Outside ending</a>`;
    });
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    const ordered = ['9003', ...Array.from({ length: 19 }, (_, index) => pid(index + 1)), '9002'];
    const chronological = [...ordered].sort((a, b) => a.length - b.length || a.localeCompare(b));
    const next = new Map(chronological.map((value, index) => [value, chronological[index + 1] ?? null]));
    assert.notDeepEqual(rowMajor.map(pid), ordered.slice(1, -1));
    assert.deepEqual(page.candidates, ordered.map((startPid, displayOrder) => ({ entryId: `candidate-${startPid}`, startPid,
      label: displayOrder === 0 ? 'Outside introduction' : displayOrder === 20 ? 'Outside ending' : label(displayOrder),
      provenancePostId: '9001', displayOrder, nextStartPid: next.get(startPid) })));
    assert.deepEqual(page.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias').map((entry) => entry.postId), ['9003']);
    assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters.map((chapter) => [chapter.chapterId, chapter.title]),
      page.candidates.map((candidate) => [candidate.entryId, candidate.label]));
    assert.equal(page.pageComplete, true); assert.equal(page.candidatesComplete, true);
    assert.equal(yamibo.parseDirectory(response, tid).chapters.length, 2);
  }
});

test('Row-major and ambiguous table catalogues preserve authored slots rather than sorting ordinals or PIDs', async () => {
  const original = await threadFixture(1);
  const link = (number, label = `第${number}话`) => `<a href="#pid${60000 - number * 7}">${label}</a>`;
  const cell = (number, label) => `<td>${link(number, label)}</td>`;
  const table = (first, second) => `<table><tr>${first}</tr><tr>${second}</tr></table>`;
  const columnTable = table(cell(1) + cell(3), cell(2) + cell(4));
  for (const markup of [
    table(cell(1) + cell(2), cell(3) + cell(4)),
    table(cell(1) + cell(3, 'Unnumbered synthetic chapter'), cell(2) + cell(4)),
    table(cell(1) + cell(3, '第1话'), cell(2) + cell(4)),
    table(cell(1) + cell(4), cell(3) + cell(2)),
    table(cell(1) + cell(3), cell(2)),
    columnTable.replace('<td>', '<td colspan="2">'),
    columnTable.replace('<td>', '<td rowspan="2">'),
    columnTable.replace(link(1), `<table><tr><td>${link(1)}</td></tr></table>`),
    columnTable.replace('</td>', ''),
    columnTable.replace(link(1), link(1) + link(5)),
    table(cell(1) + cell(3, '第3章'), cell(2) + cell(4)),
  ]) {
    const response = alter(original, (v) => { v.postlist[0].message = markup; });
    const expected = [...markup.matchAll(/#pid([0-9]+)"/g)].map((match) => match[1]);
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.deepEqual(page.candidates.map((candidate) => candidate.startPid), expected, markup);
    assert.deepEqual(page.candidates.map((candidate) => candidate.displayOrder), expected.map((_, index) => index));
    assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters.map((chapter) => chapter.chapterId), expected.map((value) => `candidate-${value}`));
  }
});

test('Mobile div/br line-box catalogue restores all nineteen chapters without changing PID authority', async () => {
  const original = await threadFixture(1);
  const pid = (number) => String(70000 - number * 11); // Chapter order intentionally opposes PID chronology.
  const chinese = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九'];
  const label = (number) => `第${chinese[number - 1]}话`;
  const rows = Array.from({ length: 5 }, (_, row) => Array.from({ length: 4 }, (_, column) => row + column * 5 + 1)
    .filter((number) => number <= 19).map((number) => `<a href="#pid${pid(number)}">${label(number)}</a>`).join(' &nbsp;&#32; '));
  // Sanitized mobile line-box shape: the extra closing div ends the outer wrapper,
  // then the fourth row has no div and the fifth is separated only by br.
  const mobileShape = `<div class="presentation"><div>${rows[0]}</div><div>${rows[1]}</div><div>${rows[2]}</div></div>${rows[3]}<br> ${rows[4]}`;
  for (const markup of [mobileShape, rows.join('<BR class="line" />')]) for (const selectedIndex of [0, 1]) {
    const response = alter(original, (v) => {
      v.postlist[0].message = selectedIndex === 0 ? markup : '<p>Owner introduction.</p>';
      v.postlist[1].authorid = '2468'; v.postlist[1].author = 'Fixture owner';
      v.postlist[1].message = selectedIndex === 1 ? markup : '<a href="#pid123456">Later source must not contaminate selection</a>';
    });
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    const ordered = Array.from({ length: 19 }, (_, index) => pid(index + 1));
    const chronological = [...ordered].reverse();
    const next = new Map(chronological.map((startPid, index) => [startPid, chronological[index + 1] ?? null]));
    const provenancePostId = selectedIndex === 0 ? '9001' : '9002';
    assert.deepEqual(page.catalogueSource, { kind: selectedIndex === 0 ? 'first' : 'declaredFloorTwo', postId: provenancePostId,
      authorId: '2468', listedIndex: selectedIndex, floor: selectedIndex + 1 });
    assert.deepEqual(page.candidates, ordered.map((startPid, displayOrder) => ({ entryId: `candidate-${startPid}`, startPid,
      label: label(displayOrder + 1), provenancePostId, displayOrder, nextStartPid: next.get(startPid) })));
    assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters, ordered.map((startPid, index) => ({
      chapterId: `candidate-${startPid}`, title: label(index + 1), url: findpostUrl(startPid), volumeTitle: null,
    })));
    assert.deepEqual(page.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias'), []);
    assert.deepEqual(page.document.blocks.map((post) => post.postId), ['9001', '9002', '9003']);
    assert.equal(page.pageComplete, true); assert.equal(page.candidatesComplete, true);
    assert.equal(page.nextPhysicalPage, 2); assert.equal(page.threadEnd, false);
    assert.equal(yamibo.parseDirectory(response, tid).chapters.length, 2);
  }
});

test('Ambiguous mobile line-box catalogues preserve the complete authored candidate block', async () => {
  const original = await threadFixture(1);
  const link = (number, label = `第${number}话`) => `<a href="#pid${80000 - number * 13}">${label}</a>`;
  const grid = (rows) => rows.map((row) => `<div>${row.map((number) => link(number)).join(' ')}</div>`).join('');
  const columnGrid = grid([[1, 3], [2, 4]]);
  const cases = [
    ['already row-ascending', grid([[1, 2], [3, 4]])],
    ['nonconsecutive columns', grid([[1, 5], [3, 7]])],
    ['nonascending columns', grid([[1, 4], [3, 2]])],
    ['short nonfinal row', grid([[1, 4], [2], [3, 5]])],
    ['wider final row', grid([[1, 3], [2, 4, 5]])],
    ['one row', grid([[1, 3, 2, 4]])],
    ['one column', grid([[1], [3], [2], [4]])],
    ['no explicit line boxes', [link(1), link(3), link(2), link(4)].join('\n')],
    ['unsupported div-prefixed tag', `${link(1)} ${link(3)}<div-widget></div-widget>${link(2)} ${link(4)}`],
    ['unsupported br-prefixed tag', `${link(1)} ${link(3)}<br-widget>${link(2)} ${link(4)}`],
    ['unnumbered candidate', columnGrid.replace(link(3), link(3, 'Synthetic side story'))],
    ['duplicate ordinal', columnGrid.replace(link(3), link(3, '第1话'))],
    ['mixed units', columnGrid.replace(link(3), link(3, '第3章'))],
    ['outside candidate prevents partial-block inference', link(5, 'Introduction') + columnGrid],
    ...[
      ['prose', 'Synthetic explanation'], ['nonwhitespace entity', '&#65;'],
      ['noncandidate link', '<a href="https://example.invalid/">Synthetic navigation</a>'],
      ['image', '<img src="https://example.invalid/synthetic.png">'], ['unknown markup', '<span></span>'],
      ['comment', '<!-- synthetic separator -->'], ['other block', '<p></p>'], ['table present', '<table></table>'],
      ['duplicate PID link', link(1)],
    ].map(([name, gap]) => [name, columnGrid.replace(link(1), link(1) + gap)]),
  ];
  for (const [name, markup] of cases) {
    const response = alter(original, (v) => { v.postlist[0].message = markup; });
    const expected = [...new Set([...markup.matchAll(/#pid([0-9]+)"/g)].map((match) => match[1]))];
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.deepEqual(page.candidates.map((candidate) => candidate.startPid), expected, name);
    assert.deepEqual(page.candidates.map((candidate) => candidate.displayOrder), expected.map((_, index) => index), name);
    assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters.map((chapter) => chapter.chapterId),
      expected.map((startPid) => `candidate-${startPid}`), name);
  }
});

test('First owner directory with one valid entry wins without later-post contamination', async () => {
  const response = await threadFixture(1);
  const link = (pid, label = pid, page = 2) => `<a href="forum.php?mod=viewthread&tid=${tid}&page=${page}&pid=${pid}">${label}</a>`;
  for (const [first, second, expected, provenance] of [
    [link('9004') + link('9005'), link('9006') + link('9003', 'Other source alias', 1), ['9004', '9005'], '9001'],
    [link('9004'), link('9006') + link('9003', 'Later-source alias', 1), ['9004'], '9001'],
    [link('9004'), link('9006'), ['9004'], '9001'],
    ['<p>No first links.</p>', link('9006'), ['9006'], '9002'],
  ]) {
    const raw = alter(response, (v) => {
      v.postlist[0].message = first;
      v.postlist[1].authorid = '2468'; v.postlist[1].author = 'Fixture owner'; v.postlist[1].message = second;
    });
    const result = yamibo.parseForumPageV3(raw, pageUrl(), forumRequest());
    assert.equal(result.candidatesComplete, true);
    assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.provenancePostId, entry.displayOrder]), expected.map((pid, index) => [pid, provenance, index]));
    assert.deepEqual(result.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias').map((entry) => entry.postId), expected.includes('9003') ? ['9003'] : []);
  }
});

test('Malformed catalogue links are local omissions while long labels retain valid source chronology', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<a href="#pid9004">First chapter</a>' +
      '<a href="#pid9005"></a><a href="#pid9005">' + 'x'.repeat(4097) + '</a>' +
      '<a href="forum.php?mod=viewthread&tid=86420&page=3&pid=9005">Outside page range</a>' +
      '<a href="forum.php?mod=viewthread&tid=123&pid=9005">Other thread</a>' +
      '<a href="javascript:void(0)">Nonchapter</a><a href="#pid9006">Last chapter</a>';
    v.postlist[1].authorid = '2468'; v.postlist[1].message = '<a href="#pid9005">Unselected owner source</a>';
  });
  const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(page.candidatesComplete, true); assert.equal(page.catalogueSource.postId, '9001');
  assert.deepEqual(page.candidates.map(({ startPid, nextStartPid, label }) => [startPid, nextStartPid, label]), [
    ['9004', '9005', 'First chapter'], ['9005', '9006', `${'x'.repeat(511)}…`], ['9006', null, 'Last chapter'],
  ]);
});

test('Candidate labels use 512 Unicode code points without dropping PID provenance or aliases', async () => {
  const supplementary = '\u{1F600}';
  for (const count of [508, 509, 600]) {
    const rawLabel = `第2话 ${supplementary.repeat(count)}`;
    const response = alter(await threadFixture(1), (v) => {
      v.postlist[0].message = `<a href="forum.php?mod=viewthread&tid=${tid}&page=1&pid=9002">${rawLabel}</a><a href="#pid9004">第3话 后续</a>`;
    });
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    const expectedLabel = count === 508 ? rawLabel : `第2话 ${supplementary.repeat(507)}…`;
    assert.equal([...page.candidates[0].label].length, 512);
    assert.equal(page.candidates[0].label, expectedLabel);
    assert.deepEqual(page.candidates.map(({ startPid, nextStartPid, provenancePostId }) => [startPid, nextStartPid, provenancePostId]), [
      ['9002', '9004', '9001'], ['9004', null, '9001'],
    ]);
    assert.equal(page.navigation.catalogueEntries.find((entry) => entry.entryId === 'pid-9002').label, expectedLabel);
    assert.equal(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters[0].title, expectedLabel);
  }
});

test('Raw listed-second pinned manifest precedes declared floor two without entering physical content', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner introduction.</p>';
    v.postlist[1].authorid = '2468'; v.postlist[1].message = '<a href="#pid9004">Declared A</a><a href="#pid9005">Declared B</a>';
    v.postlist.splice(1, 0, { pid: '9006', authorid: '2468', number: '9', message: '<a href="#pid9005">Pinned A</a><a href="#pid9004">Pinned B</a>' });
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.catalogueSource, { kind: 'listedSecond', postId: '9006', authorId: '2468', listedIndex: 1, floor: 9 });
  assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.provenancePostId]), [['9005', '9006'], ['9004', '9006']]);
  assert(!result.document.blocks.some((post) => post.postId === '9006'));
  assert(!serialize(result).includes('listedPosts')); assert(!serialize(result).includes('message'));
});

test('Unique declared floor-two source may occur beyond raw and normalized first two posts', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner introduction.</p>';
    delete v.postlist[1].number;
    v.postlist[2].number = '2'; v.postlist[2].message = '<a href="#pid9005">Chapter B</a><a href="#pid9004">Chapter A</a>';
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.pageComplete, true); assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.catalogueSource, { kind: 'declaredFloorTwo', postId: '9003', authorId: '2468', listedIndex: 2, floor: 2 });
  assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.provenancePostId, entry.displayOrder]), [['9005', '9003', 0], ['9004', '9003', 1]]);
});

test('Raw first role requires reference floor qualification and declared floor two is independent', async () => {
  const response = alter(await threadFixture(1), (v) => {
    // Strong physical floor admission sees floor1, but reference number??floor
    // selects the supplied empty number; nonblank floor metadata disqualifies first.
    v.postlist[0].number = ''; v.postlist[0].floor = '1';
    v.postlist[0].message = '<a href="#pid9004">Not a qualified first manifest</a><a href="#pid9005">Not qualified either</a>';
  });
  const noSource = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(noSource.candidatesComplete, true); assert.deepEqual(noSource.candidates, []); assert.equal(noSource.catalogueSource, null);
  const independent = alter(response, (v) => {
    v.postlist[1].authorid = '2468'; v.postlist[1].message = '<a href="#pid9005">Declared A</a><a href="#pid9004">Declared B</a>';
  });
  const declared = yamibo.parseForumPageV3(independent, pageUrl(), forumRequest());
  assert.deepEqual(declared.catalogueSource, { kind: 'declaredFloorTwo', postId: '9002', authorId: '2468', listedIndex: 1, floor: 2 });
  assert.deepEqual(declared.candidates.map((entry) => entry.startPid), ['9005', '9004']);
  const notListed = alter(independent, (v) => { delete v.postlist[1].number; });
  const disqualified = yamibo.parseForumPageV3(notListed, pageUrl(), forumRequest());
  assert.deepEqual(disqualified.candidates, []); assert.equal(disqualified.catalogueSource, null);
});

test('Floorless listed-second and qualified first roles preserve unknown scalar floor evidence', async () => {
  for (const selectFirst of [false, true]) {
    const response = alter(await threadFixture(1), (v) => {
      delete v.postlist[0].number; delete v.postlist[1].number;
      v.postlist[0].message = selectFirst ? '<a href="#pid9004">First A</a><a href="#pid9005">First B</a>' : '<p>Owner introduction.</p>';
      v.postlist[1].authorid = '2468'; v.postlist[1].message = '<a href="#pid9005">Second A</a><a href="#pid9004">Second B</a>';
    });
    const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.equal(result.candidatesComplete, true);
    assert.deepEqual(result.catalogueSource, { kind: selectFirst ? 'first' : 'listedSecond', postId: selectFirst ? '9001' : '9002', authorId: '2468', listedIndex: selectFirst ? 0 : 1, floor: null });
  }
});

test('Position-only physical floors cannot manufacture declared source floor or floor-two role', async () => {
  for (const selectFirst of [false, true]) {
    const response = alter(await threadFixture(1), (v) => {
      delete v.postlist[0].number; v.postlist[0].position = '1';
      delete v.postlist[1].number; v.postlist[1].position = '2'; v.postlist[1].authorid = '2468';
      v.postlist[0].message = selectFirst ? '<a href="#pid9004">First A</a><a href="#pid9005">First B</a>' : '<p>Owner introduction.</p>';
      v.postlist[1].message = '<a href="#pid9005">Listed A</a><a href="#pid9004">Listed B</a>';
    });
    const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.deepEqual(result.document.blocks.slice(0, 2).map((post) => post.floor), [1, 2]);
    assert.deepEqual(result.catalogueSource, { kind: selectFirst ? 'first' : 'listedSecond', postId: selectFirst ? '9001' : '9002', authorId: '2468', listedIndex: selectFirst ? 0 : 1, floor: null });
  }
  const noDeclaredRole = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner introduction.</p>'; delete v.postlist[1].number;
    delete v.postlist[2].number; v.postlist[2].position = '2';
    v.postlist[2].message = '<a href="#pid9004">Not declared A</a><a href="#pid9005">Not declared B</a>';
  });
  const result = yamibo.parseForumPageV3(noDeclaredRole, pageUrl(), forumRequest());
  assert.deepEqual(result.candidates, []); assert.equal(result.catalogueSource, null);
});

test('Each manifest deduplicates first valid PID and preserves source label and display order', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner introduction.</p><a href="#pid9004">更新说明</a><a href="#pid9004"></a><a href="forum.php?mod=viewthread&tid=123&pid=9004">Foreign</a><a href="#pid9004">First chapter label</a><a href="forum.php?mod=viewthread&tid=86420&page=1&pid=9004">Later alias label</a><a href="#pid9006">Second chapter</a>';
    v.postlist[1].authorid = '2468'; v.postlist[1].author = 'Fixture owner';
    v.postlist[1].message = '<a href="#pid9004">Other-source label</a><a href="#pid9005">Other-source chapter</a>';
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.label, entry.provenancePostId, entry.displayOrder]), [['9004', 'First chapter label', '9001', 0], ['9006', 'Second chapter', '9001', 1]]);
  assert.deepEqual(result.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias'), []);
});

test('Same-thread nonowner links remain untrusted nominations rather than being silently filtered', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner introduction.</p><a href="#pid9002">Ordinary source label</a><a href="#pid9004">Chapter</a>';
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.notEqual(result.document.blocks.find((post) => post.postId === '9002').authorId, result.ownerId);
  assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.candidates.map((entry) => [entry.startPid, entry.displayOrder]), [['9002', 0], ['9004', 1]]);
});

test('Reference notice and chat labels normalize decorations without excluding side stories', async () => {
  const response = alter(await threadFixture(1), (v) => {
    const notices = ['更新说明', '更新說明', '更新通知', '更新公告', '补图', '補圖', '补图通知', '補圖通知', '闲聊', '閒聊', '聊天'];
    v.postlist[0].message = '<p>Owner introduction.</p>' + notices.map((label) => `<a href="#pid9004">【 （ ${label} ）：_—- 】</a>`).join('') + '<a href="#pid9004">番外</a><a href="#pid9005">后日谈</a><a href="#pid9006">特典</a>';
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.candidates.map((entry) => entry.label), ['番外', '后日谈', '特典']);
});

test('Quote and UI marker substrings exclude anchors themselves and nested ancestors case insensitively', async () => {
  const response = alter(await threadFixture(1), (v) => {
    const markers = ['Quote123', 'SIGNATURE-area', 'UserAvatar', 'PSTATUS-note', 'POST-ACTIONS-menu', 'post_action', 'postaction'];
    const voidUi = ['area', 'base', 'br', 'col', 'embed', 'hr', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'].map((tag) => `<${tag} class="avatar pstatus">`).join('');
    v.postlist[0].message = '<p>Owner introduction.</p>' + markers.map((marker) => `<div id="${marker}"><section><a href="#pid9004">Excluded ancestor</a></section></div><a class="${marker}" href="#pid9004">Excluded anchor</a>`).join('') + voidUi + '<img class="avatar" src="/avatar.png"><IMG class="UserAvatar" src="/avatar.png" /><span class="post_action"></span><div class="quote"/><a href="#pid9004">Quoted A</a><a href="#pid9005">Quoted B</a></div><div class="quote"><div/><a href="#pid9004">Nested quoted A</a></div><a href="#pid9005">Nested quoted B</a></div>' + '<a href="#pid9004">Chapter A</a><a href="#pid9005">Chapter B</a>';
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.candidates.map((entry) => entry.label), ['Chapter A', 'Chapter B']);
});

test('Inert first-floor links cannot preempt a second owner manifest or supply physical aliases', async () => {
  const fake = '<a href="forum.php?mod=viewthread&tid=86420&page=1&pid=9001">Wrong source</a>';
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner introduction.</p>' +
      `<div title=">" class="quote"><div title="</div>">Quoted text</div><!-- </div> -->${fake}</div>` +
      `<section title='>' id='UserSignature'><script>const end = "</section>";</script>${fake}</section>` +
      `<span title='${fake}'></span><template>${fake}</template><!-- <div class="quote">${fake} -->`;
    v.postlist[1].authorid = v.thread.authorid; v.postlist[1].author = v.thread.author;
    v.postlist[1].message = `<a title='>' class='post-actions' href='#pid9003'>Wrong label</a>` +
      `<a title=" class='signature' >" href="forum.php?mod=viewthread&tid=86420&page=1&pid=9003"><b title="</a>">Real chapter</b></a>` +
      '<a href="#pid9004">Next chapter</a>';
  });
  const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(page.catalogueSource.kind, 'declaredFloorTwo');
  assert.deepEqual(page.candidates.map(({ startPid, label, provenancePostId }) => [startPid, label, provenancePostId]),
    [['9003', 'Real chapter', '9002'], ['9004', 'Next chapter', '9002']]);
  assert.deepEqual(page.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'alias').map(({ postId, label }) => [postId, label]), [['9003', 'Real chapter']]);
  assert(page.document.blocks[0].blocks.some((block) => block.kind === 'quote' && block.text === 'Quoted text'));
  assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters.map(({ chapterId, title }) => [chapterId, title]),
    [['candidate-9003', 'Real chapter'], ['candidate-9004', 'Next chapter']]);
});

test('Quoted/reply/foreign/conflicting links never nominate owner candidates', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Owner body.</p><blockquote><a href="forum.php?mod=viewthread&tid=86420&pid=9004">Quoted link</a></blockquote><div class="signature"><a href="forum.php?mod=viewthread&tid=86420&pid=9005">Signature link</a></div><a href="forum.php?mod=viewthread&tid=123&pid=9004">Foreign thread</a><a href="forum.php?mod=viewthread&tid=86420&ptid=123&pid=9004">Conflicting thread</a><a href="forum.php?mod=viewthread&tid=86420&pid=9004#pid9005">Conflicting PID</a>';
    v.postlist[1].message = '<a href="forum.php?mod=viewthread&tid=86420&pid=9004">Reader supplied</a>';
  });
  assert.deepEqual(yamibo.parseForumPageV3(response, pageUrl(), forumRequest()).candidates, []);
});

test('Detail and Forum agree on the first original image and contextual later-owner cover', async () => {
  const response = await threadFixture(1);
  const withoutCover = alter(response, (v) => { v.postlist[0].message = '<p>Introduction without a cover.</p>'; });
  assert.equal(yamibo.parseDetailV2(withoutCover, tid).summary.cover, null);
  assert.deepEqual(yamibo.parseForumPageV3(withoutCover, pageUrl(), forumRequest()).coverEvidence, { state: 'absent' });
  const multiple = alter(response, (v) => { v.postlist[0].message += '<img src="/data/attachment/forum/another-cover.png" width="800" height="1200">'; });
  const cover = { url: `${origin}/data/attachment/forum/cover.png`, purpose: 'public' };
  assert.deepEqual(yamibo.parseDetailV2(multiple, tid).summary.cover, cover);
  assert.deepEqual(yamibo.parseForumPageV3(multiple, pageUrl(), forumRequest()).coverEvidence, { state: 'present', resource: cover, postId: '9001' });
  const contextual = alter(withoutCover, (v) => { v.postlist[2].message = '<p>封面</p><img src="/data/attachment/forum/later-cover.png" width="800" height="1200">'; });
  const later = { url: `${origin}/data/attachment/forum/later-cover.png`, purpose: 'public' };
  assert.deepEqual(yamibo.parseDetailV2(contextual, tid).summary.cover, later);
  assert.deepEqual(yamibo.parseForumPageV3(contextual, pageUrl(), forumRequest()).coverEvidence, { state: 'present', resource: later, postId: '9003' });
});

test('PID load is exactly evidenced findpost HTML proof then fresh mobile physical GET preserving PID', async () => {
  const request = postRequest(); const initial = yamibo.buildForumPageRequestV1(request);
  assert.equal(initial.url, `${origin}/forum.php`); assert.equal(initial.method, 'GET'); assert.equal(initial.cache, 'network-only');
  assert.deepEqual(query(initial), { mod: 'redirect', goto: 'findpost', ptid: tid, pid: '9004' });
  const resolution = yamibo.parseForumPostResolutionV1(html(), resolvedUrl(), request);
  assert.deepEqual(resolution, { schemaVersion: 1, sourceId, requestId: request.requestId, threadId: tid, pid: '9004', physicalPage: 2 });
  const second = { ...request, requestId: 'forum-resolved-2', resolvedPhysicalPage: resolution.physicalPage };
  assert.deepEqual(query(yamibo.buildForumPageRequestV1(second)), { module: 'viewthread', tid, page: '2', version: '1' });
  const result = yamibo.parseForumPageV3(await threadFixture(2), pageUrl(2), second);
  assert.equal(result.requestId, second.requestId); assert.equal(result.physicalPage, 2);
  assert(result.document.blocks.some((post) => post.postId === '9004'));
  failure(yamibo.parseForumPageV3(await threadFixture(2), pageUrl(2), { ...second, target: { kind: 'post', pid: '9999' } }), 'malformed');
  failure(yamibo.parseForumPageV3(await threadFixture(2), pageUrl(2), request), 'malformed');
});

test('Literal meta/script redirect evidence is parsed, never executed or guessed', () => {
  const request = postRequest();
  for (const content of [
    `<meta http-equiv="refresh" content="0;url=${resolvedUrl().replaceAll('&', '&amp;')}">`,
    `<script>window.location.href='${resolvedUrl()}';</script>`,
    `<script>location.replace('${resolvedUrl()}');</script>`,
    `<script>window.location.assign('${resolvedUrl()}');</script>`,
  ]) assert.equal(yamibo.parseForumPostResolutionV1(html(content), findpostUrl(), request).physicalPage, 2);
  failure(yamibo.parseForumPostResolutionV1(html(), findpostUrl(), request), 'incomplete');
  failure(yamibo.parseForumPostResolutionV1(html(), resolvedUrl().replace('&page=2', ''), request), 'malformed');
  failure(yamibo.parseForumPostResolutionV1(html(), resolvedUrl(2, '9005'), request), 'malformed');
  failure(yamibo.parseForumPostResolutionV1(html(), resolvedUrl().replace('tid=86420', 'tid=123'), request), 'malformed');
  failure(yamibo.parseForumPostResolutionV1(html(`<script>location.href='${resolvedUrl(3)}';</script>`), resolvedUrl(), request), 'malformed');
  failure(yamibo.parseForumPostResolutionV1(html(`<meta http-equiv="refresh" content="0;url=https://unreviewed.invalid/thread-86420-2-1.html#pid9004">`), findpostUrl(), request), 'access-denied');
  failure(yamibo.parseForumPostResolutionV1(html(), `${origin}/unreviewed.php?tid=86420&page=2&pid=9004`, request), 'malformed');
  failure(yamibo.parseForumPostResolutionV1(html(), resolvedUrl(), forumRequest()), 'invalid-input');
});

test('Inert redirect declarations cannot fabricate or contradict observed navigation', () => {
  const request = postRequest();
  const declarations = (url) => [
    `<!-- <meta http-equiv="refresh" content="0;url=${url}"> -->`,
    `<template><template><meta http-equiv="refresh" content="0;url=${url}"></template></template>`,
    `<noscript><meta http-equiv="refresh" content="0;url=${url}"></noscript>`,
    `<style><meta http-equiv="refresh" content="0;url=${url}"></style>`,
    `<script type="application/json">location.href='${url}';</script>`,
    `<script>// location.href='${url}';\n</script>`,
    `<script>/* location.href='${url}'; */</script>`,
    `<!-- <script>location.href='${url}';</script> -->`,
    `<script>if (false) { location.href='${url}'; }</script>`,
  ];
  for (const content of declarations(resolvedUrl())) failure(yamibo.parseForumPostResolutionV1(html(content), findpostUrl(), request), 'incomplete');
  for (const content of declarations(resolvedUrl(3))) assert.equal(yamibo.parseForumPostResolutionV1(html(content), findpostUrl(), request, resolvedUrl()).physicalPage, 2);
  // Comments are stripped without damaging the // in a quoted https:// URL.
  const live = `<script>/* disabled location.href='${resolvedUrl(3)}'; */\n// disabled redirect\nwindow.location.href='${resolvedUrl()}'; // trailing comment\n</script>`;
  assert.equal(yamibo.parseForumPostResolutionV1(html(live), findpostUrl(), request).physicalPage, 2);
});

test('Resolution destinations bind only closed query components and exact agreeing PID evidence', () => {
  const request = postRequest();
  const invalid = [
    `${origin}/forum.php?mod=viewthread#x&tid=${tid}&page=2&pid=9004`,
    ...['authorid', '%61uthorid', 'AuthorId', 'unknown'].map((name) => `${resolvedUrl().split('#')[0]}&${name}=2468#pid9004`),
    `${origin}/forum.php?mod=viewthread&tid=${tid}&page=2&pid=9005#pid9004`,
    `${origin}/forum.php?mod=viewthread&tid=${tid}&page=2&pid=9004#pid9005`,
    `${origin}/forum.php?mod=viewthread&tid=${tid}&page=2&page=2#pid9004`,
  ];
  for (const location of invalid) {
    failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, location), 'malformed');
    failure(yamibo.parseForumPostResolutionV1(html(`<meta http-equiv="refresh" content="0;url=${location.replaceAll('&', '&amp;')}">`), findpostUrl(), request), 'malformed');
    failure(yamibo.parseForumPostResolutionV1(html(`<script>location.href='${location}';</script>`), findpostUrl(), request), 'malformed');
  }
  // HTTP Location bytes are not HTML attributes: literal &amp; cannot introduce a query field.
  failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, resolvedUrl().replaceAll('&', '&amp;')), 'malformed');
  for (const location of [resolvedUrl().split('#')[0], `${origin}/thread-${tid}-2-1.html#pid9004`, `${resolvedUrl().split('#')[0]}&extra=page%3D1#pid9004`]) {
    assert.equal(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, location).physicalPage, 2);
  }
});

test('host-observed findpost HTTP redirect proves the page only for the exact thread/PID and must agree with body evidence', () => {
  const request = postRequest();
  // Site shape: 301 Location /forum.php?mod=viewthread&tid={tid}&page={page}#pid{pid}; the host never follows it.
  const location = (page = 2, pid = '9004', thread = tid) => `${origin}/forum.php?mod=viewthread&tid=${thread}&page=${page}#pid${pid}`;
  assert.equal(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, location()).physicalPage, 2);
  assert.equal(yamibo.parseForumPostResolutionV1(html(`<script>location.href='${resolvedUrl()}';</script>`), findpostUrl(), request, location()).physicalPage, 2);
  failure(yamibo.parseForumPostResolutionV1(html(`<script>location.href='${resolvedUrl(3)}';</script>`), findpostUrl(), request, location()), 'malformed');
  failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, location(2, '9005')), 'malformed');
  failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, location(2, '9004', '123')), 'malformed');
  failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, `${origin}/forum.php?mod=viewthread&tid=${tid}#pid9004`), 'malformed');
  failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, `${origin}/forum.php?mod=redirect&goto=findpost&ptid=${tid}&pid=9004`), 'malformed');
  failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, location().replace('&page=2', '&page=2&authorid=2468')), 'malformed');
  failure(yamibo.parseForumPostResolutionV1('', findpostUrl(), request, 'https://unreviewed.invalid/forum.php?mod=viewthread&tid=86420&page=2#pid9004'), 'access-denied');
  // A redirect observation is only legal on the findpost request itself.
  failure(yamibo.parseForumPostResolutionV1('', resolvedUrl(), request, location()), 'malformed');
});

test('Projection failures retain typed challenge/session/method/maintenance states and raw JSON guards', async () => {
  for (const [messageval, code] of [['not_loggedin', 'login-required'], ['session_expired', 'session-expired'], ['seccode_error', 'verification-required'], ['nopermission', 'access-denied'], ['method_rejected', 'method-rejected'], ['rate_limited', 'rate-limited'], ['maintenance', 'maintenance'], ['server_error', 'server-unavailable']]) {
    failure(yamibo.parseAccountV1(serialize({ Message: { messageval }, Variables: {} }), accountUrl(), accountRequest()), code);
  }
  for (const code of ['login-required', 'session-expired', 'verification-required', 'rate-limited', 'method-rejected', 'maintenance', 'access-denied', 'server-unavailable', 'cursor-expired', 'unsupported']) {
    const response = serialize({ Message: { messageval: code, messagestr: '' } });
    failure(yamibo.parseAccountV1(response, accountUrl(), accountRequest()), code);
    const legacy = code === 'login-required' || code === 'session-expired' ? 'SESSION_REQUIRED' : code === 'verification-required' ? 'VERIFICATION_REQUIRED' : code === 'rate-limited' ? 'TSUYOMI_SEARCH_RATE_LIMITED' : code === 'cursor-expired' ? 'TSUYOMI_SEARCH_CURSOR_EXPIRED' : code === 'unsupported' ? 'TSUYOMI_PROJECTION:unsupported' : 'MALFORMED_SOURCE_RESPONSE';
    assert.throws(() => yamibo.parseDetail(response, '86420'), new RegExp(legacy));
    const classification = code === 'login-required' || code === 'session-expired' ? 'session-required' : code === 'cursor-expired' ? 'expired-cursor' : code === 'unsupported' ? 'access-denied' : code;
    assert.equal(yamibo.classifyPage(response, pageUrl(), 'detail', '86420'), classification);
  }
  for (const messageval of ['', 'unknown_native_failure']) {
    const response = serialize({ Message: { messageval, messagestr: '' } });
    failure(yamibo.parseAccountV1(response, accountUrl(), accountRequest()), 'malformed');
    assert.throws(() => yamibo.parseDetail(response, '86420'), /MALFORMED_SOURCE_RESPONSE/);
    assert.equal(yamibo.classifyPage(response, pageUrl(), 'detail', '86420'), 'malformed');
  }
  failure(yamibo.parseAccountV1('{"Variables":{"member_uid":"2468","member_uid":"9753","member_username":"Fixture"}}', accountUrl(), accountRequest()), 'malformed');
  failure(yamibo.parseAccountV1('{"Variables":{"member_uid":"2468","member_username":"\\ud800"}}', accountUrl(), accountRequest()), 'malformed');
  failure(yamibo.parseAccountV1(serialize({ Variables: { member_uid: '2468', member_username: 'x'.repeat(262144) } }), accountUrl(), accountRequest()), 'capped');
  let nested = {}; for (let i = 0; i < 17; i++) nested = { nested };
  failure(yamibo.parseAccountV1(serialize({ Variables: nested }), accountUrl(), accountRequest()), 'capped');
  failure(yamibo.parseAccountV1(serialize(await fixture('account')), accountUrl(), accountRequest({ extra: true })), 'invalid-input');
  failure(yamibo.parseForumPageV3(html('<script src="/cdn-cgi/challenge-platform/test"></script>'), pageUrl(), forumRequest()), 'verification-required');
});

test('Missing-board custom and custom/ failures use actual auth across every mobile consumer without accepting denied posts', async () => {
  const thread = JSON.parse(await threadFixture(1));
  const boundary = accountRequest({ requestId: 'denied-boundary', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 1 });
  const mutation = accountRequest({ requestId: 'denied-mutation', bookId: tid, accountId: '2468', action: 'add', recordId: null,
    current: { observedPresent: false, recordId: null, complete: true } });
  for (const messageval of ['custom', 'custom/1', 'custom//1']) {
    for (const [variables, code] of [
      [{}, 'login-required'], [{ auth: '' }, 'login-required'], [{ auth: null }, 'login-required'],
      [{ auth: false }, 'login-required'], [{ auth: 0 }, 'login-required'],
      [{ ...thread.Variables, member_uid: '2468', auth: '' }, 'login-required'],
      [{ auth: 'synthetic-present' }, 'unsupported'],
      [{ ...thread.Variables, member_uid: '0', auth: 'synthetic-present' }, 'unsupported'],
    ]) {
      const response = serialize({ Message: { messageval, messagestr: 'Example:查无此区' }, Variables: variables });
      failure(yamibo.parseHomeV2(response, boardUrl('55'), homeRequest('55')), code);
      failure(yamibo.parseAccountV1(response, accountUrl(), accountRequest()), code);
      failure(yamibo.parseFavoritesPageV1(response, favoriteUrl(), favoritesRequest()), code);
      failure(yamibo.parseFavoriteStateV1(response, favoriteUrl(), stateRequest()), code);
      failure(yamibo.parseForumPageV3(response, pageUrl(), forumRequest()), code);
      failure(yamibo.parseForumBoundaryV1(response, `${pageUrl()}&authorid=2468`, boundary), code);
      failure(yamibo.buildFavoriteMutationV1(response, favoriteUrl(), mutation), code);
      const classification = code === 'login-required' ? 'session-required' : 'access-denied';
      for (const [url, operation] of [[boardUrl('55'), 'home'], [accountUrl(), 'account'],
        [favoriteUrl(), 'favorites'], [favoriteUrl(), 'history'], [pageUrl(), 'detail'],
        [pageUrl(), 'directory'], [pageUrl(), 'chapter'], [pageUrl(), 'search']]) {
        assert.equal(yamibo.classifyPage(response, url, operation, tid, `thread-${tid}-page-1`), operation === 'history' ? 'malformed' : classification);
      }
      const legacy = code === 'login-required' ? /^Error: SESSION_REQUIRED$/ : /^Error: TSUYOMI_PROJECTION:unsupported$/;
      for (const parse of [yamibo.parseDetail, yamibo.parseDetailV2, yamibo.parseDirectory]) {
        assert.throws(() => parse(response, tid), legacy);
      }
      assert.throws(() => yamibo.parseDirectory(response, tid, 'forumCatalogue'), legacy);
      for (const parse of [yamibo.parseChapter, yamibo.parseChapterV2]) {
        assert.throws(() => parse(response, tid, `thread-${tid}-page-1`, 'Unused fallback'), legacy);
      }
      for (const [kind, value] of [['bookId', tid], ['bookUrl', `${origin}/thread-${tid}-1-1.html`]]) {
        const request = { schemaVersion: 1, sourceId, requestId: 'denied-direct-search', kind, value, authorId: null, filters: {}, cursor: null };
        assert.throws(() => yamibo.parseSearchStepV1(response, pageUrl(), request, 0), legacy);
        assert.throws(() => yamibo.parseSearchStepV2(response, pageUrl(), { ...request, schemaVersion: 2 }, 0), legacy);
      }
    }
  }
});

test('Home consumes canonical unsupported before Variables and preserves unrelated custom error classifications', () => {
  const request = homeRequest('55');
  const canonical = { Message: { messageval: 'unsupported', messagestr: '' } };
  failure(yamibo.parseHomeV2(serialize(canonical), boardUrl('55'), request), 'unsupported');
  failure(yamibo.parseHomeV2(serialize({ ...canonical, Variables: null }), boardUrl('55'), request), 'unsupported');
  const response = (messagestr, messageval) => serialize({ Message: { messageval, messagestr }, Variables: {} });
  for (const messageval of ['custom', 'custom//1']) {
    for (const description of ['arbitrary', ':查无此区', 'Example1:查无此区', ' Example:查无此区',
      'Example:查无此区 extra', 'Example:查无此区\n']) {
      failure(yamibo.parseHomeV2(response(description, messageval), boardUrl('55'), request), 'malformed');
    }
    for (const [description, code] of [['login', 'login-required'], ['captcha', 'verification-required'],
      ['Example:查无此区 login', 'login-required']]) {
      failure(yamibo.parseHomeV2(response(description, messageval), boardUrl('55'), request), code);
    }
  }
  for (const messageval of ['unknown', 'customized', 'customized//1']) {
    failure(yamibo.parseHomeV2(response('Example:查无此区', messageval), boardUrl('55'), request), 'malformed');
  }
});

test('Floorless first-owner metadata and multiple images agree without fabricating floors', async () => {
  const raw = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = v.postlist[0].message.replace("alt='Source cover'", "alt='Ordinary image'") +
      '<p>Tags: 校园、慢热</p>' + v.postlist[2].message;
  });
  const expected = yamibo.parseDetailV2(raw, tid);
  assert.deepEqual(expected.summary.cover, { url: `${origin}/data/attachment/forum/cover.png`, purpose: 'public' });
  assert.deepEqual(expected.tags, ['原创', '校园', '慢热']);
  for (const aliases of [{}, { number: null, position: null, floor: null }, { number: '', position: '', floor: '' }]) {
    const response = alter(raw, (v) => {
      delete v.postlist[0].number; Object.assign(v.postlist[0], aliases); delete v.postlist[1].number;
    });
    const detail = yamibo.parseDetailV2(response, tid);
    assert.deepEqual(detail, expected);
    const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.equal(Object.hasOwn(result.document.blocks[0], 'floor'), false);
    assert.equal(Object.hasOwn(result.document.blocks[1], 'floor'), false);
    assert.equal(result.document.blocks[0].blocks.filter((block) => block.kind === 'image').length, 2);
    assert.deepEqual(result.document.identity, { sourceId, remoteBookId: tid, contentId: `thread-${tid}-page-1` });
    assert.equal(result.ownerId, '2468'); assert.equal(result.candidatesComplete, true);
    assert.deepEqual(result.coverEvidence, { state: 'present', resource: expected.summary.cover, postId: '9001' });
  }
});

test('Conflicting account/record aliases and reply targets never establish authority', async () => {
  failure(yamibo.parseAccountV1(alter(await fixture('account'), (v) => { v.member = { uid: '9753', username: 'Other' }; }), accountUrl(), accountRequest()), 'malformed');
  failure(yamibo.parseFavoriteStateV1(alter(await fixture('favorites'), (v) => { v.list[0].favId = '9999'; }), favoriteUrl(), stateRequest()), 'malformed');
  const conflicting = alter(await threadFixture(1), (v) => { v.postlist[1].message = '<blockquote><a href="forum.php?mod=viewthread&tid=86420&ptid=123&pid=9001">Conflicting thread</a></blockquote>'; });
  assert.equal(yamibo.parseForumPageV3(conflicting, pageUrl(), forumRequest()).document.blocks[1].replyToPostId, undefined);
  const multiple = alter(await threadFixture(1), (v) => { v.postlist[1].message = '<blockquote><a href="#pid9001">One</a><a href="#pid9003">Two</a></blockquote>'; });
  assert.equal(yamibo.parseForumPageV3(multiple, pageUrl(), forumRequest()).document.blocks[1].replyToPostId, undefined);
});


test('Forum-v3 emits source-owned next starts without Number truncation or authored-order sorting', async () => {
  const pids = ['9007199254740993', '10', '9007199254740992', '2'];
  const response = alter(await threadFixture(1), (value) => {
    value.postlist[0].message = pids.map((pid, index) => `<a href="#pid${pid}">Chapter ${index + 1}</a>`).join('');
  });
  const result = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.equal(result.candidatesComplete, true);
  assert.deepEqual(result.candidates.map(({ startPid }) => startPid), pids);
  assert.deepEqual(result.candidates.map(({ nextStartPid }) => nextStartPid), [null, '9007199254740992', '9007199254740993', '10']);
  assert.equal(result.threadEnd, false); // Terminal candidate does not claim story completion.
});

test('Large complete authored catalogues retain exact PIDs, source order and chronology without replacing physical content', async () => {
  // Generated independently from synthetic grammar, never from a captured site body.
  const original = await threadFixture(1);
  for (const [count, selectedIndex] of [[257, 0], [640, 1], [4096, 0]]) {
    const chronological = Array.from({ length: count }, (_, index) => String(9007199254740992n + BigInt(index)));
    const authored = [...chronological].reverse();
    const response = alter(original, (v) => {
      v.thread.replies = '2723'; // 908 physical pages are topology, not reads or authored chapters.
      v.postlist[0].message = '<p>Synthetic original introduction.</p>';
      const selected = v.postlist[selectedIndex]; selected.authorid = v.thread.authorid; selected.author = v.thread.author;
      selected.message = '<p>Synthetic owner directory.</p>' + authored.map((pid, index) => `<a href="#pid${pid}">Chapter ${index + 1}</a>`).join('') +
        `<a href="#pid${authored[0]}">Duplicate must not replace first label or consume another candidate</a>`;
      v.postlist[2].message = '<p>Synthetic physical owner body.</p><a href="#pid123456789">Later source cannot contaminate catalogue</a>';
    });
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.equal(page.schemaVersion, 3); assert.equal(page.pageComplete, true); assert.equal(page.candidatesComplete, true);
    assert.equal(page.threadEnd, false); assert.equal(page.nextPhysicalPage, 2);
    const selectedPid = selectedIndex === 0 ? '9001' : '9002';
    assert.deepEqual(page.catalogueSource, { kind: selectedIndex === 0 ? 'first' : 'declaredFloorTwo', postId: selectedPid,
      authorId: '2468', listedIndex: selectedIndex, floor: selectedIndex + 1 });
    assert.deepEqual(page.candidates, authored.map((startPid, displayOrder) => ({ entryId: `candidate-${startPid}`,
      label: `Chapter ${displayOrder + 1}`, startPid, provenancePostId: selectedPid, displayOrder,
      nextStartPid: chronological[count - displayOrder] ?? null })));
    const byPid = new Map(page.candidates.map((candidate) => [candidate.startPid, candidate]));
    const visited = []; let pid = chronological[0];
    while (pid !== null) { visited.push(pid); pid = byPid.get(pid).nextStartPid; }
    assert.deepEqual(visited, chronological);
    assert.deepEqual(page.document.blocks.map((post) => post.postId), ['9001', '9002', '9003']);
    assert.equal(page.navigation.catalogueEntries.length, 908);
    assert(page.navigation.catalogueEntries.every((entry, index) => entry.selectionRole === 'canonical' && entry.physicalPage === index + 1));
    assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters, authored.map((startPid, index) => ({
      chapterId: `candidate-${startPid}`, title: `Chapter ${index + 1}`, url: findpostUrl(startPid), volumeTitle: null,
    })));
    assert.equal(yamibo.parseDirectory(response, tid).chapters.length, 908);
    assert.deepEqual(query(yamibo.buildForumPageRequestV1(postRequest(authored[0]))),
      { mod: 'redirect', goto: 'findpost', ptid: tid, pid: authored[0] });
  }
});

test('4097 distinct eligible starts are capped rather than truncated or returned as a complete directory', async () => {
  const response = alter(await threadFixture(1), (v) => {
    v.postlist[0].message = '<p>Synthetic directory.</p>' + Array.from({ length: 4097 }, (_, index) =>
      `<a href="#pid${9007199254740992n + BigInt(index)}">Chapter ${index + 1}</a>`).join('');
  });
  failure(yamibo.parseForumPageV3(response, pageUrl(), forumRequest()), 'capped');
  assert.throws(() => yamibo.parseDirectory(response, tid, 'forumCatalogue'), /^Error: TSUYOMI_PROJECTION:capped$/);
  assert.equal(yamibo.parseDirectory(response, tid).chapters.length, 2);
});

test('880-page threads retain bounded physical reads and distinct author catalogue evidence', async () => {
  const firstResponse = alter(await threadFixture(1), (v) => { v.thread.replies = '2639'; });
  assert.deepEqual(yamibo.parseDirectory(firstResponse, tid, 'forumCatalogue').chapters,
    [{ chapterId: 'candidate-9004', title: 'Explicit unverified directory link', url: findpostUrl('9004'), volumeTitle: null }]);
  const first = yamibo.parseForumPageV3(firstResponse, pageUrl(), forumRequest());
  assert.equal(first.schemaVersion, 3);
  assert.equal(first.physicalPage, 1); assert.equal(first.pageComplete, true);
  assert.equal(first.nextPhysicalPage, 2); assert.equal(first.threadEnd, false);
  assert.deepEqual(first.document.blocks.map((post) => post.postId), ['9001', '9002', '9003']);
  assert.equal(first.candidatesComplete, true);
  assert.deepEqual(first.candidates.map(({ startPid, nextStartPid, provenancePostId }) => ({ startPid, nextStartPid, provenancePostId })),
    [{ startPid: '9004', nextStartPid: null, provenancePostId: '9001' }]);
  assert.deepEqual(first.catalogueSource, { kind: 'first', postId: '9001', authorId: '2468', listedIndex: 0, floor: 1 });
  const pages = first.navigation.catalogueEntries.filter((entry) => entry.selectionRole === 'canonical');
  assert.equal(pages.length, 880);
  assert.deepEqual(pages.map(({ label, physicalPage }) => ({ label, physicalPage })),
    Array.from({ length: 880 }, (_, index) => ({ label: `第 ${index + 1} 页`, physicalPage: index + 1 })));
  assert.equal(pages.at(-1).contentId, `thread-${tid}-page-880`);
  const request = forumRequest(880);
  assert.deepEqual(query(yamibo.buildForumPageRequestV1(request)), { module: 'viewthread', tid, page: '880', version: '1' });
  const lastResponse = alter(await threadFixture(2), (v) => {
    v.page = v.totalpage = '880'; v.thread.replies = '2639';
    v.postlist.forEach((post, index) => { post.number = String(2638 + index); });
  });
  const last = yamibo.parseForumPageV3(lastResponse, pageUrl(880), request);
  assert.equal(last.schemaVersion, 3);
  assert.equal(last.physicalPage, 880); assert.equal(last.pageComplete, true);
  assert.equal(last.nextPhysicalPage, null); assert.equal(last.threadEnd, true);
  assert.deepEqual(last.document.blocks.map((post) => post.postId), ['9004', '9005', '9006']);
  assert.deepEqual(last.candidates, []); assert.equal(last.candidatesComplete, false);
  assert.equal(last.navigation.revision, first.navigation.revision);
  assert.equal(last.navigation.catalogueEntries.length, 880);
});

test('Opt-in forum directory agrees with V3 author discovery and source-owned PID requests', async () => {
  const first = await threadFixture(1);
  const secondOwner = alter(first, (v) => {
    v.postlist[0].message = '<p>Original introduction without chapter links.</p>';
    v.postlist[1].authorid = v.thread.authorid; v.postlist[1].author = v.thread.author;
    v.postlist[1].message = '<a href="#pid9006">Later chapter</a><a href="#pid9004">Earlier chapter</a>';
  });
  for (const [response, sourceKind] of [[first, 'first'], [secondOwner, 'declaredFloorTwo']]) {
    const forum = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.equal(forum.candidatesComplete, true);
    assert.equal(forum.catalogueSource.kind, sourceKind);
    const directory = yamibo.parseDirectory(response, tid, 'forumCatalogue');
    assert.deepEqual(directory, { sourceId, remoteBookId: tid, chapters: forum.candidates.map((candidate) => {
      const request = yamibo.buildForumPageRequestV1(postRequest(candidate.startPid));
      return { chapterId: candidate.entryId, title: candidate.label,
        url: `${request.url}?${new URLSearchParams(request.query.map(({ name, value }) => [name, value]))}`, volumeTitle: null };
    }) });
    assert.equal(directory.chapters.length, sourceKind === 'first' ? 1 : 2);
    assert.deepEqual(yamibo.parseDirectory(response, tid).chapters.map(({ title }) => title), ['第 1 页', '第 2 页']);
  }
  const noCatalogue = alter(first, (v) => {
    v.postlist[0].message = '<p>Original introduction.</p><blockquote><a href="#pid9004">Quoted chapter</a></blockquote>' +
      '<div class="signature"><a href="#pid9004">Signature chapter</a></div><a href="forum.php?mod=viewthread&tid=123&pid=9004">Foreign chapter</a>';
  });
  const forum = yamibo.parseForumPageV3(noCatalogue, pageUrl(), forumRequest());
  assert.equal(forum.candidatesComplete, true); assert.deepEqual(forum.candidates, []);
  assert.deepEqual(yamibo.parseDirectory(noCatalogue, tid, 'forumCatalogue'), yamibo.parseDirectory(noCatalogue, tid));
});

test('First-floor inline Chapter 1 is included when first-floor elevator links start at Chapter 2', async () => {
  const base = await threadFixture(1);
  const response = alter(base, (v) => {
    v.postlist[0].message = '<p>作品简介</p><p>2-30</p><p><a href="forum.php?mod=redirect&goto=findpost&ptid=86420&pid=9002">第2话 懒散而无聊的日子</a></p><p><a href="forum.php?mod=redirect&goto=findpost&ptid=86420&pid=9004">第3话 夜色霓虹与偶然邂逅</a></p><p>收起</p><p>第1话 伊月树属于我</p><p>看到时钟指针转过14点，我掏出了手机。</p>';
    v.postlist[1].authorid = v.thread.authorid;
    v.postlist[1].author = v.thread.author;
    v.postlist[1].message = '<p>第2话 懒散而无聊的日子</p><p>时间倒流。</p>';
  });
  const forum = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
  assert.deepEqual(forum.candidates.map((c) => ({ entryId: c.entryId, label: c.label, startPid: c.startPid, displayOrder: c.displayOrder, nextStartPid: c.nextStartPid })), [
    { entryId: 'candidate-9001', label: '第1话 伊月树属于我', startPid: '9001', displayOrder: 0, nextStartPid: '9002' },
    { entryId: 'candidate-9002', label: '第2话 懒散而无聊的日子', startPid: '9002', displayOrder: 1, nextStartPid: '9004' },
    { entryId: 'candidate-9004', label: '第3话 夜色霓虹与偶然邂逅', startPid: '9004', displayOrder: 2, nextStartPid: null },
  ]);
  const directory = yamibo.parseDirectory(response, tid, 'forumCatalogue');
  assert.deepEqual(directory.chapters.map((c) => c.title), ['第1话 伊月树属于我', '第2话 懒散而无聊的日子', '第3话 夜色霓虹与偶然邂逅']);
});

test('Inline Chapter 1 requires heading and body after the last elevator, including duplicate anchors', async () => {
  const base = await threadFixture(1);
  const second = '<a href="#pid9002">第2话 次日</a>', third = '<a href="#pid9004">第3话 后日</a>';
  const heading = '<p>第1话 黎明</p>', prose = '<p>她醒了</p>';
  const chrome = '<nav>目录导航</nav><header>目录标题</header><label>章节标签</label><a href="https://example.invalid/">返回目录</a>';
  for (const [message, starts] of [
    [heading + prose + second + third, ['9002', '9004']],
    [second + heading + prose + third, ['9002', '9004']],
    [second + heading + prose + second, ['9002']],
    [second + third + heading, ['9002', '9004']],
    [second + third + heading + chrome, ['9002', '9004']],
    [second + third + heading + prose, ['9001', '9002', '9004']],
    [second + third + heading + chrome + prose, ['9001', '9002', '9004']],
  ]) {
    const response = alter(base, (v) => { v.postlist[0].message = message; });
    const page = yamibo.parseForumPageV3(response, pageUrl(), forumRequest());
    assert.deepEqual(page.candidates.map((candidate) => candidate.startPid), starts);
    assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters.map((chapter) => chapter.chapterId), starts.map((pid) => `candidate-${pid}`));
    if (starts[0] === '9001') {
      assert.equal(page.candidates[0].label, '第1话 黎明');
      assert.equal(page.candidates[0].provenancePostId, '9001');
      assert.equal(page.candidates[0].nextStartPid, '9002');
    }
  }
});
