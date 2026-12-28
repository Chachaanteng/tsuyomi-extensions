// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  parseDetail,
  parseDetailV2,
  parseDirectory,
  buildUpdateCheckV2Request,
  parseUpdateCheckV2,
  buildChapterRequest,
  parseChapter,
  parseChapterV2,
  classifyPage,
  getSearchDescriptorV1,
  parseFavoritesPageV1,
} from '../dist/modules/esjzone/index.mjs';

const fixture = (name) => readFile(new URL(`./fixtures/esjzone-${name}.html`, import.meta.url), 'utf8');
const origin = 'https://www.esjzone.one';
const externalUrl = 'https://www.wenku8.net/novel/2/2569/97438.htm';
const externalId = `wenku8:${encodeURIComponent(externalUrl)}`;
const chapterUrl = `${origin}/forum/24680/91.html`;

// These are original sanitized prose and structural cases, not copied source chapters.
test('ESJ detail supplies canonical metadata, lazy cover and a usable grouped directory', async () => {
  const html = await fixture('detail-directory');
  const detail = parseDetail(html, '24680');
  assert.deepEqual(detail.summary, {
    sourceId: 'org.tsuyomi.esjzone', remoteBookId: '24680', title: '受控航线',
    author: '测试作者', coverUrl: `${origin}/assets/covers/24680.jpg`,
    canonicalUrl: `${origin}/detail/24680.html`,
  });
  assert.equal(detail.status, '已完結');
  assert.equal(detail.lastUpdatedDate, '2026-10-11');
  assert.equal(detail.description, '原创受控简介。 不含真实作品内容。');
  assert.deepEqual(detail.tags, ['航线', '冒险', '已完结']);
  assert.equal(detail.directoryAvailable, true);
  assert.equal(getSearchDescriptorV1().directoryAvailable, true);
  assert.equal(classifyPage(html, `${origin}/detail/24680.html`, 'detail', '24680'), 'ok');
  assert.equal(classifyPage(html, `${origin}/detail/24680.html`, 'directory', '24680'), 'ok');
  assert.equal(parseDetail(html.replace('2026年10月11日', '2026年2月30日'), '24680').lastUpdatedDate, null);
  assert.throws(() => parseDetail(html, 'invalid'), /INVALID_BOOK_ID/);
  assert.throws(() => parseDetail(html.replace('/detail/24680.html', '/detail/999.html'), '24680'), /IDENTITY_MISMATCH/);
});

test('ESJ detail omits only inadmissible or empty gallery covers and preserves public URL data', () => {
  const page = (src) => `<html><body><div class="book-detail"><h2>目录</h2></div>
    <div class="product-gallery"><img class="lazyload" title="A > B" data-src="${src}"></div></body></html>`;
  for (const src of ['https://bad..host/a.png', 'https://cdn.example/a%xy', 'https://cdn.example/a[0].png', '/assets/img/empty.jpg']) {
    const html = page(src);
    assert.equal(classifyPage(html, `${origin}/detail/24680.html`, 'detail', '24680'), 'ok');
    assert.equal(parseDetail(html, '24680').summary.coverUrl, null);
    assert.equal(parseDetailV2(html, '24680').summary.cover, null);
  }
  const url = 'https://cdn.example:8443/a%2Fb.png?size[]=2&sig=A%2B%3D&amp;v=1';
  assert.deepEqual(parseDetailV2(page(url.replaceAll('&', '&amp;')), '24680').summary.cover, { url, purpose: 'public' });
});

test('ESJ quoted delimiters retain real grouped links, update proof and gallery images only', () => {
  const html = `<html><body><div class="book-detail"><h2>目录</h2></div>
    <div title="A > B" class="product-gallery"><span title='<img src="/fake.jpg">'></span>
      <img title='A > B data-src="/fake.jpg"' class="lazyload" data-src="/real.jpg"></div>
    <div title='X > Y <div id="chapterList">' id="chapterList"><details title="A > B">
      <summary title='A > B'>卷一</summary><p title='</div><a href="/forum/24680/3.html">假</a>'>
      <a title="A > B href='/forum/24680/4.html' rel='next'" href="/forum/24680/1.html"><span title='C > D'>第一章</span></a></p>
      <a title='B > C' data-title='A > B' href='/forum/24680/2.html'>第二章</a></details>
      <a href="/forum/24680/5.html">末章</a></div></body></html>`;
  const url = `${origin}/detail/24680.html`;
  for (const op of ['detail', 'directory', 'update-check']) assert.equal(classifyPage(html, url, op, '24680'), 'ok');
  assert.equal(parseDetail(html, '24680').summary.coverUrl, `${origin}/real.jpg`);
  const expected = [{ chapterId: '1', title: '第一章' }, { chapterId: '2', title: 'A > B' }, { chapterId: '5', title: '末章' }];
  const directory = parseDirectory(html, '24680');
  assert.equal(directory.complete, true);
  assert.deepEqual(directory.chapters, expected.map((c) => ({ ...c, url: `${origin}/forum/24680/${c.chapterId}.html`, volumeTitle: '卷一' })));
  assert.deepEqual(parseUpdateCheckV2(html, '24680').chapters, expected);
  const deferred = html.replace('<p title=', '<p data-label="X > Y" data-href="/forum/24680/6.html" title=');
  assert.equal(parseDirectory(deferred, '24680').complete, false);
  assert.throws(() => parseUpdateCheckV2(deferred, '24680'), /INCOMPLETE_UPDATE_DIRECTORY/);
});

test('ESJ scans a dense page through the last directory row, duplicate root and conflicting transport', () => {
  const rows = Array.from({ length: 2000 }, (_, i) => `<a href="/forum/24680/${i + 1}.html">第${i + 1}章</a>`).join('');
  const page = (more = '', tail = '') => `<html><body><div class="book-detail"><h2>目录</h2></div><aside>${'<i></i>'.repeat(44000)}</aside><div id="chapterList">${rows}${more}</div>${tail}</body></html>`;
  const html = page();
  assert.equal(classifyPage(html, `${origin}/detail/24680.html`, 'directory', '24680'), 'ok');
  const directory = parseDirectory(html, '24680');
  const expected = Array.from({ length: 2000 }, (_, i) => ({ chapterId: String(i + 1), title: `第${i + 1}章` }));
  assert.equal(directory.complete, true);
  assert.deepEqual(directory.chapters, expected.map((row) => ({ ...row, url: `${origin}/forum/24680/${row.chapterId}.html`, volumeTitle: null })));
  assert.deepEqual(parseUpdateCheckV2(html, '24680').chapters, expected);
  assert.throws(() => parseDirectory(page('<a href="/forum/999/1.html">重复</a>'), '24680'), /MALFORMED_SOURCE_RESPONSE/);
  assert.throws(() => parseDirectory(page('', '<div id="chapterList"></div>'), '24680'), /MALFORMED_SOURCE_RESPONSE/);
});

test('ESJ preserves displayed volume and chapter order, not numeric order or a reversed copy', async () => {
  const directory = parseDirectory(await fixture('detail-directory'), '24680');
  assert.equal(directory.sourceId, 'org.tsuyomi.esjzone');
  assert.equal(directory.remoteBookId, '24680');
  assert.equal(directory.complete, false);
  assert.equal(parseDirectory((await fixture('detail-directory')).replace('<a href="https://unrelated.example/help">一般说明</a>', ''), '24680').complete, true);
  assert.deepEqual(directory.chapters.map((c) => [c.title, c.volumeTitle]), [
    ['起点', '出发'], ['外部第一章', '外部文库卷'], ['外部第二章', '外部文库卷'], ['归航', '返回'],
  ]);
  assert.deepEqual(directory.chapters.map((c) => c.chapterId), [
    '91', externalId, `wenku8:${encodeURIComponent('https://wenku8.cc/novel/2/2569/100605.htm')}`, '7',
  ]);
  assert.equal(new Set(directory.chapters.map((c) => c.chapterId)).size, directory.chapters.length);
  assert.ok(directory.chapters.every((c) => [...c.chapterId].length <= 256));
  assert.equal(directory.chapters[1].url, externalUrl);
  assert.deepEqual(parseDirectory(`<html><body><div id="chapterList"><a href="/forum/24680/1.html">无卷章节</a></div></body></html>`, '24680').chapters[0].volumeTitle, null);
});

test('ESJ merges numbered text-only chapters across groups without changing readable targets or update proof', () => {
  const nonRows = (start, end) => Array.from({ length: end - start + 1 }, (_, i) =>
    `<p class="non">${start + i}. 合成章节</p>`).join('');
  const page = (rows) => `<html><body><div class="book-detail"><h2>受控书籍</h2></div><div id="chapterList">${rows}</div></body></html>`;
  const linked = '<a href="/forum/24680/118.html">239 仍可阅读</a>' +
    `<a href="${externalUrl}">外部文库章节</a>`;
  const group = (section, rows) => `<details><summary>${section}</summary>${rows}</details>`;
  const baseline = page(group('201-300', linked));
  const html = page(group('1-100', nonRows(1, 100)) + group('101-200', nonRows(101, 200)) + group('201-300', nonRows(201, 238) + linked));
  const readableDirectory = parseDirectory(baseline, '24680');
  assert.equal(readableDirectory.complete, true);
  assert.equal(Object.hasOwn(readableDirectory, 'unavailableChapterRanges'), false);
  assert.deepEqual(parseDirectory(html, '24680'), {
    ...readableDirectory, unavailableChapterRanges: [{ start: 1, end: 238 }],
  });
  assert.deepEqual(parseUpdateCheckV2(html, '24680'), parseUpdateCheckV2(baseline, '24680'));
});

test('ESJ unavailable ranges include only explicit ordinary chapter rows not matched by admitted linked labels', () => {
  const html = `<html><body>
    <div class="chapterList"><p class="non">25. 旁栏</p></div>
    <div id="chapterList">
      <p class="non">8. 合成章节</p>
      <details><summary>1-30<p class="non">24. 分组标签</p></summary>
        <p class="non">2. 2040年的旅程</p>
        <p class="other non"><strong>第００３章</strong> 合成章节</p>
        <p class="non">第 4 話　合成章节</p>
        <p class="non">5. 合成章节</p>
        <p class="non">第6回 合成章节</p>
        <p class="non">6. 重复</p>
        <p class="non">7. 合成章节</p>
        <a href="/forum/13579/84.html" data-title="第4章 可读版本">3 可读版本</a>
        <a href="/forum/13579/84.html">5. 可读版本的另一标签</a>
        <p class="non"><a href="/forum/24680/99.html">9. 实际链接</a></p>
        <a href="/forum/24680/98.html"><p class="non">10. 实际链接</p></a>
        <p class="non">11.5 番外</p>
        <p class="non">12 ． 5 番外</p>
        <p class="non">第13.5章 番外</p>
        <p class="non">第14卷 合成卷</p>
        <p class="non">15. 第一卷</p>
        <p class="non">16 - 50</p>
        <p class="non volume-heading">17. 合成卷</p>
        <div class="non">18. 非章节行</div>
        <p class="nonsuch">19. 非章节行</p>
        <div class="help"><p class="non">20. 帮助</p></div>
        <textarea><p class="non">21. 模板文字</p></textarea>
        <template><p class="non">22. 模板内容</p></template>
        <!-- <p class="non">23. 注释</p> -->
        <p title="class='non'">26. 非章节行</p>
        <p class="non" hidden>27. 隐藏模板行</p>
        <p class="non">0. 零</p>
        <p class="non">2147483647. 有效上界</p>
        <p class="non">2147483648. 超过上界</p>
      </details>
    </div>
  </body></html>`;
  const directory = parseDirectory(html, '24680');
  assert.equal(directory.complete, true);
  assert.deepEqual(directory.chapters.map(({ chapterId }) => chapterId), ['84', '99', '98']);
  assert.deepEqual(directory.unavailableChapterRanges, [
    { start: 2, end: 2 }, { start: 6, end: 8 }, { start: 2147483647, end: 2147483647 },
  ]);
});

test('ESJ admits a range-only reading directory without inventing chapters or strict update evidence', () => {
  const bookUrl = `${origin}/detail/24680.html`;
  const page = (rows) => `<html><body><div class="book-detail"><h2>受控书籍</h2></div><div id="chapterList">${rows}</div></body></html>`;
  const ranges = '<details><summary>第一卷</summary><p class="non">1. 合成章节</p><p class="non">2. 合成章节</p></details>';
  const html = page(ranges);
  const ordinary = { sourceId: 'org.tsuyomi.esjzone', remoteBookId: '24680', chapters: [], complete: true, unavailableChapterRanges: [{ start: 1, end: 2 }] };
  assert.deepEqual(parseDirectory(html, '24680'), ordinary);
  assert.equal(classifyPage(html, bookUrl, 'directory', '24680'), 'ok');
  assert.throws(() => parseUpdateCheckV2(html, '24680'), /EMPTY_SOURCE_RESPONSE/);
  assert.equal(classifyPage(html, bookUrl, 'update-check', '24680'), 'malformed');
  assert.throws(() => parseDirectory(page('<p class="non">无编号</p>'), '24680'), /EMPTY_SOURCE_RESPONSE/);
  const deferred = page(ranges + '<p class="non"><span data-href="/forum/24680/3.html">3. 另有待加载目标</span></p>');
  assert.deepEqual(parseDirectory(deferred, '24680'), { ...ordinary, complete: false });
  assert.throws(() => parseUpdateCheckV2(deferred, '24680'), /INCOMPLETE_UPDATE_DIRECTORY/);
  const unsupported = page(ranges + '<p class="non"><a href="https://unrelated.example/3">3. 非受支持链接</a></p>');
  assert.deepEqual(parseDirectory(unsupported, '24680'), { ...ordinary, complete: false });
  assert.throws(() => parseUpdateCheckV2(unsupported, '24680'), /CONTENT_UNSUPPORTED/);
});

test('unlabeled native and external members remain in the complete source-ordered grouped directory', () => {
  const secondExternalUrl = 'https://wenku8.cc/novel/2/2569/100605.htm';
  for (const titleAttribute of ['', ' data-title=""', ' data-title="  "']) {
    const html = `<html><body><div id="chapterList">
      <h3>出发</h3>
      <a href="/forum/24680/91.html">起点</a>
      <a href="/forum/13579/00073.html"${titleAttribute}><span> </span></a>
      <a href="${externalUrl}"${titleAttribute}> </a>
      <details><summary>返回</summary>
        <a href="/forum/13579/00073.html"${titleAttribute}></a>
        <a href="${externalUrl}"${titleAttribute}><span> </span></a>
        <a href="/forum/24680/00007.html"${titleAttribute}></a>
        <a href="${secondExternalUrl}"${titleAttribute}><span></span></a>
        <a href="/forum/24680/5.html">归航</a>
      </details>
    </div></body></html>`;
    const directory = parseDirectory(html, '24680');
    assert.equal(directory.sourceId, 'org.tsuyomi.esjzone');
    assert.equal(directory.remoteBookId, '24680');
    assert.deepEqual(directory.chapters.map((c) => [c.chapterId, c.url, c.volumeTitle]), [
      ['91', chapterUrl, '出发'],
      ['00073', `${origin}/forum/13579/00073.html`, '出发'],
      [externalId, externalUrl, '出发'],
      ['00007', `${origin}/forum/24680/00007.html`, '返回'],
      [`wenku8:${encodeURIComponent(secondExternalUrl)}`, secondExternalUrl, '返回'],
      ['5', `${origin}/forum/24680/5.html`, '返回'],
    ]);
    for (const [href, invalid] of [
      ['/forum/13579/00073.html', 'https://other.example/forum/13579/00073.html'],
      [externalUrl, externalUrl.replace('https:', 'http:')],
    ]) {
      const kept = parseDirectory(html.replace(href, invalid), '24680');
      assert(kept.chapters.some((chapter) => chapter.chapterId === '91'));
      assert(kept.chapters.some((chapter) => chapter.chapterId === '5'));
      assert(!kept.chapters.some((chapter) => chapter.url === invalid));
    }
  }
});

test('same-URL directory labels coalesce at the first source position and volume with the first genuine label', () => {
  const nativeUrl = `${origin}/forum/13579/00073.html`;
  for (const labelsFirst of [false, true]) {
    const html = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList">
      <h3>出发</h3>
      <a href="/forum/24680/91.html">起点</a>
      <a href="${nativeUrl}"${labelsFirst ? ' data-title=" 原生章節 "' : ''}></a>
      <a href="${externalUrl}">${labelsFirst ? '外部章節' : ''}</a>
      <details><summary>返回</summary>
        <a href="${nativeUrl}"${labelsFirst ? '' : ' data-title=" 原生章節 "'}></a>
        <a href="${externalUrl}">${labelsFirst ? '' : '外部章節'}</a>
        <a href="/forum/24680/5.html">归航</a>
      </details>
    </div></body></html>`;
    const expected = [
      { chapterId: '91', title: '起点', url: chapterUrl, volumeTitle: '出发' },
      { chapterId: '00073', title: '原生章節', url: nativeUrl, volumeTitle: '出发' },
      { chapterId: externalId, title: '外部章節', url: externalUrl, volumeTitle: '出发' },
      { chapterId: '5', title: '归航', url: `${origin}/forum/24680/5.html`, volumeTitle: '返回' },
    ];
    assert.deepEqual(parseDirectory(html, '24680').chapters, expected);
    assert.deepEqual(parseUpdateCheckV2(html, '24680').chapters, expected.map(({ chapterId, title }) => ({ chapterId, title })));
    for (const parse of [parseDirectory, parseUpdateCheckV2]) {
      for (const url of [nativeUrl, externalUrl]) {
        const renamed = html.replace('</details>', `<a href="${url}" data-title="不同章節">不同章節</a></details>`);
        assert.deepEqual(parse(renamed, '24680').chapters, parse(html, '24680').chapters);
      }
      const differentTransport = html.replace(nativeUrl, `${origin}/forum/97531/00073.html`);
      assert.throws(() => parse(differentTransport, '24680'), /MALFORMED_SOURCE_RESPONSE/);
    }
  }
});

test('native directory fragments and empty queries normalize to the same reading and update chapter identities', async () => {
  const html = await fixture('detail-directory');
  const directory = parseDirectory(html, '24680');
  const update = parseUpdateCheckV2(html, '24680');
  for (const suffix of ['#content', '?', '?#content', '#content?']) for (const href of [`${chapterUrl}${suffix}`, `/forum/24680/91.html${suffix}`]) {
    const decorated = html.replace('/forum/24680/91.html', href)
      .replace('href="/forum/24680/7.html"', `href="/forum/24680/7.html${suffix}"`);
    const normalized = parseDirectory(decorated, '24680');
    assert.deepEqual(normalized, directory);
    assert.deepEqual(normalized.chapters[0], { chapterId: '91', title: '起点', url: chapterUrl, volumeTitle: '出发' });
    assert.equal(buildChapterRequest(normalized.chapters[0].url, '24680', normalized.chapters[0].chapterId).url, chapterUrl);
    assert.deepEqual(parseUpdateCheckV2(decorated, '24680'), update);
    assert.throws(() => buildChapterRequest(href, '24680', '91'), /IDENTITY_MISMATCH/);
  }
});

test('canonical and empty-query native links coalesce with the first position, volume and title', () => {
  const nativeUrl = `${origin}/forum/1357913579/000073.html`;
  for (const emptyQueryFirst of [false, true]) {
    const hrefs = emptyQueryFirst ? [`${nativeUrl}?#content`, nativeUrl] : [nativeUrl, `${nativeUrl}?#content`];
    const html = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList">
      <h3>出发</h3>
      <a href="/forum/24680/91.html">起点</a>
      <a href="${hrefs[0]}" data-title=" 原生章節 ">首个标签</a>
      <details><summary>返回</summary>
        <a href="/forum/24680/5.html">归航</a>
        <a href="${hrefs[1]}" data-title="不同章節">不同章節</a>
      </details>
    </div></body></html>`;
    const expected = [
      { chapterId: '91', title: '起点', url: chapterUrl, volumeTitle: '出发' },
      { chapterId: '000073', title: '原生章節', url: nativeUrl, volumeTitle: '出发' },
      { chapterId: '5', title: '归航', url: `${origin}/forum/24680/5.html`, volumeTitle: '返回' },
    ];
    assert.deepEqual(parseDirectory(html, '24680'), { sourceId: 'org.tsuyomi.esjzone', remoteBookId: '24680', chapters: expected, complete: true });
    assert.deepEqual(parseUpdateCheckV2(html, '24680').chapters, expected.map(({ chapterId, title }) => ({ chapterId, title })));
  }
});

test('published different-parent native members preserve originating book and numeric content through reading and update', () => {
  const url = `${origin}/forum/13579/00091.html`;
  const html = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList"><a href="${url}#content">受控章節</a></div></body></html>`;
  const directory = parseDirectory(html, '24680');
  const chapter = directory.chapters[0];
  assert.equal(directory.remoteBookId, '24680');
  assert.equal(chapter.chapterId, '00091');
  assert.equal(chapter.url, url);
  assert.deepEqual(parseUpdateCheckV2(html, '24680').chapters, [{ chapterId: '00091', title: '受控章節' }]);
  const request = buildChapterRequest(chapter.url, directory.remoteBookId, chapter.chapterId);
  assert.equal(request.url, url);
  assert.equal(request.referrerUrl, `${origin}/detail/24680.html`);
  const content = `<html><head><link rel="canonical" href="${url}"></head><body><div class="forum-content"><p>原創受控正文。</p><img src="illustration.png"></div></body></html>`;
  assert.equal(classifyPage(content, url, 'chapter', '24680', chapter.chapterId), 'ok');
  const document = parseChapter(content, '24680', chapter.chapterId, chapter.title, chapter.url);
  assert.equal(document.remoteBookId, '24680');
  assert.equal(document.contentId, '00091');
  assert.equal(document.blocks[1].url, `${origin}/forum/13579/illustration.png`);
  assert.throws(() => parseChapter(content, '24680', chapter.chapterId, chapter.title, `${origin}/forum/24680/00091.html`), /IDENTITY_MISMATCH/);
  assert.throws(() => parseDirectory(html.replace('</div></body>', `<a href="${origin}/forum/97531/00091.html">受控章節</a></div></body>`), '24680'), /MALFORMED_SOURCE_RESPONSE/);
});

test('ESJ legacy own-host chapters normalize to HTTPS while preserving cross-parent identity', () => {
  const canonicalUrl = `${origin}/forum/13579/00091.html`;
  for (const host of ['www.esjzone.one', 'www.esjzone.cc', 'www.esjzone.me', 'esjzone.one', 'esjzone.cc']) {
    for (const scheme of ['https:', 'http:', '']) {
      const publishedUrl = `${scheme}//${host}/forum/13579/00091.html`;
      const html = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList"><a href=" ${publishedUrl}?#content ">受控章節</a></div></body></html>`;
      const directory = parseDirectory(html, '24680');
      assert.equal(directory.remoteBookId, '24680');
      assert.deepEqual(directory.chapters.map(({ chapterId, url }) => [chapterId, url]), [['00091', canonicalUrl]]);
      assert.deepEqual(parseUpdateCheckV2(html, '24680').chapters, [{ chapterId: '00091', title: '受控章節' }]);
      assert.equal(buildChapterRequest(directory.chapters[0].url, '24680', '00091').url, canonicalUrl);
      const content = `<html><head><link rel="canonical" href="${publishedUrl}"></head><body><div class="forum-content"><p>受控跨父帖章节正文。</p></div></body></html>`;
      assert.equal(classifyPage(content, canonicalUrl, 'chapter', '24680', '00091'), 'ok');
      assert.equal(parseChapter(content, '24680', '00091', '受控章節', canonicalUrl).remoteBookId, '24680');
    }
  }
});

test('invalid individual directory transports are omitted without repairing them or changing book identity', async () => {
  const html = (await fixture('detail-directory')).replace('<a href="https://unrelated.example/help">一般说明</a>', '');
  const directory = parseDirectory(html, '24680');
  const update = parseUpdateCheckV2(html, '24680');
  assert.equal(directory.complete, true);
  assert.equal(update.complete, true);
  for (const href of [
    'https://other.example/forum/24680/91.html#content',
    'https://www.esjzone.cc.evil.example/forum/24680/91.html',
    'https://www.esjzone.org/forum/24680/91.html',
    'https://user@www.esjzone.one/forum/24680/91.html#content',
    '/forum/24680/91.html/extra#content', '/forum/24680/91.html?preview=1#content',
    '/forum/24680%2f91.html#content', '/forum/24680/%39%31.html#content', `${externalUrl}#content`,
    '/forum/24680/91.html?preview=1', '/forum/24680/91.html?preview=1?#content',
    '/forum/24680/91.html??', '/forum/24680/91.html??#content',
    '/forum/24680/91.html?%3F#content', '/forum/24680/91.html%3F#content',
    'https://www.esjzone.one:443/forum/24680/91.html?#content',
    '/forum/24680/../24680/91.html?#content',
    `${externalUrl}?`, `${externalUrl}?#content`,
  ]) {
    const invalid = html.replace('/forum/24680/91.html', href);
    for (const [parse, original] of [[parseDirectory, directory], [parseUpdateCheckV2, update]]) {
      assert.deepEqual(parse(invalid, '24680'), {
        ...original, complete: false, chapters: original.chapters.filter((chapter) => chapter.chapterId !== '91'),
      }, href);
    }
  }
  for (const parse of [parseDirectory, parseUpdateCheckV2]) {
    assert.throws(() => parse(html.replace('/detail/24680.html', '/detail/24680.html#content'), '24680'), /IDENTITY_MISMATCH/);
  }
});

test('scheme-relative unsupported external links mark mixed directories incomplete and external-only directories unsupported', () => {
  const mixed = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList">
    <a href="/forum/24680/91.html">起点</a>
    <a href="//tieba.baidu.com/p/123">贴吧外链</a>
  </div></body></html>`;
  assert.equal(parseDirectory(mixed, '24680').complete, false);
  assert.equal(parseUpdateCheckV2(mixed, '24680').complete, false);
  const externalOnly = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList">
    <a href="//tieba.baidu.com/p/123">贴吧外链</a>
  </div></body></html>`;
  assert.equal(classifyPage(externalOnly, `${origin}/detail/24680.html`, 'directory', '24680'), 'unsupported');
  assert.throws(() => parseDirectory(externalOnly, '24680'), /CONTENT_UNSUPPORTED/);
});

test('external chapter requests retain ESJ book/content identity and never borrow credentials', async () => {
  const directory = parseDirectory(await fixture('detail-directory'), '24680');
  for (const chapter of directory.chapters) {
    const request = buildChapterRequest(chapter.url, directory.remoteBookId, chapter.chapterId);
    assert.equal(request.url, chapter.url);
    assert.equal(request.method, 'GET');
    assert.deepEqual(Object.keys(request.headers), ['Accept']);
    assert.equal(request.decode, chapter.chapterId.startsWith('wenku8:') ? 'gb18030' : 'auto');
  }
  const document = parseChapter(await fixture('external-chapter'), '24680', externalId, '外部第一章', externalUrl);
  assert.equal(document.sourceId, 'org.tsuyomi.esjzone');
  assert.equal(document.remoteBookId, '24680');
  assert.equal(document.contentId, externalId);
  assert.equal(document.title, '外部第一章');
  assert.deepEqual(document.blocks.map((b) => b.kind), ['paragraph', 'image', 'paragraph']);
  assert.deepEqual(document.blocks.filter((b) => b.kind === 'paragraph').map((b) => b.text), ['受控外部前段。', '受控外部后段。']);
  assert.equal(document.blocks[1].url, 'https://img.wenku8.com/image/2/2569/test-one.jpg');
  assert.equal(JSON.stringify(document).includes('不应混入正文'), false);
});

test('native rich content preserves semantic headings, inline text, quote and lazy images in source order', async () => {
  const html = await fixture('native-chapter');
  const document = parseChapter(html, '24680', '91', '起点', chapterUrl);
  assert.deepEqual(document.blocks.map((b) => b.kind), ['heading', 'paragraph', 'image', 'paragraph', 'paragraph', 'paragraph', 'quote', 'image', 'paragraph']);
  assert.equal(document.blocks[0].level, 3);
  assert.deepEqual(document.blocks.filter((b) => b.text).map((b) => b.text), [
    '受控段落', '前段强调文字。', '图后同段文字。', '下一段。', '下一行。', '受控引用。', '末段 🚀。',
  ]);
  assert.deepEqual(document.blocks.filter((b) => b.kind === 'image').map((b) => [b.url, b.altText]), [
    [`${origin}/assets/illustrations/first.jpg`, '第一张示意图'], ['https://img.kookapp.cn/assets/test-second.png', '第二张示意图'],
  ]);
  assert.equal(document.blocks[2].width, 640);
  assert.equal(document.blocks[2].height, 480);
  assert.equal(new Set(document.blocks.map((b) => b.blockId)).size, document.blocks.length);
  assert.deepEqual(parseChapter(html, '24680', '91', '起点', chapterUrl).blocks, document.blocks);
  assert.equal(JSON.stringify(document).includes('非正文'), false);
  assert.equal(JSON.stringify(document).includes('should_not_be_content'), false);
  assert.equal(classifyPage(html, chapterUrl, 'chapter', '24680', '91'), 'ok');
});

test('all four pinned Wenku8 aliases are validated HTTPS chapter routes, not arbitrary URL escapes', () => {
  for (const host of ['www.wenku8.net', 'wenku8.net', 'www.wenku8.cc', 'wenku8.cc']) {
    const url = `https://${host}/novel/2/2569/97438.htm`;
    const id = `wenku8:${encodeURIComponent(url)}`;
    assert.equal(buildChapterRequest(url, '24680', id).url, url);
  }
  for (const url of [
    'https://www.wenku8.net.evil.example/novel/2/2569/97438.htm',
    'https://user:secret@www.wenku8.net/novel/2/2569/97438.htm',
    'https://www.wenku8.net:443/novel/2/2569/97438.htm',
    `${externalUrl}?redirect=1`, `${externalUrl}#content`,
    'https://www.wenku8.net/novel/2/2569/../97438.htm',
    'https://www.wenku8.net/novel/2/2569/%2e%2e/97438.htm',
  ]) assert.throws(() => buildChapterRequest(url, '24680', `wenku8:${encodeURIComponent(url)}`), /INVALID_CHAPTER_ID/);
  assert.throws(() => buildChapterRequest(externalUrl, '24680', `wenku8:${'x'.repeat(256)}`), /INVALID_CHAPTER_ID/);
  assert.throws(() => buildChapterRequest(externalUrl, '24680', 'wenku8:%not-encoded'), /INVALID_CHAPTER_ID/);
  assert.throws(() => buildChapterRequest(externalUrl.replace('97438', '97439'), '24680', externalId), /IDENTITY_MISMATCH/);
  assert.equal(buildChapterRequest(chapterUrl, '999', '91').referrerUrl, `${origin}/detail/999.html`);
  assert.throws(() => buildChapterRequest(chapterUrl, '24680', '92'), /IDENTITY_MISMATCH/);
  assert.throws(() => buildChapterRequest(chapterUrl, 24680, '91'), /INVALID_BOOK_ID/);
});

test('ESJ HTTP Wenku aliases normalize before directory identity and chapter requests', () => {
  for (const host of ['www.wenku8.net', 'wenku8.net', 'www.wenku8.cc', 'wenku8.cc']) {
    const url = `https://${host}/novel/2/2569/97438.htm`;
    const id = `wenku8:${encodeURIComponent(url)}`;
    const html = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList"><a href=" http://${host}/novel/2/2569/97438.htm ">受控外链章</a></div></body></html>`;
    const directory = parseDirectory(html, '24680');
    assert.deepEqual(directory.chapters.map(({ chapterId, url }) => [chapterId, url]), [[id, url]]);
    assert.deepEqual(parseUpdateCheckV2(html, '24680').chapters, [{ chapterId: id, title: '受控外链章' }]);
    assert.equal(buildChapterRequest(directory.chapters[0].url, '24680', id).url, url);
  }
});

test('Wenku dynamic reader routes decode entities and canonicalize aid/cid before chapter identity', async () => {
  const external = await fixture('external-chapter');
  for (const host of ['www.wenku8.net', 'wenku8.net', 'www.wenku8.cc', 'wenku8.cc']) {
    const url = `https://${host}/modules/article/reader.php?aid=2569&cid=97438`;
    const id = `wenku8:${encodeURIComponent(url)}`;
    for (const query of ['aid=2569&amp;cid=97438', 'cid=97438&#38;aid=2569']) {
      const href = `http://${host}/modules/article/reader.php?${query}`;
      const html = `<html><body><div class="book-detail"><h2>受控書籍</h2></div><div id="chapterList"><a href=" ${href} ">动态文库章</a></div></body></html>`;
      const directory = parseDirectory(html, '24680');
      assert.equal(directory.complete, true);
      assert.deepEqual(directory.chapters.map(({ chapterId, url }) => [chapterId, url]), [[id, url]]);
      assert.equal(parseUpdateCheckV2(html, '24680').complete, true);
      const request = buildChapterRequest(url, '24680', id);
      assert.equal(request.url, url); assert.equal(request.decode, 'gb18030');
      const chapter = external.replace(externalUrl, href);
      assert.equal(classifyPage(chapter, url, 'chapter', '24680', id), 'ok');
      assert.equal(parseChapter(chapter, '24680', id, '动态文库章', url).contentId, id);
    }
  }
  for (const suffix of [
    'aid=1&cid=2&redirect=3', 'aid=1&aid=2&cid=3', 'aid=1', 'aid=x&cid=2',
    `aid=${'1'.repeat(21)}&cid=2`, 'aid=1&cid=2#content', 'aid=1%26cid=2',
  ]) {
    const url = `https://www.wenku8.net/modules/article/reader.php?${suffix}`;
    assert.throws(() => buildChapterRequest(url, '24680', `wenku8:${encodeURIComponent(url)}`), /INVALID_CHAPTER_ID/);
  }
  const reversed = 'https://www.wenku8.net/modules/article/reader.php?cid=2&aid=1';
  assert.throws(() => buildChapterRequest(reversed, '24680', `wenku8:${encodeURIComponent(reversed)}`), /INVALID_CHAPTER_ID/);
});

test('classification rejects unrelated book/chapter/origin redirects and contradictory content identity', async () => {
  const native = await fixture('native-chapter');
  const external = await fixture('external-chapter');
  for (const url of [`${origin}/forum/999/91.html`, `${origin}/forum/24680/92.html`, `${origin}/my/login`, `${chapterUrl}?token=private`, `https://other.example/forum/24680/91.html`]) {
    assert.equal(classifyPage(native, url, 'chapter', '24680', '91'), 'malformed');
  }
  assert.equal(classifyPage(external, externalUrl, 'chapter', '24680', externalId), 'ok');
  for (const url of [externalUrl.replace('97438', '97439'), externalUrl.replace('2569', '2570'), externalUrl.replace('www.wenku8.net', 'www.wenku8.cc'), chapterUrl]) {
    assert.equal(classifyPage(external, url, 'chapter', '24680', externalId), 'malformed');
  }
  assert.equal(classifyPage(native, undefined, 'chapter', '24680', '91'), 'malformed');
  assert.throws(() => parseChapter(native.replace('/forum/24680/91.html', '/forum/999/91.html'), '24680', '91', '起点', chapterUrl), /IDENTITY_MISMATCH/);
  assert.throws(() => parseChapter(external.replace('/2569/97438.htm', '/2570/97438.htm'), '24680', externalId, '外部第一章', externalUrl), /IDENTITY_MISMATCH/);
  assert.equal(classifyPage(await fixture('detail-directory'), `${origin}/detail/999.html`, 'directory', '24680'), 'malformed');
});

test('individual bad links do not discard usable chapters while empty or malformed directories still fail', async () => {
  const html = await fixture('detail-directory');
  for (const href of ['https://other.example/forum/24680/91.html']) {
    const result = parseDirectory(html.replace('/forum/24680/91.html', href), '24680');
    assert(!result.chapters.some((chapter) => chapter.chapterId === '91'));
    assert(result.chapters.some((chapter) => chapter.chapterId === '7'));
  }
  assert.throws(() => parseDirectory(html.replace('<div id="chapterList">', '<div id="missing">'), '24680'), /MALFORMED_SOURCE_RESPONSE/);
  assert.throws(() => parseDirectory('<html><body><div id="chapterList"></div></body></html>', '24680'), /EMPTY_SOURCE_RESPONSE/);
  assert.throws(() => parseDirectory(html.replace('</html>', ''), '24680'), /MALFORMED_SOURCE_RESPONSE/);
});

test('directory and update ignore navigation, volume toggles and decorative chapter attributes', async () => {
  const html = (await fixture('detail-directory')).replace('<a href="https://unrelated.example/help">一般说明</a>', '');
  const decoration = '<a href="javascript:void(0)" onclick="toggleVolume()">Volume toggle</a><a href="/forum/not-a-chapter">Navigation</a><a href="/forum/24680/page/2">Forum navigation</a>' +
    '<a href="/my/view">History</a><a href="/forum/24680/broken.html">Broken</a>' +
    '<a href="?ref=directory">Related action</a><img data-src="icon.png"><span data-src="divider.png"></span>';
  const changed = html.replace('<div id="chapterList">', `<div id="chapterList" data-src="background.png">${decoration}`)
    .replace('href="/forum/24680/91.html"', 'href="/forum/24680/91.html" data-src="/forum/24680/91.html.png" data-url="/track/91" onclick="trackChapter()"')
    .replace('href="/forum/24680/7.html"', 'href="/forum/24680/7.html" data-src="http://www.esjzone.cc/forum/24680/7.html#content"');
  for (const parse of [parseDirectory, parseUpdateCheckV2]) {
    const original = parse(html, '24680');
    assert.equal(original.complete, true);
    assert.deepEqual(parse(changed, '24680'), original);
  }
});

test('login, challenge, missing body and empty chapter never admit error HTML as prose', async () => {
  const native = await fixture('native-chapter');
  const empty = await fixture('empty-chapter');
  const login = '<html><body><form id="login">請先登入</form></body></html>';
  const challenge = '<html><body><div class="cf-chl-verify">安全驗證</div></body></html>';
  assert.equal(classifyPage(login, `${origin}/my/login`, 'chapter', '24680', '91'), 'session-required');
  assert.equal(classifyPage(challenge, chapterUrl, 'chapter', '24680', '91'), 'verification-required');
  assert.throws(() => parseChapter(login, '24680', '91', '起点', chapterUrl), /SESSION_REQUIRED/);
  assert.throws(() => parseChapter(challenge, '24680', '91', '起点', chapterUrl), /VERIFICATION_REQUIRED/);
  assert.throws(() => parseChapter(empty, '24680', '91', '起点', chapterUrl), /EMPTY_SOURCE_RESPONSE/);
  assert.equal(classifyPage(empty, chapterUrl, 'chapter', '24680', '91'), 'malformed');
  assert.throws(() => parseChapter(native.replace('class="forum-content"', 'class="not-content"'), '24680', '91', '起点', chapterUrl), /MALFORMED_SOURCE_RESPONSE/);
  assert.throws(() => parseChapter(native.replace('</html>', ''), '24680', '91', '起点', chapterUrl), /MALFORMED_SOURCE_RESPONSE/);
  const imageOnly = '<html><body><div class="forum-content"><img data-url="/assets/only.png"></div></body></html>';
  assert.deepEqual(parseChapter(imageOnly, '24680', '91', '仅图片', chapterUrl).blocks.map((b) => b.kind), ['image']);
  assert.equal(classifyPage(imageOnly, chapterUrl, 'chapter', '24680', '91'), 'ok');
});

test('public CDN images survive while malformed individual images cannot suppress prose', async () => {
  const html = await fixture('native-chapter');
  for (const url of ['https://new-cdn.example/illustration.jpg', 'https://new-cdn.example:8443/illustration.jpg']) {
    const changed = html.replace('/assets/illustrations/first.jpg', url);
    const document = parseChapter(changed, '24680', '91', '起点', chapterUrl);
    assert(document.blocks.some((block) => block.url === url));
    assert.equal(classifyPage(changed, chapterUrl, 'chapter', '24680', '91'), 'ok');
  }
  for (const url of ['http://new-cdn.example/image.jpg', 'https://secret@new-cdn.example/image.jpg', 'data:image/png;base64,AA']) {
    const changed = html.replace('/assets/illustrations/first.jpg', url);
    const document = parseChapter(changed, '24680', '91', '起点', chapterUrl);
    assert(document.blocks.some((block) => block.kind === 'paragraph'));
    assert(!document.blocks.some((block) => block.url === url));
    assert.equal(classifyPage(changed, chapterUrl, 'chapter', '24680', '91'), 'ok');
  }
  assert.deepEqual(parseChapter('<html><body><div class="forum-content">文字<img src="data:image/png;base64,AA"></div></body></html>', '24680', '91', '起点', chapterUrl).blocks.map((block) => block.kind), ['paragraph']);
});

const chapterPage = (content, tail = '') => `<html><body><div class="forum-content">${content}</div>${tail}</body></html>`;
const chapterArgs = (html) => [html, '24680', '91', '起点', chapterUrl];

test('ESJ chapter classification and projections keep quoted image metadata distinct from markup and prose', () => {
  const image = `<img title='X > Y data-src="/fake.png" width="900001"' alt="A > B" data-src='/real.png' width='40'>`;
  const page = (content) => `<html><body><div title='A > B' class="forum-content"><div title='</div><img src="/fake.png">'>${content}</div></div></body></html>`;
  assert.equal(classifyPage(page(image), chapterUrl, 'chapter', '24680', '91'), 'ok');
  assert.equal(classifyPage(page(''), chapterUrl, 'chapter', '24680', '91'), 'malformed');
  const html = page(`<p title="A > B">甲<img title="X > Y src='/fake.png'">乙${image}丙</p><p>丁</p>`);
  for (const parse of [parseChapter, parseChapterV2]) {
    const { blocks } = parse(...chapterArgs(html));
    assert.deepEqual(blocks.map((b) => b.text ?? b.url ?? b.resource.url), ['甲乙', `${origin}/real.png`, '丙', '丁']);
    assert.equal(blocks[1].altText, 'A > B');
    assert.equal(blocks[1].width, 40);
  }
});

test('ESJ rejected images neither split prose nor merge separate paragraphs; admitted media retain their digest position', () => {
  const bad = '<img src="http://cdn.example/x.png">';
  const html = chapterPage(`<h3>小节</h3><p>甲${bad}乙</p>${bad}<blockquote>丙<img src="/ok.png" alt="图" width="4" height="5">丁</blockquote><hr>`);
  assert.equal(classifyPage(html, chapterUrl, 'chapter', '24680', '91'), 'ok');
  assert.deepEqual(parseChapter(...chapterArgs(html)).blocks.map((b) => b.text ?? b.url ?? b.kind), ['小节', '甲乙', '丙', `${origin}/ok.png`, '丁', 'divider']);
  const expected = [
    { id: 'p-0001', kind: 'heading', text: '小节', level: 3 },
    { id: 'p-0002', kind: 'paragraph', text: '甲乙' },
    { id: 'p-0003', kind: 'quote', text: '丙' },
    { id: 'i-0001', kind: 'image', altText: '图', width: 4, height: 5, resource: { url: `${origin}/ok.png`, purpose: 'public' } },
    { id: 'p-0004', kind: 'quote', text: '丁' },
    { id: 'p-0005', kind: 'divider' },
  ];
  const doc = parseChapterV2(...chapterArgs(html));
  assert.deepEqual(doc.blocks, expected);
  const digest = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
  assert.equal(doc.contentDigest, digest);
  assert.equal(doc.revision, `sha256:${digest}`);
  assert.equal(classifyPage(chapterPage(bad), chapterUrl, 'chapter', '24680', '91'), 'malformed');
});

test('ESJ checks Reader image bounds before admitting or splitting a chapter', () => {
  const alt = '𠀀'.repeat(4096);
  const valid = `<img src="/ok.png" width="5000" height="10000" alt="${alt}">`;
  for (const bad of ['<img src="/bad.png" width="8000" height="8000">', '<img src="/bad.png" height="100001">',
    `<img src="/bad.png" alt="${alt}一">`, '<img src="https://bad..host/a.png">', '<img src="https://cdn.example/a%xy">']) {
    assert.equal(classifyPage(chapterPage(bad), chapterUrl, 'chapter', '24680', '91'), 'malformed');
    const page = chapterPage(`<p>甲${bad}乙</p>${valid}`);
    for (const parse of [parseChapter, parseChapterV2]) {
      const blocks = parse(...chapterArgs(page)).blocks;
      assert.deepEqual(blocks.map((b) => b.text ?? b.altText), ['甲乙', alt]);
    }
  }
});

test('ESJ hashes UTF-8 across word, block and padding boundaries and counts text limits in code points', () => {
  for (let i = 0; i < 64; i++) {
    const text = `${'x'.repeat(i)}𠮷é漢`;
    const doc = parseChapterV2(...chapterArgs(chapterPage(text)));
    const bytes = JSON.stringify([{ id: 'p-0001', kind: 'paragraph', text }]);
    assert.equal(doc.contentDigest, createHash('sha256').update(bytes).digest('hex'));
  }
  for (const [parse, limit] of [[parseChapter, 65536], [parseChapterV2, 200000]]) {
    const text = '文'.repeat(limit - 1) + '𠮷';
    const doc = parse(...chapterArgs(chapterPage(text)));
    assert.deepEqual(doc.blocks.map((block) => block.text), [text]);
    const over = chapterPage(`${text}一`);
    assert.throws(() => parse(...chapterArgs(over)), /MALFORMED_SOURCE_RESPONSE/);
    assert.equal(classifyPage(over, chapterUrl, 'chapter', '24680', '91'), parse === parseChapter ? 'ok' : 'malformed');
  }
});

test('ESJ checks trailing identity, active login and document closure even after usable content', () => {
  const content = '<p>有正文</p><img src="/ok.png">';
  const login = '<form action="/login"><input name="email"><input name="password"></form>';
  for (const [html, code] of [
    [chapterPage(content, login), 'session-required'],
    [chapterPage(content, '<form id = "loginform"></form>'), 'session-required'],
    [chapterPage(content, `<form data-hint="click id='feedback'" ID=login></form>`), 'session-required'],
    [chapterPage(content, '<link rel="canonical" href="/forum/24680/92.html">'), 'malformed'],
    [chapterPage(content).replace('</div>', ''), 'malformed'],
    [chapterPage(content).replace('forum-content', 'forum-content-extra'), 'malformed'],
  ]) {
    assert.equal(classifyPage(html, chapterUrl, 'chapter', '24680', '91'), code);
    assert.throws(() => parseChapterV2(...chapterArgs(html)), /SESSION_REQUIRED|MALFORMED_SOURCE_RESPONSE|CHAPTER_IDENTITY_MISMATCH/);
  }
  for (const form of [
    '<form data-id="login" action="/feedback"></form>',
    `<form data-hint="click id='login'" action="/feedback"></form>`,
    `<form data-hint='click action="/login"' action="/feedback"><input name="email"><input name="password"></form>`,
    `<form action="/login"><input name="email"><input data-hint="field name='password'"></form>`,
  ]) {
    const feedback = chapterPage(content, form);
    assert.equal(classifyPage(feedback, chapterUrl, 'chapter', '24680', '91'), 'ok');
    assert.equal(parseChapterV2(...chapterArgs(feedback)).blocks[0].text, '有正文');
  }
  const passive = chapterPage(content, `<template>${login}</template><nav><a href="/login">登入</a></nav>`);
  assert.equal(classifyPage(passive, chapterUrl, 'chapter', '24680', '91'), 'ok');
});

test('ESJ keeps unowned runtime errors distinct from content rejection, even with matching messages', () => {
  const fault = new Error('MALFORMED_SOURCE_RESPONSE');
  const input = { replace() { throw fault; } };
  assert.throws(() => classifyPage(input, chapterUrl, 'chapter', '24680', '91'), (error) => error === fault);
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.esjzone', requestId: 'probe', get cursor() { throw fault; } };
  assert.throws(() => parseFavoritesPageV1('', `${origin}/my/favorite/udate/1`, request), (error) => error === fault);
  assert.equal(classifyPage(chapterPage('好'), chapterUrl, 'chapter', '24680', '91'), 'ok');
});

test('inactive HTML cannot spoof chapter roots, canonical identity or directory links', async () => {
  const detail = await fixture('detail-directory');
  const spoof = '<script>const dormant = `<div id="chapterList"><a href="/forum/999/1.html">非目录</a></div>`;</script><!-- <link rel="canonical" href="https://evil.example/detail/999.html"> -->';
  const directory = parseDirectory(detail.replace('<body>', `<body>${spoof}`), '24680');
  assert.equal(directory.chapters.length, 4);
  assert.equal(parseDetail(detail.replace('<body>', `<body>${spoof}`), '24680').summary.title, '受控航线');
  const chapter = await fixture('native-chapter');
  const dormant = '<template><div class="forum-content">非正文</div></template><script>const inactive = `<div class="forum-content">非正文</div>`;</script>';
  assert.deepEqual(parseChapter(chapter.replace('<body>', `<body>${dormant}`), '24680', '91', '起点', chapterUrl).blocks, parseChapter(chapter, '24680', '91', '起点', chapterUrl).blocks);
});

test('title-only chapters and expired sessions do not become admitted prose', () => {
  const titleOnly = '<html><body><h2>起点</h2><div class="forum-content"><h2>起点</h2><hr></div></body></html>';
  assert.throws(() => parseChapter(titleOnly, '24680', '91', '起点', chapterUrl), /EMPTY_SOURCE_RESPONSE/);
  assert.equal(classifyPage(titleOnly, chapterUrl, 'chapter', '24680', '91'), 'malformed');
  const expired = '<html><body><div>會話已過期</div></body></html>';
  assert.equal(classifyPage(expired, chapterUrl, 'chapter', '24680', '91'), 'session-required');
  assert.throws(() => parseChapter(expired, '24680', '91', '起点', chapterUrl), /SESSION_REQUIRED/);
});

test('chapter gates ignore layout and examine the complete body without swallowing dialogue or illustrations', () => {
  const page = (content) => `<html><body><div class="col-xl-9"><h2>來源章名</h2><div class="forum-content">${content}</div></div></body></html>`;
  for (const [content, verdict, error] of [
    ['<hr><p>權限不足</p>', 'access-denied', /ACCESS_DENIED/],
    ['<hr><p>禁止访问，請先登入</p>', 'session-required', /SESSION_REQUIRED/],
    ['<hr><p>禁止访问 / 請先登入</p>', 'session-required', /SESSION_REQUIRED/],
    ['<hr><p>禁止访问 ／ 請先登入</p>', 'session-required', /SESSION_REQUIRED/],
    ['<p>您没有权限</p><p>访问被拒绝</p><p>請先登入</p>', 'session-required', /SESSION_REQUIRED/],
    ['<p>禁止访问 — 請先登入</p>', 'session-required', /SESSION_REQUIRED/],
    ['<p>您没有权限访问此页面</p><hr>請先登入', 'session-required', /SESSION_REQUIRED/],
    ['<p>請先登入</p><hr><p>禁止访问</p>', 'session-required', /SESSION_REQUIRED/],
    ['<p>權限不足。請先</p><p>登入；安全驗證</p>', 'verification-required', /VERIFICATION_REQUIRED/],
    ['<p>Access denied</p><p>Session expired.</p>', 'session-required', /SESSION_REQUIRED/],
    [`<p>${'禁止访问，'.repeat(15)}請先登入</p>`, 'session-required', /SESSION_REQUIRED/],
    ['<h3>小節</h3><p>权限</p><hr>不足。', 'access-denied', /ACCESS_DENIED/],
    ['<p>403</p><hr><p>Access denied</p>', 'access-denied', /ACCESS_DENIED/],
    ['<hr><p>For<br>bidden</p>', 'access-denied', /ACCESS_DENIED/],
    ['<hr><pre>For\nbidden</pre>', 'access-denied', /ACCESS_DENIED/],
    ['<p>權\n限 不足</p><q></q>', 'access-denied', /ACCESS_DENIED/],
    ['<p>HTTP</p>403<hr>Access<br>de<br>nied', 'access-denied', /ACCESS_DENIED/],
    ['<p>Too ma<br>ny</p>requests', 'rate-limited', /TSUYOMI_SEARCH_RATE_LIMITED/],
    ['<p>請先</p><br>登入<hr>', 'session-required', /SESSION_REQUIRED/],
    ['<hr><p>Just a</p><p>moment...</p>', 'verification-required', /VERIFICATION_REQUIRED/],
    ['<p>操作太頻繁</p><img src="javascript:bad"><hr>', 'rate-limited', /TSUYOMI_SEARCH_RATE_LIMITED/],
    ['<p>會話已過期</p><hr>', 'session-required', /SESSION_REQUIRED/],
    ['<p>搜尋結果</p><hr>已過期', 'expired-cursor', /TSUYOMI_SEARCH_CURSOR_EXPIRED/],
    ['權<img src="/a.png" width="0">限<br>不足', 'access-denied', /ACCESS_DENIED/],
    ['<p>權限不足</p><form id="login"></form>', 'session-required', /SESSION_REQUIRED/],
    ['<p>權限不足</p><div class="cf-chl-verify"></div>', 'verification-required', /VERIFICATION_REQUIRED/],
  ]) {
    const html = page(content);
    assert.equal(classifyPage(html, chapterUrl, 'chapter', '24680', '91'), verdict, content);
    for (const parse of [parseChapter, parseChapterV2]) assert.throws(() => parse(...chapterArgs(html)), error);
  }
  for (const [content, expected] of [
    ['<hr><p>甲</p>', ['divider', '甲']],
    ['<p>禁止访问，請先登入。她按下返回。</p>', ['禁止访问，請先登入。她按下返回。']],
    ['<p>禁止访问，請先登入</p><p>嗯。</p>', ['禁止访问，請先登入', '嗯。']],
    ['<p>「禁止访问，請先登入」</p>', ['「禁止访问，請先登入」']],
    ['<p>禁止访问 / "請先登入"</p>', ['禁止访问 / "請先登入"']],
    ['<p>禁止访问 ／ 「請先登入」</p>', ['禁止访问 ／ 「請先登入」']],
    ['<blockquote>禁止访问，請先登入</blockquote>', ['禁止访问，請先登入']],
    ['<p>禁止访问，請先登入</p><img src="/a.png">', ['禁止访问，請先登入', 'image']],
    ['<p>權限不足</p><hr><p>她笑了。</p>', ['權限不足', 'divider', '她笑了。']],
    ['<p>請先登入</p><hr><p>然後呢？</p>', ['請先登入', 'divider', '然後呢？']],
    [`<p>權限不足</p><p>${'正文'.repeat(100)}</p>`, ['權限不足', '正文'.repeat(100)]],
    ['<blockquote>他說：「權限不足。」</blockquote>', ['他說：「權限不足。」']],
    ['<blockquote>Just a moment!</blockquote>', ['Just a moment!']],
    ['<p><q>Just a moment!</q></p>', ['Just a moment!']],
    ['<p>甲<q>權限不足</q>乙</p>', ['甲權限不足乙']],
    ['<hr><img src="/a.png">', ['divider', 'image']],
    ['<p>權限不足</p><img src="/a.png">', ['權限不足', 'image']],
  ]) {
    const html = page(content);
    assert.equal(classifyPage(html, chapterUrl, 'chapter', '24680', '91'), 'ok');
    for (const parse of [parseChapter, parseChapterV2]) assert.deepEqual(parse(...chapterArgs(html)).blocks.map(b => b.text ?? b.kind), expected);
    const fallback = html.replace('<h2>來源章名</h2>', '');
    assert.equal(classifyPage(fallback, chapterUrl, 'chapter', '24680', '91'), 'ok', content);
    for (const parse of [parseChapter, parseChapterV2]) assert.deepEqual(parse(...chapterArgs(fallback)).blocks.map(b => b.text ?? b.kind), expected);
  }
});

test('scoped native chapter titles never turn heading-only bodies into substantive content', () => {
  const page = (content) => `<html><body><h2>站點導覽</h2><div class="col-xl-9"><h2>來源章名</h2><div class="forum-content">${content}</div></div></body></html>`;
  const titleOnly = page('<h2>來源章名</h2><hr>');
  assert.throws(() => parseChapter(titleOnly, '24680', '91', '目錄後備章名', chapterUrl), /EMPTY_SOURCE_RESPONSE/);
  assert.equal(classifyPage(titleOnly, chapterUrl, 'chapter', '24680', '91'), 'malformed');
  const prose = page('<h2>來源章名</h2><h3>段落標題</h3><p>受控正文。</p>');
  const parsed = parseChapter(prose, '24680', '91', '目錄後備章名', chapterUrl);
  assert.equal(parsed.title, '來源章名');
  assert.deepEqual(parsed.blocks.map((block) => block.text), ['段落標題', '受控正文。']);
  assert.equal(classifyPage(prose, chapterUrl, 'chapter', '24680', '91'), 'ok');
});

test('missing scoped headers retain directory fallback titles without borrowing global page headings', () => {
  const html = '<html><body><h2>站點導覽</h2><div class="forum-content"><h2>目錄章名</h2><p>受控正文。</p></div></body></html>';
  const parsed = parseChapter(html, '24680', '91', '目錄章名', chapterUrl);
  assert.equal(parsed.title, '目錄章名');
  assert.deepEqual(parsed.blocks.map((block) => block.text), ['受控正文。']);
  assert.equal(classifyPage(html, chapterUrl, 'chapter', '24680', '91'), 'ok');
  const unbalanced = html.replace('<p>受控正文。</p>', '<blockquote><p>受控正文。</p>');
  assert.throws(() => parseChapter(unbalanced, '24680', '91', '目錄章名', chapterUrl), /MALFORMED_SOURCE_RESPONSE/);
  assert.equal(classifyPage(unbalanced, chapterUrl, 'chapter', '24680', '91'), 'malformed');
});

test('ESJ update v2 uses the existing native directory GET and exact URL-free evidence', async () => {
  const html = await fixture('detail-directory');
  assert.deepEqual(buildUpdateCheckV2Request('24680'), {
    url: `${origin}/detail/24680.html`, method: 'GET', headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'auto', cache: 'network-only', referrerUrl: `${origin}/`,
  });
  assert.throws(() => buildUpdateCheckV2Request('24680?escape=1'), /INVALID_BOOK_ID/);
  const proof = parseUpdateCheckV2(html, '24680');
  assert.deepEqual(Object.keys(proof).sort(), ['chapters', 'complete', 'lastUpdatedDate', 'order', 'remoteBookId', 'sourceId']);
  assert.equal(proof.complete, false); // The listed external help anchor is not imported.
  assert.equal(proof.order, 'source');
  assert.equal(proof.sourceId, 'org.tsuyomi.esjzone');
  assert.equal(proof.remoteBookId, '24680');
  assert.equal(proof.lastUpdatedDate, '2026-10-11');
  assert.deepEqual(proof.chapters, parseDirectory(html, '24680').chapters.map(({ chapterId, title }) => ({ chapterId, title })));
  assert.ok(proof.chapters.every((c) => Object.keys(c).sort().join(',') === 'chapterId,title'));
  assert.equal(classifyPage(html, `${origin}/detail/24680.html`, 'update-check', '24680'), 'ok');
});

test('ESJ emits complete source order without declaring append, unchanged, deletion or reorder outcomes', async () => {
  const html = await fixture('detail-directory');
  const baseline = parseUpdateCheckV2(html, '24680');
  assert.deepEqual(parseUpdateCheckV2(html, '24680'), baseline);
  const appended = html.replace('<a href="https://unrelated.example/help">', '<a href="/forum/24680/123.html">新增章节</a><a href="https://unrelated.example/help">');
  const added = parseUpdateCheckV2(appended, '24680');
  assert.deepEqual(added.chapters.slice(0, -1), baseline.chapters);
  assert.deepEqual(added.chapters.at(-1), { chapterId: '123', title: '新增章节' });
  const deleted = html.replace('<a href="/forum/24680/91.html" data-title="起点"><p>浏览文字</p></a>', '');
  assert.deepEqual(parseUpdateCheckV2(deleted, '24680').chapters, baseline.chapters.slice(1));
  const reordered = html.replace('/forum/24680/91.html', '/forum/24680/7.html').replace('data-title="起点"', 'data-title="归航"')
    .replaceAll('href="https://www.esjzone.one/forum/24680/7.html">归航', 'href="https://www.esjzone.one/forum/24680/91.html">起点')
    .replace('href="/forum/24680/7.html">归航', 'href="/forum/24680/91.html">起点');
  assert.deepEqual(parseUpdateCheckV2(reordered, '24680').chapters.map((c) => c.chapterId), ['7', ...baseline.chapters.slice(1, -1).map((c) => c.chapterId), '91']);
  // The existing host admission owns prefix comparison and anchor generation.
  assert.equal(Object.hasOwn(added, 'anchor'), false);
  assert.equal(Object.hasOwn(added, 'outcome'), false);
});

test('ESJ update proof retains its stricter document and catalogue closure checks', async () => {
  const html = (await fixture('detail-directory')).replace('<a href="https://unrelated.example/help">一般说明</a>', '');
  const baseline = parseDirectory(html, '24680');
  const unfinishedChapter = html.replace('</a></div></details>', '</div></details>');
  assert.deepEqual(parseDirectory(unfinishedChapter, '24680'), {
    ...baseline, complete: false, chapters: baseline.chapters.filter((chapter) => chapter.title !== '外部第二章'),
  });
  const invalid = [
    html.replace('</html>', ''), html.replace('</body>', ''),
    html.replace('</details>', ''), html.replace('</summary>', ''),
    unfinishedChapter,
    html.replace('id="chapterList"', 'id="other"'),
    html.replace('<body>', '<body><div id="chapterList"><a href="/forum/24680/4.html">歧义</a></div>'),
    html.replace('class="book-detail"', 'class="other"'),
    '<html><body><div id="chapterList"><a href="/forum/24680/1.html">孤立目录</a></div></body></html>',
  ];
  for (const candidate of invalid) {
    assert.throws(() => parseUpdateCheckV2(candidate, '24680'), /INCOMPLETE_UPDATE_DIRECTORY|MALFORMED_SOURCE_RESPONSE/);
    assert.equal(classifyPage(candidate, `${origin}/detail/24680.html`, 'update-check', '24680'), 'malformed');
  }
  assert.throws(() => parseUpdateCheckV2(html.replace('/detail/24680.html', '/detail/999.html'), '24680'), /IDENTITY_MISMATCH/);
  const empty = html.replace(/<div id="chapterList">[\s\S]*?<\/div><\/div><\/body>/, '<div id="chapterList"></div></div></body>');
  assert.throws(() => parseUpdateCheckV2(empty, '24680'), /EMPTY_SOURCE_RESPONSE/);
  assert.equal(classifyPage(html, `${origin}/detail/999.html`, 'update-check', '24680'), 'malformed');
});

test('ESJ preserves visible chapters but cannot prove exhaustiveness with continuation or deferred rows', async () => {
  const marker = '<a href="https://unrelated.example/help">一般说明</a>';
  const fixtureHtml = await fixture('detail-directory');
  const baseline = parseDirectory(fixtureHtml.replace(marker, ''), '24680');
  assert.equal(baseline.complete, true);
  const candidates = [
    fixtureHtml.replace(marker, '').replace('id="chapterList"', 'id="chapterList" data-url="/detail/24680.html?page=2"'),
    fixtureHtml.replace(marker, '').replace('</head>', '<link rel="next" href="?page=2"></head>'),
    ...[
      '<a href="/detail/24680.html?page=2">2</a>',
      '<a href="?page=2">2</a>',
      '<a rel="next" href="?page=2">2</a>',
      '<button>載入更多</button>',
      '<button data-url="/more">Load more</button>',
      '<button aria-label="Load more" data-url="/more"><img data-src="icon.png"></button>',
      '<div data-src="/detail/24680.html?page=2"></div>',
      '<a href="#" data-src="/forum/24680/123.html">延遲章節</a>',
      `<a data-href="${externalUrl.replace('97438', '97439')}">延遲外鏈章</a>`,
      '<a href="/forum/24680/7.html" data-src="/forum/24680/123.html">另一章尚未載入</a>',
    ].map((continuation) => fixtureHtml.replace(marker, continuation)),
  ];
  for (const candidate of candidates) {
    assert.deepEqual(parseDirectory(candidate, '24680'), { ...baseline, complete: false });
    assert.equal(classifyPage(candidate, `${origin}/detail/24680.html`, 'directory', '24680'), 'ok');
    assert.throws(() => parseUpdateCheckV2(candidate, '24680'), /INCOMPLETE_UPDATE_DIRECTORY/);
    assert.equal(classifyPage(candidate, `${origin}/detail/24680.html`, 'update-check', '24680'), 'malformed');
  }
});

test('ESJ unique chapterList id wins over class lookalikes while duplicate ids reject only directory operations', async () => {
  const html = await fixture('detail-directory');
  const lookalike = '<div class="chapterList"><a href="/forum/24680/4.html">受控旁栏</a></div>';
  const withLookalike = html.replace('<body>', `<body>${lookalike}`);
  assert.deepEqual(parseDirectory(withLookalike, '24680'), parseDirectory(html, '24680'));
  assert.deepEqual(parseUpdateCheckV2(withLookalike, '24680'), parseUpdateCheckV2(html, '24680'));
  assert.equal(classifyPage(withLookalike, `${origin}/detail/24680.html`, 'directory', '24680'), 'ok');
  const duplicate = html.replace('<body>', `<body>${lookalike.replace('class="chapterList"', 'id="chapterList"')}`);
  assert.throws(() => parseDirectory(duplicate, '24680'), /MALFORMED_SOURCE_RESPONSE/);
  assert.throws(() => parseUpdateCheckV2(duplicate, '24680'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.equal(classifyPage(duplicate, `${origin}/detail/24680.html`, 'directory', '24680'), 'malformed');
  assert.equal(classifyPage(duplicate, `${origin}/detail/24680.html`, 'update-check', '24680'), 'malformed');
  assert.deepEqual(parseDetail(duplicate, '24680'), parseDetail(html, '24680'));
  assert.equal(classifyPage(duplicate, `${origin}/detail/24680.html`, 'detail', '24680'), 'ok');
});

test('ESJ favorite/card metadata, pins and digest labels never become chapter append evidence', async () => {
  const html = await fixture('detail-directory');
  const baseline = parseUpdateCheckV2(html, '24680');
  const notice = '<div class="card-title">置顶 精华 最近更新 2099-12-31<a href="/forum/24680/999.html">非目录</a></div>';
  assert.deepEqual(parseUpdateCheckV2(html.replace('<body>', `<body>${notice}`), '24680'), baseline);
  assert.throws(() => parseUpdateCheckV2('<html><body><div class="card-title"><a href="/detail/24680.html">最近更新 2099-12-31</a></div></body></html>', '24680'), /INCOMPLETE_UPDATE_DIRECTORY/);
  assert.equal(parseUpdateCheckV2(html.replace('2026年10月11日', '2026年2月30日'), '24680').lastUpdatedDate, null);
  assert.equal(parseUpdateCheckV2(html.replace('data-title="起点"', 'data-title="下一页"'), '24680').chapters[0].title, '下一页');
  const inert = '<template><div id="chapterList"><a href="/forum/999/1.html">不活跃</a></div></template>';
  assert.deepEqual(parseUpdateCheckV2(html.replace('<body>', `<body>${inert}`), '24680'), baseline);
});

test('ESJ update session/challenge remediation remains separate from malformed evidence', () => {
  for (const [html, expected, error] of [
    ['<html><body>請先登入</body></html>', 'session-required', /SESSION_REQUIRED/],
    ['<html><body>會話已過期</body></html>', 'session-required', /SESSION_REQUIRED/],
    ['<html><body><div class="cf-chl-verify">安全驗證</div></body></html>', 'verification-required', /VERIFICATION_REQUIRED/],
  ]) {
    assert.equal(classifyPage(html, `${origin}/detail/24680.html`, 'update-check', '24680'), expected);
    assert.throws(() => parseUpdateCheckV2(html, '24680'), error);
  }
});

test('ESJ signed release advertises update v2 only through its identical native directory recipe', async () => {
  const release = JSON.parse(await readFile(new URL('../release/sources.json', import.meta.url), 'utf8'));
  const manifest = release.packages.find((p) => p.manifest.id === 'org.tsuyomi.esjzone').manifest;
  assert.deepEqual(manifest.capabilities.updateCheck, { version: 2, nativeRouting: { version: 1 } });
  const policy = JSON.parse(await readFile(new URL('../src/esjzone/assets/source-policy-v1.json', import.meta.url), 'utf8'));
  const directory = policy.nativeReads.routes.filter((route) => route.operation === 'directory.read');
  const updates = policy.nativeReads.routes.filter((route) => route.operation === 'update.check');
  assert.equal(directory.length, 1);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].read, directory[0].read);
  assert.deepEqual(updates[0].read.query, []);
  assert.deepEqual(updates[0].read.redirects, []);
  assert.deepEqual(updates[0].filters, []);
});

test('all HTTP(S) external catalogue occurrences are observable without path-extension guesses', () => {
  const page = (links) => `<html><body><div class="book-detail"><h2>受控书籍</h2></div><div id="chapterList">${links}</div></body></html>`;
  const native = '<a href="https://esjzone.cc/forum/24680/91.html">原生章</a>';
  assert.equal(parseUpdateCheckV2(page(native), '24680').complete, true);
  assert.equal(parseDirectory(page(native), '24680').complete, true);
  for (const url of [
    'https://docs.google.com/document/d/synthetic/edit',
    'https://www.notion.so/synthetic', 'http://www.pixiv.net/novel/show.php?id=1',
  ]) {
    const external = `<a href="${url}">外部章</a>`;
    const mixed = page(native + external);
    assert.deepEqual(parseDirectory(mixed, '24680').chapters.map(({ chapterId }) => chapterId), ['91']);
    assert.equal(parseDirectory(mixed, '24680').complete, false);
    assert.equal(parseUpdateCheckV2(mixed, '24680').complete, false);
    assert.equal(classifyPage(mixed, `${origin}/detail/24680.html`, 'directory', '24680'), 'ok');
    for (const operation of ['directory', 'update-check']) {
      assert.equal(classifyPage(page(external), `${origin}/detail/24680.html`, operation, '24680'), 'unsupported');
    }
    assert.throws(() => parseDirectory(page(external), '24680'), /CONTENT_UNSUPPORTED/);
    assert.throws(() => parseUpdateCheckV2(page(external), '24680'), /CONTENT_UNSUPPORTED/);
  }
});

test('HTTP-200 access gates distinguish login-required from genuine permission denial on detail and directory', () => {
  for (const [message, expected, error] of [
    ['禁止访问', 'access-denied', /ACCESS_DENIED/],
    ['權限不足', 'access-denied', /ACCESS_DENIED/],
    ['請先登入', 'session-required', /SESSION_REQUIRED/],
    ['禁止访问，請先登入', 'session-required', /SESSION_REQUIRED/],
    ['<div id="loginModal"><form action="/login"><input name="email"><input name="password"></form></div>', 'session-required', /SESSION_REQUIRED/],
  ]) {
    const html = `<html><body>${message}</body></html>`;
    for (const operation of ['detail', 'directory', 'update-check']) {
      assert.equal(classifyPage(html, `${origin}/detail/24680.html`, operation, '24680'), expected);
    }
    assert.throws(() => parseDetail(html, '24680'), error);
    assert.throws(() => parseDirectory(html, '24680'), error);
    assert.throws(() => parseUpdateCheckV2(html, '24680'), error);
  }
});

test('favorites pages publish membership completeness independently from pagination exhaustion', async () => {
  const html = await fixture('projection-favorites');
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.esjzone', requestId: 'membership', cursor: null };
  const url = `${origin}/my/favorite/udate/1`;
  const clean = parseFavoritesPageV1(html, url, request);
  assert.equal(clean.membershipComplete, true);
  for (const row of [
    '<tr><td>缺少书籍链接</td></tr>',
    '<tr><td><div class="product-info"><a href="/detail/broken.html">错误链接</a></div></td></tr>',
  ]) {
    const partial = parseFavoritesPageV1(html.replace('</tbody>', `${row}</tbody>`), url, request);
    assert.equal(partial.membershipComplete, false);
    assert.deepEqual(partial.items, clean.items);
    assert.equal(partial.complete, clean.complete);
  }
});

test('ESJ remediation detects active challenges inside business shells, exempts branched JSD, and ignores prose remediation words', async () => {
  const detail = await fixture('detail-directory');
  const detailUrl = `${origin}/detail/24680.html`;
  for (const activeChallenge of [
    '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>',
    '<script>window._cf_chl_opt={cvId:"3"};</script>',
    '<iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile"></iframe>',
    '<script src="https://www.google.com/recaptcha/api.js"></script>',
  ]) {
    const wrapped = detail.replace('</head>', `${activeChallenge}</head>`);
    assert.equal(classifyPage(wrapped, detailUrl, 'detail', '24680'), 'verification-required', activeChallenge);
    assert.throws(() => parseDetail(wrapped, '24680'), /VERIFICATION_REQUIRED/);
  }
  for (const passiveJsd of [
    '<script src="/cdn-cgi/challenge-platform/h/b/scripts/jsd/main.js"></script>',
    `<script>(function(){var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/h/g/scripts/jsd/main.js';})();</script>`,
  ]) {
    assert.equal(classifyPage(detail.replace('</body>', `${passiveJsd}</body>`), detailUrl, 'detail', '24680'), 'ok');
    const favHtml = (await fixture('projection-favorites')).replace('</body>', `${passiveJsd}</body>`);
    assert.equal(classifyPage(favHtml, `${origin}/my/favorite/udate/1`, 'favorites'), 'ok');
  }
  const proseChapter = `<html><head><title>请先登录异世界 - ESJ Zone</title><link rel="canonical" href="${chapterUrl}"></head><body><div class="forum-content"><p>主角冷笑道：操作太频繁、会话已过期、安全验证什么的，请先登录再说吧。</p></div></body></html>`;
  assert.equal(classifyPage(proseChapter, chapterUrl, 'chapter', '24680', '91'), 'ok');
  assert.equal(parseChapter(proseChapter, '24680', '91', 'fallback', chapterUrl).blocks.length, 1);
  const alertNotice = detail.replace('<body>', '<body><div class="alert-danger">操作太频繁，请稍后再试</div>');
  assert.equal(classifyPage(alertNotice, detailUrl, 'detail', '24680'), 'rate-limited');
});
