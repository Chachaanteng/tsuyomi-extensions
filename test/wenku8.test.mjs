// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  classifyPage,
  buildChapterRequest,
  buildDetailRequest,
  buildDirectoryRequest,
  buildSearchRequest,
  buildAuthorSearchRequest,
  buildRemoteLibraryAddRequest,
  buildRemoteLibraryRequest,
  buildHomeRequest,
  parseChapter,
  buildUpdateCheckV2Request,
  parseDetail,
  parseDirectory,
  parseSearch,
  parseRemoteLibrary,
  parseRemoteLibraryAdd,
  buildRemoteLibraryRemoveRequest,
  parseRemoteLibraryRemove,
  buildRemoteLibraryMoveRequest,
  parseRemoteLibraryMove,
  buildRemoteLibraryTargetsRequest,
  parseRemoteLibraryTargets,
  parseHome,
  parseUpdateCheckV2,
} from '../dist/modules/wenku8/index.mjs';

const fixture = (name) => readFile(new URL(`../fixtures/wenku8/${name}.html`, import.meta.url), 'utf8');

test('search normalizes stable book identities and skips malformed cards', async () => {
  const result = parseSearch(await fixture('search'));
  assert.deepEqual(result.items, [
    {
      sourceId: 'org.tsuyomi.wenku8',
      remoteBookId: '1234',
      title: '雾港纪事',
      author: '林川',
      coverUrl: 'https://img.wenku8.com/image/12/1234/1234s.jpg',
      canonicalUrl: 'https://www.wenku8.net/book/1234.htm',
    },
    {
      sourceId: 'org.tsuyomi.wenku8',
      remoteBookId: '5678',
      title: '星环邮差',
      author: '苏遥',
      coverUrl: 'https://img.wenku8.com/image/56/5678/5678s.jpg',
      canonicalUrl: 'https://www.wenku8.net/book/5678.htm',
    },
  ]);
  assert.deepEqual(result.diagnostics, [{ stage: 'search-parse', safeCode: 'malformed-book-card' }]);
});

test('legacy picture-host covers and path prefixes resolve to the live image host', () => {
  const html = `
    <table>
      <tr><td><a href="/book/1234.htm">甲</a></td><td><img src="/files/article/image/12/1234/1234s.jpg"></td></tr>
      <tr><td><a href="/book/5678.htm">乙</a></td><td><img src="https://pic.wenku8.com/files/article/image/56/5678/5678s.jpg"></td></tr>
      <tr><td><a href="/book/9012.htm">丙</a></td><td><img src="http://pic.wenku8.com/files/article/image/90/9012/9012s.jpg"></td></tr>
      <tr><td><a href="/book/3456.htm">丁</a></td><td><img src="/image/34/3456/3456s.jpg"></td></tr>
    </table>`;
  assert.deepEqual(parseSearch(html).items.map((book) => book.coverUrl), [
    'https://img.wenku8.com/image/12/1234/1234s.jpg',
    'https://img.wenku8.com/image/56/5678/5678s.jpg',
    'https://img.wenku8.com/image/90/9012/9012s.jpg',
    'https://img.wenku8.com/image/34/3456/3456s.jpg',
  ]);
});

test('search accepts a same-origin exact-match redirect to the canonical detail page', async () => {
  const result = parseSearch(
    await fixture('detail'),
    'https://www.wenku8.net/modules/article/articleinfo.php?id=1234',
  );
  assert.deepEqual(result.items, [{
    sourceId: 'org.tsuyomi.wenku8',
    remoteBookId: '1234',
    title: '雾港纪事',
    author: '林川',
    coverUrl: 'https://img.wenku8.com/image/12/1234/1234.jpg',
    canonicalUrl: 'https://www.wenku8.net/book/1234.htm',
  }]);
  assert.deepEqual(result.diagnostics, []);
});

test('redirected detail ignores earlier self-link chrome labels', () => {
  const html = '<html><head><title>文学少女 - 野村美月 - 轻小说文库</title></head><body><b>用户帮助</b><a href="/book/1.htm">繁體版</a></body></html>';
  const result = parseSearch(html, 'https://www.wenku8.net/book/1.htm');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.remoteBookId, '1');
  assert.equal(result.items[0]?.title, '文学少女');
});

test('closed same-origin zero-result search is empty without admitting wrong or incomplete pages', async () => {
  const url = 'https://www.wenku8.net/modules/article/search.php?searchtype=articlename';
  const empty = '<html><head><title>轻小说文库</title></head><body><div>“无匹配词”搜索结果</div><table class="grid"></table><div class="pager">1/1</div></body></html>';
  assert.equal(classifyPage(empty, url, 'search'), 'ok');
  assert.deepEqual(parseSearch(empty, url), { items: [], diagnostics: [] });
  assert.equal(classifyPage(empty, 'https://other.example/modules/article/search.php', 'search'), 'malformed');
  assert.equal(classifyPage(empty, undefined, 'search'), 'malformed');
  assert.equal(classifyPage(empty.replace('</html>', ''), url, 'search'), 'malformed');
  assert.equal(classifyPage(empty.replace('1/1', ''), url, 'search'), 'malformed');
  assert.equal(classifyPage(empty.replace('搜索结果', '用户帮助'), url, 'search'), 'malformed');
  assert.equal(classifyPage(empty.replace('</table>', '<tr><td><a href=/book/broken.htm>破损书卡</a></td></tr></table>'), url, 'search'), 'malformed');
  assert.equal(classifyPage(empty.replace('</body>', '<form id="login">请先登录</form></body>'), url, 'search'), 'session-required');
  assert.equal(classifyPage(`${empty}<div>cf-chl-verify</div>`, url, 'search'), 'verification-required');
  assert.equal(classifyPage(await fixture('search'), url, 'search'), 'ok');
});

test('authenticated page markers override stale login chrome', () => {
  const html = `<div>${'<nav>item</nav>'.repeat(300)}<span>欢迎您，xfire233 [</span>${'<section>book</section>'.repeat(300)}<a href="logout.php">退出登录</a>]</div><form id="login">用户登录 验证码 captcha</form>`;
  assert.equal(classifyPage(html), 'ok');
});

test('concrete book anchors override stale login chrome', () => {
  const html = '<a href="/book/1300.htm">文学少女</a><form id="login">用户登录</form>';
  assert.equal(classifyPage(html, 'https://www.wenku8.net/modules/article/search.php'), 'ok');
});

test('admitted canonical detail URL overrides stale login chrome for a usable document title', () => {
  const html = '<html><head><title>文学少女</title></head><body><form id="login">用户登录</form></body></html>';
  assert.equal(classifyPage(html, 'https://www.wenku8.net/book/1300.htm'), 'ok');
  assert.equal(classifyPage(html, 'https://www.wenku8.net/modules/article/search.php'), 'session-required');
  assert.equal(parseSearch(html, 'https://www.wenku8.net/book/1300.htm').items[0]?.title, '文学少女');
  assert.equal(classifyPage('<title>用户登录</title><form id="login">用户登录</form>', 'https://www.wenku8.net/book/1300.htm'), 'session-required');
});

test('redirected live detail title accepts author and imprint suffixes', () => {
  const result = parseSearch(
    '<html><head><title>文学少女 - 野村美月 - Fami通文库 - 轻小说文库</title></head><body></body></html>',
    'https://www.wenku8.net/book/1300.htm',
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].remoteBookId, '1300');
  assert.equal(result.items[0].title, '文学少女');
});

test('detail emits presentation-neutral metadata without source HTML', async () => {
  const detail = parseDetail(await fixture('detail'), '1234');
  assert.equal(detail.summary.title, '雾港纪事');
  assert.equal(detail.summary.author, '林川');
  assert.equal(detail.description, '一名邮差在雾港追寻遗失的航线。此文本为测试用虚构简介。');
  assert.deepEqual(detail.tags, ['奇幻', '冒险']);
  assert.equal(detail.status, '连载中');
  assert.equal(detail.lastUpdatedDate, '2026-02-03');
  assert.equal('rawHtml' in detail, false);
});

test('detail keeps nested live page chrome outside the normalized description', () => {
  const detail = parseDetail(`
    <html><head><title>雾港纪事 - 轻小说文库</title></head><body>
      <div id="content"><div id="intro">受控的作品简介。</div><div class="page-chrome">登录、搜索和评论区。</div></div>
    </body></html>
  `, '1234');
  assert.equal(detail.description, '受控的作品简介。');
});

test('detail extracts only the labelled live introduction and exact cover', async () => {
  const detail = parseDetail(await fixture('detail-labelled-introduction'), '1234');
  assert.equal(detail.description, '一名邮差在雾港追寻遗失的航线。');
  assert.equal(detail.summary.coverUrl, 'https://img.wenku8.com/image/12/1234/1234s.jpg');
  assert.equal(detail.description.includes('同分类推荐'), false);
  assert.equal(detail.lastUpdatedDate, '2024-02-29');
});

test('detail omits missing and invalid labelled source update dates', () => {
  const missing = parseDetail('<h1>雾港纪事</h1>', '1234');
  const invalid = parseDetail('<h1>雾港纪事</h1><span>最后更新：</span><span>2026-02-30</span><br>阅读时间：2030-01-01', '1234');
  const unrelated = parseDetail('<h1>雾港纪事</h1><span>最后更新：尚未发布；阅读时间：2030-01-01</span>', '1234');

  assert.equal(missing.lastUpdatedDate, null);
  assert.equal(invalid.lastUpdatedDate, null);
  assert.equal(unrelated.lastUpdatedDate, null);
});

test('directory preserves order and deduplicates by stable chapter identity', async () => {
  const directory = parseDirectory(await fixture('directory'), '1234');
  assert.deepEqual(directory.chapters, [
    { chapterId: '10001', title: '第一章 雾中的灯塔', url: 'https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=10001', volumeTitle: '第一卷' },
    { chapterId: '10002', title: '第二章 旧船票', url: 'https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=10002', volumeTitle: '第一卷' },
  ]);
});

test('update-check-v2 uses its signed read-only directory request and emits no raw chapter payload', async () => {
  assert.deepEqual(buildUpdateCheckV2Request('1234'), {
    url: 'https://www.wenku8.net/modules/article/reader.php',
    query: [{ name: 'aid', value: '1234' }],
    queryEncoding: 'utf-8',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'network-only',
    referrerUrl: 'https://www.wenku8.net/index.php',
  });
  const baseline = parseUpdateCheckV2(await fixture('directory'), '1234');
  assert.equal(baseline.complete, true);
  assert.equal(baseline.order, 'source');
  assert.deepEqual(baseline.chapters.map((chapter) => chapter.chapterId), ['10001', '10002']);
  assert.equal('url' in baseline.chapters[0], false);
  assert.equal(baseline.lastUpdatedDate, null);

  const appended = parseUpdateCheckV2(await fixture('update-directory-appended'), '1234');
  assert.deepEqual(appended.chapters.map((chapter) => chapter.chapterId), ['10001', '10002', '10003']);
  assert.equal(appended.lastUpdatedDate, '2026-09-07');
  const reordered = parseUpdateCheckV2(await fixture('update-directory-reordered'), '1234');
  assert.deepEqual(reordered.chapters.map((chapter) => chapter.chapterId), ['10002', '10001', '10003']);
  assert.equal(
    classifyPage(await fixture('update-directory-appended'), 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'update-check', '1234'),
    'ok',
  );
  const challenge = await fixture('challenge');
  const wrongIdentity = await fixture('update-directory-wrong-identity');
  const partial = await fixture('update-directory-partial');
  const truncated = await fixture('update-directory-truncated-with-chapter');
  const paginated = await fixture('update-directory-paginated');
  const noncanonical = await fixture('update-directory-noncanonical');
  assert.equal(classifyPage(challenge, 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'update-check', '1234'), 'verification-required');
  assert.equal(classifyPage(truncated, 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'update-check', '1234'), 'malformed');
  assert.equal(classifyPage(paginated, 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'update-check', '1234'), 'malformed');
  assert.equal(classifyPage(noncanonical, 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'update-check', '1234'), 'malformed');
  assert.throws(() => parseUpdateCheckV2('<html><body><div id="list"></div></body></html>', '1234'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.throws(() => parseUpdateCheckV2(wrongIdentity, '1234'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.throws(() => parseUpdateCheckV2(partial, '1234'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.throws(() => parseUpdateCheckV2(truncated, '1234'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.throws(() => parseUpdateCheckV2(paginated, '1234'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.throws(() => parseUpdateCheckV2(noncanonical, '1234'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.deepEqual(parseDirectory(truncated, '1234').chapters.map((chapter) => chapter.chapterId), ['10001', '10002', '10003']);
  assert.throws(() => buildUpdateCheckV2Request('9999999999999'), /INVALID_BOOK_ID/);
});

test('update checks admit the standalone css directory without unrelated links and reject incomplete or ambiguous tables', async () => {
  const html = await fixture('update-directory-dynamic');
  const url = 'https://www.wenku8.net/modules/article/reader.php?aid=1234';
  assert.equal(classifyPage(html, url, 'update-check', '1234'), 'ok');
  assert.deepEqual(parseUpdateCheckV2(html, '1234').chapters.map(({ chapterId }) => chapterId), ['10001', '10002']);
  const invalidDocuments = [
    html.replace('</table>\n<div id="adbottom">', '<div id="adbottom">'),
    html.replace('</html>', ''),
    html.replace('class="recommendations"', 'class="css"'),
    html.replace('class="css"', 'class="css-other"'),
    html.replace('</body>', '<a href="?page=2">下一页</a></body>'),
    html.replaceAll('aid=1234', 'aid=9999'),
  ];
  for (const invalid of invalidDocuments) {
    assert.equal(classifyPage(invalid, url, 'update-check', '1234'), 'malformed');
    assert.throws(() => parseUpdateCheckV2(invalid, '1234'), /INCOMPLETE_UPDATE_DIRECTORY/);
  }
  assert.equal(classifyPage(html, url.replace('1234', '9999'), 'update-check', '1234'), 'malformed');
});

test('chapter emits ordered structured paragraphs and excludes navigation chrome', async () => {
  const document = parseChapter(await fixture('chapter'), '1234', '10001', 'fallback');
  assert.equal(document.contentId, '10001');
  assert.equal(document.title, '第一章 雾中的灯塔');
  assert.deepEqual(document.blocks, [
    { kind: 'paragraph', blockId: 'p-0001', text: '清晨的海雾漫过石阶，灯塔只剩一圈微光。' },
    { kind: 'paragraph', blockId: 'p-0002', text: '邮差把未署名的信收入防水袋，沿着旧轨道继续前行。' },
  ]);
  assert.throws(() => parseChapter('<html><div id="content"></div></html>', '1234', '10001', 'fallback'), /EMPTY_SOURCE_RESPONSE/);
});

test('chapter balances nested live containers and excludes the duplicated title paragraph', () => {
  const document = parseChapter(`
    <html><body><div id="contentmain">
      <div class="chapter-heading"><p>第一章 雾中的灯塔</p></div>
      <div class="chapter-body">
        <p>第一段测试正文。</p>
        <p>第二段测试正文。</p>
      </div>
      <ul id="contentdp"><li>下一章</li></ul>
    </div></body></html>
  `, '1234', '10001', '第一章 雾中的灯塔');
  assert.deepEqual(document.blocks, [
    { kind: 'paragraph', blockId: 'p-0001', text: '第一段测试正文。' },
    { kind: 'paragraph', blockId: 'p-0002', text: '第二段测试正文。' },
  ]);
});

test('image-only chapter is admitted and emits normalized illustration blocks', async () => {
  const html = await fixture('chapter-illustrations');
  assert.equal(
    classifyPage(html, 'https://www.wenku8.net/novel/12/1234/10003.htm', 'chapter', '1234', '10003'),
    'ok',
  );
  const document = parseChapter(html, '1234', '10003', '第一卷 插图');
  assert.deepEqual(document.blocks, [
    {
      kind: 'image',
      blockId: 'i-0001',
      url: 'https://pic.777743.xyz/12/1234/10003/1.jpg',
      altText: '港口插图',
      width: 1073,
      height: 1600,
    },
    {
      kind: 'image',
      blockId: 'i-0002',
      url: 'https://pic.777743.xyz/12/1234/10003/2.jpg',
      altText: '第一卷 插图 插图 2',
      width: null,
      height: null,
    },
  ]);
});

test('mixed chapter preserves prose and illustration order', () => {
  const document = parseChapter(`
    <div id="content">
      <p>插图前的正文。</p>
      <img class="imagecontent" src="https://pic.777743.xyz/12/1234/10004/1.jpg" alt="场景">
      <p>插图后的正文。</p>
    </div>
  `, '1234', '10004', '混合章节');
  assert.deepEqual(document.blocks.map((block) => block.kind), ['paragraph', 'image', 'paragraph']);
});

test('request builders use live Wenku8 routes and admit cacheable reads while keeping update checks and remote-library mutations network-only', () => {
  const search = buildSearchRequest('文学少女', 1);
  assert.equal(search.url, 'https://www.wenku8.net/modules/article/search.php');
  assert.deepEqual(search.query, [
    { name: 'searchtype', value: 'articlename' },
    { name: 'searchkey', value: '文学少女' },
    { name: 'page', value: '1' },
  ]);
  assert.equal(search.queryEncoding, 'gb18030');
  assert.equal(search.decode, 'gb18030');
  assert.equal(search.cache, 'default');
  const author = buildAuthorSearchRequest('林川', 1);
  assert.deepEqual(author.query, [
    { name: 'searchtype', value: 'author' },
    { name: 'searchkey', value: '林川' },
    { name: 'page', value: '1' },
  ]);
  assert.equal(author.queryEncoding, search.queryEncoding);
  assert.equal(author.decode, search.decode);
  assert.equal(author.cache, search.cache);
  assert.equal(buildDetailRequest('1234').url, 'https://www.wenku8.net/book/1234.htm');
  assert.equal(buildDirectoryRequest('1234').url, 'https://www.wenku8.net/modules/article/reader.php?aid=1234');
  assert.equal(
    buildChapterRequest('/modules/article/reader.php?aid=1234&cid=10001', '1234', '10001').cache,
    'default',
  );
  assert.throws(() => buildChapterRequest('https://outside.example/10001.htm', '1234', '10001'), /ORIGIN_NOT_GRANTED/);
  assert.throws(
    () => buildChapterRequest('/modules/article/reader.php?aid=9999&cid=10001', '1234', '10001'),
    /CHAPTER_IDENTITY_MISMATCH/,
  );
});

test('source Home exposes source-ordered homepage recommendations, category tags, and bounded catalog data', async () => {
  assert.deepEqual(buildHomeRequest(null, {}), {
    url: 'https://www.wenku8.net/index.php',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'default',
    referrerUrl: 'https://www.wenku8.net/',
  });
  assert.deepEqual(buildHomeRequest(null, { view: 'category', tag: 'fantasy', sort: '2' }), {
    url: 'https://www.wenku8.net/modules/article/tags.php',
    query: [
      { name: 't', value: '奇幻' },
      { name: 'v', value: '2' },
      { name: 'page', value: '1' },
    ],
    queryEncoding: 'gb18030',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'default',
    referrerUrl: 'https://www.wenku8.net/',
  });
  assert.deepEqual(buildHomeRequest(null, { view: 'recommend', feature: 'sugoi-2026' }), {
    url: 'https://www.wenku8.net/zt/sugoi/2026.php',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'default',
    referrerUrl: 'https://www.wenku8.net/',
  });

  const page = parseHome(await fixture('home-index'), null, {});
  assert.equal(page.schemaVersion, 1);
  assert.equal(page.title, 'Wenku8 书库');
  assert.deepEqual(page.selectedFilters, { view: 'recommend' });
  assert.deepEqual(page.filters[0].options.map((option) => option.label), ['推荐', '分类', '排行', '完结']);
  assert.deepEqual(page.sections.map((section) => section.title), ['7月新番', '新书风云榜', '本周会员推荐榜']);
  assert.deepEqual(page.sections.map((section) => section.items.map((book) => book.remoteBookId)), [
    ['1234', '5678'],
    ['9012', '3456'],
    ['7890', '2468'],
  ]);
  assert.deepEqual(page.features, [{
    id: 'sugoi-2026',
    title: '这本轻小说真厉害！2026',
    supportingText: 'TOP20 榜单',
    selectedFilters: { view: 'recommend', feature: 'sugoi-2026' },
  }]);
  const award = parseHome(
    await fixture('home-sugoi-2026'),
    null,
    { view: 'recommend', feature: 'sugoi-2026' },
  );
  assert.equal(award.title, '这本轻小说真厉害！2026');
  assert.deepEqual(award.selectedFilters, { view: 'recommend' });
  assert.deepEqual(award.sections.map((section) => section.title), [
    '文库部门 TOP10',
    '单行本部门 TOP10',
  ]);
  assert.deepEqual(award.sections.map((section) => section.items.map((book) => book.remoteBookId)), [
    ['3988', '2580', '3057', '2930'],
    ['2964', '2767', '2853', '1787'],
  ]);
  assert.equal(award.features, undefined);
  assert.equal(page.nextCursor, null);
  assert.equal(page.complete, true);

  const category = parseHome(await fixture('home'), null, { view: 'category', tag: 'fantasy', sort: '2' });
  assert.deepEqual(category.selectedFilters, { view: 'category', tag: 'fantasy', sort: '2' });
  assert.equal(category.filters[1].label, '题材');
  assert.equal(category.filters[1].options.length, 32);
  assert.equal(category.sections[0].title, '奇幻 · 只看完结');
  assert.equal(classifyPage(await fixture('home-index'), 'https://www.wenku8.net/index.php', 'home'), 'ok');
  assert.equal(classifyPage(await fixture('detail'), 'https://www.wenku8.net/book/1234.htm', 'home'), 'malformed');
  assert.throws(() => buildHomeRequest('page-2', {}), /INVALID_HOME_CURSOR/);
  assert.throws(() => buildHomeRequest(null, { recommendation: 'allvote' }), /INVALID_HOME_FILTER/);
  assert.throws(() => buildHomeRequest(null, { arbitrary: 'value' }), /INVALID_HOME_FILTER/);
  assert.throws(() => buildHomeRequest(null, { view: 'category', feature: 'sugoi-2026' }), /INVALID_HOME_FILTER/);
  assert.throws(() => buildHomeRequest(null, { view: 'recommend', feature: 'outside' }), /INVALID_HOME_FILTER/);
});

test('Home pagination bounds itself by the page ceiling the site declares', () => {
  const catalog = (pager) => `<html><body><main>
    <div class="book-card">
      <a href="/book/1234.htm"><img src="/files/article/image/12/1234/1234s.jpg" alt=""><span>雾港纪事</span></a>
      <p>小说作者：林川</p>
    </div>
  </main>${pager}</body></html>`;
  const selection = { view: 'completed' };

  const linked = parseHome(
    catalog('<nav><a href="/modules/article/toplist.php?sort=fullflag&amp;page=4">下一页</a></nav>'),
    null,
    selection,
  );
  assert.equal(linked.nextCursor, 'page-4');
  assert.equal(linked.complete, false);

  const pagerWithoutNextLink = '<nav><select><option value="page=12">12</option></select></nav>';
  const belowCeiling = parseHome(catalog(pagerWithoutNextLink), 'page-5', selection);
  assert.equal(belowCeiling.nextCursor, 'page-6');
  assert.equal(belowCeiling.complete, false);

  const atCeiling = parseHome(catalog(pagerWithoutNextLink), 'page-12', selection);
  assert.equal(atCeiling.nextCursor, null);
  assert.equal(atCeiling.complete, true);

  const withoutPager = parseHome(catalog(''), 'page-3', selection);
  assert.equal(withoutPager.nextCursor, null);
  assert.equal(withoutPager.complete, true);

  const pageOf = (cursor) =>
    buildHomeRequest(cursor, selection).query?.find((entry) => entry.name === 'page')?.value;
  assert.equal(pageOf('page-1'), '1');
  assert.equal(pageOf('page-1024'), '1024');
  assert.throws(() => buildHomeRequest('page-0', selection), /INVALID_HOME_CURSOR/);
  assert.throws(() => buildHomeRequest('page-100000', selection), /INVALID_HOME_CURSOR/);

  assert.equal(
    buildRemoteLibraryRequest('page-10').url,
    'https://www.wenku8.net/modules/article/bookcase.php?action=list&cursor=page-10',
  );
  assert.equal(
    buildRemoteLibraryRequest('page-1024').url,
    'https://www.wenku8.net/modules/article/bookcase.php?action=list&cursor=page-1024',
  );
  assert.throws(() => buildRemoteLibraryRequest('page-1'), /INVALID_REMOTE_CURSOR/);
});

test('directory accepts live reader query links and keeps exact book identity', () => {
  const directory = parseDirectory(`
    <table class="css"><tr><td class="ccss">
      <a href="/modules/article/reader.php?aid=1234&amp;cid=10001">第一章</a>
      <a href="/modules/article/reader.php?aid=9999&amp;cid=10002">其他书</a>
    </td></tr></table>
  `, '1234');
  assert.deepEqual(directory.chapters, [{
    chapterId: '10001',
    title: '第一章',
    url: 'https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=10001',
    volumeTitle: null,
  }]);
});

test('login and challenge fixtures become typed remediation states', async () => {
  assert.equal(classifyPage(await fixture('login')), 'session-required');
  assert.equal(classifyPage(await fixture('challenge')), 'verification-required');
  assert.equal(classifyPage(await fixture('search')), 'ok');
});

test('Cloudflare passive bot-scoring loader inside a served page is not a challenge', async () => {
  const passive = `<script>(function(){var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';document.getElementsByTagName('head')[0].appendChild(a);})();</script>`;
  const detail = `${await fixture('detail')}${passive}`;
  assert.equal(classifyPage(detail, 'https://www.wenku8.net/book/1234.htm', 'detail', '1234'), 'ok');
  assert.equal(classifyPage(detail, 'https://www.wenku8.net/book/1234.htm'), 'ok');
  assert.equal(classifyPage(`${await fixture('directory')}${passive}`, 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'directory', '1234'), 'ok');
  assert.equal(classifyPage(`${passive}${await fixture('challenge')}`), 'verification-required');
  assert.equal(classifyPage(`${passive}${await fixture('login')}`), 'session-required');
});

test('operation-specific admission rejects wrong Wenku8 page shapes and identities', async () => {
  const search = await fixture('search');
  const detail = await fixture('detail');
  const directory = await fixture('directory');
  const chapter = await fixture('chapter');
  const remoteLibrary = await fixture('remote-library-page-1');

  assert.equal(classifyPage(search, 'https://www.wenku8.net/modules/article/search.php', 'search'), 'ok');
  assert.equal(classifyPage(detail, 'https://www.wenku8.net/book/1234.htm', 'detail', '1234'), 'ok');
  assert.equal(classifyPage(directory, 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'directory', '1234'), 'ok');
  assert.equal(classifyPage(chapter, 'https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=10001', 'chapter', '1234', '10001'), 'ok');
  assert.equal(classifyPage(directory, 'https://www.wenku8.net/modules/article/reader.php?aid=1234', 'chapter', '1234', '10001'), 'malformed');
  assert.equal(classifyPage(detail, 'https://www.wenku8.net/book/5678.htm', 'detail', '1234'), 'malformed');
  assert.equal(classifyPage(await fixture('login'), 'https://www.wenku8.net/modules/article/bookcase.php', 'remote-library'), 'session-required');
  assert.equal(classifyPage(remoteLibrary, 'https://www.wenku8.net/modules/article/bookcase.php', 'remote-library'), 'ok');
});

test('chapter admission ignores bounded navigation chrome outside semantic prose', async () => {
  const chapter = await fixture('chapter-navigation-chrome');
  assert.equal(
    classifyPage(
      chapter,
      'https://www.wenku8.net/modules/article/reader.php?aid=471&cid=20001',
      'chapter',
      '471',
      '20001',
    ),
    'ok',
  );
  assert.equal(parseChapter(chapter, '471', '20001', '第一章').blocks.length, 2);
});

test('chapter admission accepts short non-empty semantic content', async () => {
  const chapter = await fixture('chapter-short');
  assert.equal(
    classifyPage(
      chapter,
      'https://www.wenku8.net/modules/article/reader.php?aid=471&cid=20464',
      'chapter',
      '471',
      '20464',
    ),
    'ok',
  );
  assert.equal(parseChapter(chapter, '471', '20464', '第一章').blocks.length, 1);
});

test('remote favourites pagination is explicit bounded and complete', async () => {
  assert.deepEqual(buildRemoteLibraryRequest(null), {
    url: 'https://www.wenku8.net/modules/article/bookcase.php?action=list',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'network-only',
  });
  const first = parseRemoteLibrary(await fixture('remote-library-page-1'));
  assert.equal(first.complete, false);
  assert.equal(first.nextCursor, 'page-2');
  assert.equal(first.items[0].remoteBookId, '1234');
  assert.equal(first.items[0].remoteTargetId, '1');
  const second = parseRemoteLibrary(await fixture('remote-library-page-2'));
  assert.equal(second.complete, true);
  assert.equal(second.nextCursor, null);
  assert.equal(second.items[0].remoteTargetId, '0');
  assert.throws(() => buildRemoteLibraryRequest(''), /INVALID_REMOTE_CURSOR/);
});

test('remote favourites without image tags derive covers on the admitted picture host', () => {
  const result = parseRemoteLibrary('<table><tr><td><a href="/book/1234.htm">测试书籍</a></td></tr></table>');
  assert.equal(result.items[0].coverUrl, 'https://img.wenku8.com/image/1/1234/1234s.jpg');
  assert.equal(result.items[0].canonicalUrl, 'https://www.wenku8.net/book/1234.htm');
});

test('remote add uses the live idempotent endpoint and binds the exact response identity', async () => {
  assert.deepEqual(buildRemoteLibraryAddRequest('1234'), {
    url: 'https://www.wenku8.net/modules/article/addbookcase.php',
    query: [{ name: 'bid', value: '1234' }],
    queryEncoding: 'utf-8',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'network-only',
  });
  const exactUrl = 'https://www.wenku8.net/modules/article/addbookcase.php?bid=1234';
  assert.deepEqual(parseRemoteLibraryAdd(await fixture('remote-add-applied'), '1234', exactUrl), {
    sourceId: 'org.tsuyomi.wenku8', remoteBookId: '1234', outcome: 'applied',
  });
  assert.equal(parseRemoteLibraryAdd(await fixture('remote-add-already-present'), '1234', exactUrl).outcome, 'already-present');
  assert.throws(() => parseRemoteLibraryAdd('<html>ok</html>', '1234', 'https://www.wenku8.net/modules/article/addbookcase.php?bid=9999'), /REMOTE_ADD_IDENTITY_MISMATCH/);
  assert.throws(() => parseRemoteLibraryAdd('<div class="blocktitle">出现错误！</div><p>权限不足</p>', '1234', exactUrl), /AMBIGUOUS_REMOTE_ADD/);
  assert.throws(() => parseRemoteLibraryAdd('<html>ok</html>', '1234', exactUrl), /AMBIGUOUS_REMOTE_ADD/);
});

test('remote remove is an exact idempotent typed operation', async () => {
  assert.deepEqual(buildRemoteLibraryRemoveRequest('1234'), {
    url: 'https://www.wenku8.net/modules/article/bookcase.php',
    method: 'POST',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    form: { action: 'remove', aid: '1234' },
    decode: 'gb18030',
    cache: 'network-only',
  });
  assert.deepEqual(parseRemoteLibraryRemove('<div data-outcome="applied" data-book-id="1234"></div>', '1234'), {
    sourceId: 'org.tsuyomi.wenku8', remoteBookId: '1234', outcome: 'applied',
  });
  assert.equal(parseRemoteLibraryRemove('<div data-outcome="already-absent" data-book-id="1234"></div>', '1234').outcome, 'already-absent');
  assert.throws(() => parseRemoteLibraryRemove('<div data-outcome="applied" data-book-id="9999"></div>', '1234'), /REMOTE_REMOVE_IDENTITY_MISMATCH/);
  assert.throws(() => parseRemoteLibraryRemove('<table><tr><td><a href="/book/1234.htm">仍在书架</a></td></tr></table>', '1234'), /REMOTE_REMOVE_STILL_PRESENT/);
  assert.throws(() => parseRemoteLibraryRemove('<html>ok</html>', '1234'), /AMBIGUOUS_REMOTE_REMOVE/);
});

test('remote move is an exact idempotent typed operation with target binding', async () => {
  assert.deepEqual(buildRemoteLibraryMoveRequest('1234', 'finished'), {
    url: 'https://www.wenku8.net/modules/article/bookcase.php',
    method: 'POST',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    form: { action: 'move', aid: '1234', target: 'finished' },
    decode: 'gb18030',
    cache: 'network-only',
  });
  assert.deepEqual(parseRemoteLibraryMove('<div data-outcome="applied" data-book-id="1234" data-target-id="finished"></div>', '1234', 'finished'), {
    sourceId: 'org.tsuyomi.wenku8', remoteBookId: '1234', targetId: 'finished', outcome: 'applied',
  });
  assert.equal(parseRemoteLibraryMove('<div data-outcome="already-at-target" data-book-id="1234" data-target-id="finished"></div>', '1234', 'finished').outcome, 'already-at-target');
  assert.throws(() => parseRemoteLibraryMove('<div data-outcome="applied" data-book-id="1234" data-target-id="default"></div>', '1234', 'finished'), /REMOTE_MOVE_IDENTITY_MISMATCH/);
  assert.throws(() => parseRemoteLibraryMove('<html>ok</html>', '1234', 'finished'), /AMBIGUOUS_REMOTE_MOVE/);
});

test('remote targets returns typed folder hierarchy', async () => {
  assert.deepEqual(buildRemoteLibraryTargetsRequest(), {
    url: 'https://www.wenku8.net/modules/article/bookcase.php',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    query: [{ name: 'action', value: 'targets' }],
    queryEncoding: 'gb18030',
    decode: 'gb18030',
    cache: 'network-only',
  });
  const parsedTargets = parseRemoteLibraryTargets(await fixture('remote-library-page-1'));
  assert.equal(parsedTargets.sourceId, 'org.tsuyomi.wenku8');
  assert.deepEqual(parsedTargets.targets.map(({ targetId }) => targetId), ['0', '1']);
  assert.throws(() => parseRemoteLibraryTargets('<html></html>'), /AMBIGUOUS_REMOTE_TARGETS/);
});

test('chapter access denial strips contentdp header while preserving illustrated chapters with denial text', () => {
  const chapterUrl = 'https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=5001';
  const gated = '<html><body><div id="content"><ul id="contentdp"><li>轻小说文库(www.wenku8.com)</li></ul>权限不足</div></body></html>';
  assert.equal(classifyPage(gated, chapterUrl, 'chapter', '1234', '5001'), 'access-denied');
  const illustrated = '<html><body><div id="content"><ul id="contentdp"><li>轻小说文库</li></ul><p>禁止访问</p><img src="https://img.wenku8.com/image/1/1234/5001.jpg"></div></body></html>';
  assert.equal(classifyPage(illustrated, chapterUrl, 'chapter', '1234', '5001'), 'ok');
});

test('legacy HTTP and dot-segment chapter links normalize to canonical reader identity', () => {
  const directory = `<html><body><table class="css">
    <tr><td class="vcss" colspan="4">第一卷</td></tr>
    <tr>
      <td class="ccss"><a href="http://www.wenku8.net/novel/1/1234/../1234/2001.htm">旧版绝对章</a></td>
      <td class="ccss"><a href="../../novel/1/1234/2002.htm">相对上溯章</a></td>
    </tr>
  </table></body></html>`;
  const parsed = parseDirectory(directory, '1234');
  assert.deepEqual(parsed.chapters.map((c) => [c.chapterId, c.url]), [
    ['2001', 'https://www.wenku8.net/novel/1/1234/2001.htm'],
    ['2002', 'https://www.wenku8.net/novel/1/1234/2002.htm'],
  ]);
  assert.equal(
    classifyPage(directory, 'https://www.wenku8.net/novel/1/1234/index.htm', 'directory', '1234'),
    'ok',
  );
});

test('HTML4 top/left login chrome does not block public pages while protected shelf and rate/session notices remain strict', async () => {
  const detail = await fixture('detail');
  const withLegacyChrome = detail.replace(
    '<body>',
    '<body><div id="top"><form id="loginform" action="/login.php"><input type="password" name="password"></form></div><div id="left"><form name="login" action="login.php"><input type="password"></form></div>',
  );
  assert.equal(classifyPage(withLegacyChrome, 'https://www.wenku8.net/book/1234.htm', 'detail', '1234'), 'ok');
  const shelfWithLogin = '<html><body><div id="top"><form id="loginform" action="/login.php"><input type="password"></form></div><div id="bookcase"><a href="/book/1234.htm">书籍</a></div></body></html>';
  assert.equal(classifyPage(shelfWithLogin, 'https://www.wenku8.net/modules/article/bookcase.php', 'remote-library'), 'session-required');
  const rateLimited = '<html><head><title>提示信息</title></head><body><div class="blockcontent">操作太频繁，请稍后再试</div></body></html>';
  assert.equal(classifyPage(rateLimited, 'https://www.wenku8.net/book/1234.htm', 'detail', '1234'), 'rate-limited');
  const expired = '<html><head><title>会话已过期</title></head><body><div class="blockcontent">会话已过期</div></body></html>';
  assert.equal(classifyPage(expired, 'https://www.wenku8.net/modules/article/bookcase.php', 'remote-library'), 'session-expired');
});

test('remote shelf rejects contradictory cursor/complete flags, non-shelf layout tables, and malformed group selects', () => {
  const shelfUrl = 'https://www.wenku8.net/modules/article/bookcase.php';
  assert.equal(classifyPage('<html><body><div id="bookcase">书架为空</div></body></html>', shelfUrl, 'remote-library'), 'ok');
  assert.equal(classifyPage('<html><body><table data-next-cursor="page-2"><tr><td>导航栏</td></tr></table></body></html>', shelfUrl, 'remote-library'), 'malformed');
  const conflicting = '<html><body><table data-next-cursor="page-2" data-complete="true"><tr><td><a href="/book/1234.htm">测试书</a></td></tr></table></body></html>';
  assert.equal(classifyPage(conflicting, shelfUrl, 'remote-library'), 'malformed');
  assert.throws(() => parseRemoteLibrary(conflicting), /MALFORMED_SOURCE_RESPONSE/);
  const brokenGroupRow = '<html><body><table><tr><td>无效行</td><td><select name="classlist"><option value="0" selected>默认</option></select></td></tr></table></body></html>';
  assert.throws(() => parseRemoteLibrary(brokenGroupRow), /MALFORMED_SOURCE_RESPONSE/);
  const emptySelectedGroup = '<html><body><table><tr><td><a href="/book/1234.htm">测试书</a></td><td><select name="classlist"><option value="" selected>空</option></select></td></tr></table></body></html>';
  assert.throws(() => parseRemoteLibrary(emptySelectedGroup), /MALFORMED_SOURCE_RESPONSE/);
});

test('Wenku real bookcase.php readbookcase aid+bid rows, chapter links, caption classlist, and empty counts parse cleanly', () => {
  const shelfUrl = 'https://www.wenku8.net/modules/article/bookcase.php?action=list';
  const liveLikeShelf = `<html><head><title>我的书架 - 轻小说文库</title></head><body>
    <form name="checkform" method="post" action="https://www.wenku8.net/modules/article/bookcase.php">
      <table class="grid">
        <caption>您的书架可收藏 600 本，已收藏 2 本，本组有 2 本。 选择分组
          <select size=1 name=classlist><option value=0 selected>默认书架</option><option value=1>第1组书架</option></select>
        </caption>
        <tr><th>选</th><th>名称</th><th>作者</th><th>最新章节</th><th>书签</th><th>更新</th><th>操作</th></tr>
        <tr>
          <td><input type="checkbox" name="checkid[]" value="90001"></td>
          <td><font color="red">新</font><a href="https://www.wenku8.net/modules/article/readbookcase.php?aid=1973&amp;bid=90001">欢迎来到实力至上主义的教室</a></td>
          <td>衣笠彰梧</td>
          <td><a href="https://www.wenku8.net/modules/article/readbookcase.php?aid=1973&amp;bid=90001&amp;cid=175001">实教特典</a></td>
          <td></td>
          <td>26-11-22</td>
          <td><a href="bookcase.php?delid=90001&amp;classid=0">移除</a></td>
        </tr>
        <tr>
          <td><input type="checkbox" name="checkid[]" value="90002"></td>
          <td><a href="readbookcase.php?bid=90002&amp;aid=2845&amp;indexflag=1">葬送的芙莉莲</a></td>
          <td>时海结以</td>
          <td><a href="readbookcase.php?bid=90002&amp;aid=2845&amp;cid=175002">插图</a></td>
          <td></td>
          <td>26-11-11</td>
          <td><a href="bookcase.php?delid=90002&amp;classid=0">移除</a></td>
        </tr>
      </table>
    </form>
  </body></html>`;
  assert.equal(classifyPage(liveLikeShelf, shelfUrl, 'remote-library'), 'ok');
  const parsed = parseRemoteLibrary(liveLikeShelf);
  assert.equal(parsed.complete, true);
  assert.equal(parsed.nextCursor, null);
  assert.deepEqual(
    parsed.items.map(({ remoteBookId, title, author, remoteTargetId, canonicalUrl }) => [remoteBookId, title, author, remoteTargetId, canonicalUrl]),
    [
      ['1973', '欢迎来到实力至上主义的教室', '衣笠彰梧', '0', 'https://www.wenku8.net/book/1973.htm'],
      ['2845', '葬送的芙莉莲', '时海结以', '0', 'https://www.wenku8.net/book/2845.htm'],
    ],
  );
  const targets = parseRemoteLibraryTargets(liveLikeShelf);
  assert.deepEqual(targets.targets.map(({ targetId, displayName }) => [targetId, displayName]), [['0', '默认书架'], ['1', '第1组书架']]);
  const realEmpty = `<html><body><table><caption>您的书架可收藏 600 本，已收藏 0 本，本组有 0 本。 选择分组 <select name="classlist"><option value="0" selected>默认书架</option></select></caption><tr><th>名称</th></tr></table></body></html>`;
  assert.equal(classifyPage(realEmpty, shelfUrl, 'remote-library'), 'ok');
  assert.deepEqual(parseRemoteLibrary(realEmpty), { items: [], nextCursor: null, complete: true });
  const brokenId = liveLikeShelf.replace('aid=1973&amp;bid=90001', 'aid=bad&amp;bid=90001');
  assert.throws(() => parseRemoteLibrary(brokenId), /MALFORMED_SOURCE_RESPONSE/);
});

test('Wenku classifyPage accepts Cloudflare __cf_chl_* query params on chapter/directory finalUrl while rejecting unknown params and outbound requests', async () => {
  const chapterHtml = await fixture('chapter');
  assert.equal(
    classifyPage(chapterHtml, 'https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=10001&__cf_chl_tk=abc.123-0&__cf_chl_rt_tk=xyz', 'chapter', '1234', '10001'),
    'ok',
  );
  assert.equal(
    classifyPage(chapterHtml, 'https://www.wenku8.net/novel/1/1234/10001.htm?__cf_chl_f_tk=tok', 'chapter', '1234', '10001'),
    'ok',
  );
  assert.equal(
    classifyPage(chapterHtml, 'https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=10001&unexpected=1', 'chapter', '1234', '10001'),
    'malformed',
  );
  assert.equal(
    classifyPage(chapterHtml, 'https://www.wenku8.net/novel/1/1234/10001.htm?unexpected=1', 'chapter', '1234', '10001'),
    'malformed',
  );
  assert.throws(
    () => buildChapterRequest('https://www.wenku8.net/modules/article/reader.php?aid=1234&cid=10001&__cf_chl_tk=abc', '1234', '10001'),
    /CHAPTER_IDENTITY_MISMATCH/,
  );
});

test('Wenku decodeEntities substitutes replacement character for zero, out-of-range, and surrogate numeric references', () => {
  const html = `<html><body><table class="grid">
    <caption>您的书架可收藏 600 本，已收藏 1 本，本组有 1 本。</caption>
    <tr><td><input type="checkbox" value="1"></td><td><a href="https://www.wenku8.net/modules/article/readbookcase.php?aid=1973&amp;bid=1">A&#0;B&#x110000;C&#xd800;D&#57343;E&#x4e2d;</a></td><td>作者</td><td>最新</td><td></td><td>26-11-22</td><td></td></tr>
  </table></body></html>`;
  const result = parseRemoteLibrary(html);
  assert.equal(result.items[0].title, 'A\ufffdB\ufffdC\ufffdD\ufffdE中');
});
