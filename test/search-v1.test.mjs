// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as esj from '../dist/modules/esjzone/index.mjs';
import * as yamibo from '../dist/modules/yamibo/index.mjs';
import { prepareRelease } from '../tools/prepare-release.mjs';
import { parseReleaseBundle } from '../tools/publish-repository.mjs';

const fixture = (source, name) => readFile(new URL(`../fixtures/${source}/${name}.html`, import.meta.url), 'utf8');
const request = (source, changes = {}) => ({ schemaVersion: 1, sourceId: source.getSearchDescriptorV1().sourceId, requestId: 'attempt-1', kind: 'keyword', value: '航线', authorId: null, filters: {}, cursor: null, ...changes });
const query = (network) => Object.fromEntries((network.query ?? []).map(({ name, value }) => [name, value]));
const error = (code) => ({ kind: 'error', code });
const terminalEsj = (html) => html.replace('<li><a href="/tags-21/%E8%88%AA%E7%BA%BF/2.html">下一頁</a></li>', '<li class="disabled"><span>下一頁</span></li>').replace('<span>1</span>', '<span>2</span>');
const terminalYamibo = (html) => html.replace(/<a href="search.php\?mod=forum&amp;searchid=76543&amp;page=2">下一页<\/a>/, '').replace('<strong>1</strong>', '<strong>2</strong>');

test('closed V1 descriptors declare actual kinds and source-bound capabilities only', () => {
  for (const source of [esj, yamibo]) {
    const descriptor = source.getSearchDescriptorV1();
    assert.deepEqual(Object.keys(descriptor).sort(), ['authorRequiresId', 'directoryAvailable', 'filters', 'queryKinds', 'schemaVersion', 'sourceId']);
    assert.equal(descriptor.schemaVersion, 1);
    assert.equal(new Set(descriptor.queryKinds).size, descriptor.queryKinds.length);
    for (const filter of descriptor.filters) {
      assert(filter.options.some(({ value }) => value === filter.defaultValue));
      assert.equal(new Set(filter.options.map(({ value }) => value)).size, filter.options.length);
    }
  }
  assert.deepEqual(esj.getSearchDescriptorV1().queryKinds, ['keyword', 'tag', 'bookId', 'bookUrl']);
  assert.equal(yamibo.getSearchDescriptorV1().authorRequiresId, true);
  for (const source of [esj, yamibo]) {
    const descriptor = source.getSearchDescriptorV1(); descriptor.filters[0].options[0].label = 'mutated';
    assert.notEqual(source.getSearchDescriptorV1().filters[0].options[0].label, 'mutated');
  }
});

test('ESJ Search category/sort/keyword+tag matrix binds encoded routes, page evidence and category cursors', async () => {
  const descriptor = esj.getSearchDescriptorV1();
  assert.deepEqual(descriptor.filters.map(({ id }) => id), ['category', 'sort']);
  assert.deepEqual(descriptor.filters[0].options, [{ value: '0', label: '全部' }, { value: '1', label: '日轻' }, { value: '2', label: '原创' }, { value: '3', label: '韩轻' }]);
  assert.deepEqual(descriptor.filters.map(({ defaultValue }) => defaultValue), ['2', '1']);
  const fixtureHtml = await fixture('esjzone', 'search');
  for (const category of ['0', '1', '2', '3']) for (let sort = 1; sort <= 8; sort++) for (const kind of ['keyword', 'tag']) {
    const r = request(esj, { kind, value: ' A/航线? ', filters: { category, sort: String(sort) } });
    const network = esj.buildSearchRequestV1(r);
    const route = `/tags-${category}${sort}/A%2F%E8%88%AA%E7%BA%BF%3F/`;
    assert.equal(network.url, `https://www.esjzone.one${route}1.html`);
    assert.equal(network.method, 'GET'); assert.equal(network.cache, 'network-only');
    const routed = (html) => html.replaceAll('/tags-21/%E8%88%AA%E7%BA%BF/', route);
    const html = routed(fixtureHtml).replace('<body>', `<head><link rel="canonical" href="${network.url}"></head><body>`);
    const parsed = esj.parseSearchStepV1(html, network.url, r, 0);
    assert.deepEqual(parsed.page.items.map(({ remoteBookId }) => remoteBookId), ['24680', '13579']);
    assert.equal(esj.classifyPage(html, network.url, 'search-v1'), 'ok');
    const relativeIdentity = html.replace(`href="${network.url}"`, `href="${route}1.html"`).replace('</head>', `<meta property="og:url" content="${network.url}"></head>`);
    assert.deepEqual(esj.parseSearchStepV1(relativeIdentity, network.url, r, 0).page.items, parsed.page.items);
    assert.equal(esj.classifyPage(relativeIdentity, network.url, 'search-v1'), 'ok');
    for (const wrongUrl of [network.url.replace('www.esjzone.one', 'foreign.example'), network.url.replace('%2F', '%252F'), network.url.replace('%2F', '/')]) {
      const wrongIdentity = html.replace(`href="${network.url}"`, `href="${wrongUrl}"`);
      assert.throws(() => esj.parseSearchStepV1(wrongIdentity, network.url, r, 0), /IDENTITY_MISMATCH/);
      assert.equal(esj.classifyPage(wrongIdentity, network.url, 'search-v1'), 'malformed');
      assert.throws(() => esj.parseSearchStepV1(html, wrongUrl, r, 0), /MALFORMED/);
      assert.equal(esj.classifyPage(html, wrongUrl, 'search-v1'), 'malformed');
    }
    for (const wrongNext of [`https://foreign.example${route}2.html`, `${route.replace('%2F', '%252F')}2.html`, `${route.replace('%2F', '/')}2.html`]) {
      const wrongPager = html.replace(`${route}2.html`, wrongNext);
      assert.throws(() => esj.parseSearchStepV1(wrongPager, network.url, r, 0), /MALFORMED/);
      assert.equal(esj.classifyPage(wrongPager, network.url, 'search-v1'), 'malformed');
    }
    const next = { ...r, cursor: parsed.page.nextCursor };
    const nextNetwork = esj.buildSearchRequestV1(next);
    assert.equal(nextNetwork.url, `https://www.esjzone.one${route}2.html`);
    const lastHtml = routed(terminalEsj(fixtureHtml)).replace('<body>', `<head><link rel="canonical" href="${nextNetwork.url}"></head><body>`);
    assert.equal(esj.parseSearchStepV1(lastHtml, nextNetwork.url, next, 0).page.nextCursor, null);
    assert.equal(esj.classifyPage(lastHtml, nextNetwork.url, 'search-v1'), 'ok');
    const foreignCategory = String((Number(category) + 1) % 4);
    assert.deepEqual(esj.buildSearchRequestV1({ ...next, filters: { ...r.filters, category: foreignCategory } }), error('cursor-expired'));
    const foreignRoute = route.replace(`-${category}${sort}/`, `-${foreignCategory}${sort}/`);
    const wrongCanonical = html.replace(`href="${network.url}"`, `href="https://www.esjzone.one${foreignRoute}1.html"`);
    assert.throws(() => esj.parseSearchStepV1(wrongCanonical, network.url, r, 0), /IDENTITY_MISMATCH/);
    assert.equal(esj.classifyPage(wrongCanonical, network.url, 'search-v1'), 'malformed');
    assert.throws(() => esj.parseSearchStepV1(html, `https://www.esjzone.one${foreignRoute}1.html`, r, 0), /MALFORMED/);
    for (const wrong of [html.replace(`${route}2.html`, `${foreignRoute}2.html`), html.replace(/<li><a[^>]*>下一頁<\/a><\/li>/, ''), html.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')]) {
      assert.throws(() => esj.parseSearchStepV1(wrong, network.url, r, 0), /MALFORMED/);
      assert.equal(esj.classifyPage(wrong, network.url, 'search-v1'), 'malformed');
    }
    const staticHtml = html.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
      .replace('</body>', `<div id="page-selection"></div><script>$("#page-selection").bootpag({total:2,page:1,href:"${route}{{number}}.html"});</script></body>`);
    assert.equal(esj.parseSearchStepV1(staticHtml, network.url, r, 0).page.nextCursor, parsed.page.nextCursor);
    assert.throws(() => esj.parseSearchStepV1(staticHtml.replace(`${route}{{number}}`, `${foreignRoute}{{number}}`), network.url, r, 0), /MALFORMED/);
  }
  for (const category of ['4', '-1', '01']) assert.deepEqual(esj.buildSearchRequestV1(request(esj, { filters: { category } })), error('invalid-input'));
});

test('ESJ actual exports normalize cards, page proofs, direct detail and honest empty results', async () => {
  const r = request(esj); const html = await fixture('esjzone', 'search');
  const parsed = esj.parseSearchStepV1(html, esj.buildSearchRequestV1(r).url, r, 0);
  assert.equal(parsed.kind, 'page'); assert.equal(parsed.page.requestId, r.requestId);
  assert.deepEqual(parsed.page.items.map(({ remoteBookId }) => remoteBookId), ['24680', '13579']);
  assert.equal(parsed.page.items[0].title, '晨星 & 远航');
  assert.equal(parsed.page.items[0].coverUrl, 'https://www.esjzone.one/assets/covers/24680.jpg');
  assert.equal(parsed.page.items[0].authorReference, undefined);
  const continued = { ...r, cursor: parsed.page.nextCursor };
  assert.match(esj.buildSearchRequestV1(continued).url, /\/2\.html$/);
  assert.equal(esj.parseSearchStepV1(terminalEsj(html), esj.buildSearchRequestV1(continued).url, continued, 0).page.nextCursor, null);
  assert.deepEqual(esj.buildSearchRequestV1({ ...continued, value: '其他' }), error('cursor-expired'));
  assert.deepEqual(esj.parseSearchStepV1(await fixture('esjzone', 'empty'), esj.buildSearchRequestV1(r).url, r, 0).page.items, []);
  const detailHtml = await fixture('esjzone', 'detail');
  for (const direct of [{ kind: 'bookId', value: '24680' }, { kind: 'bookUrl', value: 'https://www.esjzone.one/detail/24680.html' }]) {
    const directRequest = request(esj, direct); const network = esj.buildSearchRequestV1(directRequest);
    const result = esj.parseSearchStepV1(detailHtml, network.url, directRequest, 0);
    assert.equal(result.page.items[0].remoteBookId, '24680'); assert.equal(result.page.nextCursor, null);
    assert.equal(esj.buildSearchRequestV1({ ...directRequest, filters: { category: '2', sort: '1' } }).url, network.url);
    for (const category of ['0', '1', '3']) assert.deepEqual(esj.buildSearchRequestV1({ ...directRequest, filters: { category } }), error('invalid-input'));
  }
  const detail = esj.parseDetail(detailHtml, '24680');
  assert.equal(detail.summary.author, '南风'); assert.equal(detail.summary.authorReference, undefined);
  assert.equal(detail.summary.canonicalUrl, 'https://www.esjzone.one/detail/24680.html');
  assert.equal(detail.lastUpdatedDate, '2026-10-11');
  assert.deepEqual(detail.tags, ['冒险', '航线']); assert.equal(detail.status, '連載中');
  assert.equal(detail.description, '虚构作品的受控元数据简介。 第二行简介。');
});

test('ESJ search cards share bounded lazy-cover normalization, img precedence and no-cover fallback for unadmitted hosts', async () => {
  const html = await fixture('esjzone', 'search'); const r = request(esj); const url = esj.buildSearchRequestV1(r).url;
  const original = esj.parseSearchStepV1(html, url, r, 0);
  const lazy = '<div class="inner"><div class="main-img"><div class="cover lazyload" data-src="https://p.sda1.dev/assets/controlled-cover.jpg"></div></div></div>';
  const changed = html.replace(/<img\b[^>]*>/, lazy);
  assert.deepEqual(esj.parseSearchStepV1(changed, url, r, 0).page.items, [{ ...original.page.items[0], coverUrl: 'https://p.sda1.dev/assets/controlled-cover.jpg' }, original.page.items[1]]);
  const img = html.replace(/<img\b[^>]*>/, '<img src="/assets/img/empty.jpg" data-src="https://i.see.you/assets/controlled-cover.jpg">');
  assert.equal(esj.parseSearchStepV1(img, url, r, 0).page.items[0].coverUrl, 'https://i.see.you/assets/controlled-cover.jpg');
  assert.equal(esj.parseSearchStepV1(changed.replace('https://p.sda1.dev/assets/controlled-cover.jpg', '/assets/img/empty.jpg'), url, r, 0).page.items[0].coverUrl, null);
  const missing = html.replace(/<img\b[^>]*>/, '');
  const outside = missing.replace('<div class="offcanvas-wrapper">', `<div class="offcanvas-wrapper">${lazy}`);
  assert.deepEqual(esj.parseSearchStepV1(outside, url, r, 0), esj.parseSearchStepV1(missing, url, r, 0));
  for (const value of ['https://unknown.example/cover.jpg', 'http://p.sda1.dev/cover.jpg', 'https://p.sda1.dev:443/cover.jpg']) {
    const parsed = esj.parseSearchStepV1(changed.replace('https://p.sda1.dev/assets/controlled-cover.jpg', value), url, r, 0);
    assert.deepEqual(parsed.page.items, [{ ...original.page.items[0], coverUrl: null }, original.page.items[1]]);
  }
});

test('Yamibo every query dimension is a two-GET formhash sequence with real repeated board values', async () => {
  const form = await fixture('yamibo', 'form');
  const periods = { all: '0', day: '86400', week: '604800', month: '2592000', year: '31536000' };
  for (const kind of ['keyword', 'title', 'fullText']) for (const board of ['all', '49', '55', '60']) for (const sort of ['dateline', 'lastpost', 'replies', 'views']) for (const direction of ['asc', 'desc']) for (const period of Object.keys(periods)) {
    const r = request(yamibo, { kind, filters: { board, sort, direction, period } });
    const initial = yamibo.buildSearchRequestV1(r); assert.equal(initial.method, 'GET'); assert.deepEqual(query(initial), { mod: 'forum' });
    const step = yamibo.parseSearchStepV1(form, `${initial.url}?mod=forum`, r, 0);
    assert.equal(step.kind, 'request'); assert.equal(step.request.method, 'GET'); assert.equal(step.request.cache, 'network-only');
    const q = query(step.request);
    assert.equal(q.srchtxt, '航线'); assert.equal(q.searchsubmit, 'yes'); assert.equal(q.formhash, 'a1b2c3d4');
    assert.equal(q.srchfrom, periods[period]); assert.equal(q.orderby, sort); assert.equal(q.ascdesc, direction);
    assert.equal(q.srchtype, kind === 'title' ? 'title' : undefined);
    assert.deepEqual(step.request.query.filter(({ name }) => name === 'srchfid[]').map(({ value }) => value), board === 'all' ? ['49', '55', '60'] : [board]);
  }
  const r = request(yamibo); const initial = 'https://bbs.yamibo.com/search.php?mod=forum';
  assert.equal(query(yamibo.parseSearchStepV1(form.replace('<input name="formhash" value="a1b2c3d4">', ''), initial, r, 0).request).formhash, undefined);
  assert.throws(() => yamibo.parseSearchStepV1(form.replace('a1b2c3d4', 'bad&amp;token'), initial, r, 0), /MALFORMED/);
  assert.throws(() => yamibo.parseSearchStepV1(form.replace('<input name="srchtxt">', '<input name="formhash" value="other">'), initial, r, 0), /MALFORMED/);
});

test('Yamibo searchid continuation never restarts first search or retains formhash', async () => {
  const r = request(yamibo); const html = await fixture('yamibo', 'search');
  const url = 'https://bbs.yamibo.com/search.php?mod=forum&searchid=76543';
  const first = yamibo.parseSearchStepV1(html, url, r, 1);
  assert.deepEqual(first.page.items.map(({ remoteBookId }) => remoteBookId), ['86420', '97531']);
  assert.deepEqual(first.page.items[0].authorReference, { sourceId: r.sourceId, id: '2468', name: '晓岚' });
  assert(!first.page.nextCursor.includes('a1b2c3d4')); assert(first.page.nextCursor.includes('76543'));
  const continued = { ...r, requestId: 'attempt-2', cursor: first.page.nextCursor };
  const network = yamibo.buildSearchRequestV1(continued); const q = query(network);
  assert.deepEqual(q, { mod: 'forum', searchid: '76543', orderby: 'dateline', ascdesc: 'desc', searchsubmit: 'yes', kw: '航线', page: '2' });
  assert.equal(network.form, undefined); assert.equal(q.formhash, undefined); assert.equal(q.srchtxt, undefined);
  assert.equal(yamibo.parseSearchStepV1(terminalYamibo(html), `${url}&page=2`, continued, 0).page.nextCursor, null);
  assert.deepEqual(yamibo.buildSearchRequestV1({ ...continued, filters: { sort: 'views' } }), error('cursor-expired'));
  assert.deepEqual(yamibo.parseSearchStepV1(html.replaceAll('searchid=76543', 'searchid=98765'), url.replace('76543', '98765'), continued, 0), error('cursor-expired'));
  assert.deepEqual(yamibo.parseSearchStepV1(await fixture('yamibo', 'empty'), 'https://bbs.yamibo.com/search.php?mod=forum', r, 1), error('cursor-expired'));
  assert.deepEqual(yamibo.parseSearchStepV1(await fixture('yamibo', 'empty'), url, r, 1).page.items, []);
  assert.throws(() => yamibo.parseSearchStepV1(html, url, r, 0), /MALFORMED/);
  assert.throws(() => yamibo.parseSearchStepV1(html, url, r, 2), /MALFORMED/);
});

test('Yamibo missing-pager first search page requires its own total and every complete outer result row', async () => {
  // Synthetic metadata reproduces the privately proved template, not site content.
  const row = (id, title) => `<li class="list"><a href="thread-${id}-1-1.html">${title}</a><ul><li><a href="home.php?mod=space&amp;uid=2468">Fixture author</a></li><li>文学区</li><li class="mr">1 回复</li><li>受控日期</li></ul></li>`;
  const firstRow = row('86420', '受控主题一'); const secondRow = row('97531', '受控主题二');
  const heading = (value, total) => `<h2>结果: <em>找到 “<span class="emfont">${value}</span>” 相关内容 ${total} 个</em></h2>`;
  const result = (rows, total = 1, value = '航线') => `<div class="threadlist_box">${heading(value, total)}<div class="threadlist cl"><ul>${rows}</ul></div></div>`;
  const page = (inner) => `<html><body>${inner}</body></html>`;
  const url = 'https://bbs.yamibo.com/search.php?mod=forum&searchid=76543';
  const form = await fixture('yamibo', 'form');
  for (const kind of ['keyword', 'title', 'fullText']) {
    const r = request(yamibo, { kind });
    assert.equal(yamibo.parseSearchStepV1(form, 'https://bbs.yamibo.com/search.php?mod=forum', r, 0).kind, 'request');
    for (const rows of [firstRow, firstRow + secondRow]) {
      const count = rows === firstRow ? 1 : 2;
      const parsed = yamibo.parseSearchStepV1(page(result(rows, count)), url, r, 1);
      assert.equal(parsed.kind, 'page'); assert.equal(parsed.page.requestId, r.requestId);
      assert.deepEqual(parsed.page.items.map(({ remoteBookId }) => remoteBookId), count === 1 ? ['86420'] : ['86420', '97531']);
      assert.equal(parsed.page.nextCursor, null);
      assert.deepEqual(parsed.page.items[0].authorReference, { sourceId: r.sourceId, id: '2468', name: 'Fixture author' });
    }
  }
  const r = request(yamibo); const valid = result(firstRow);
  const malformed = [
    result(firstRow, 0), result(firstRow, 2), result(firstRow, '1 个 1'),
    valid.replace(heading('航线', 1), ''), valid.replace('</h2>', `</h2>${heading('航线', 1)}`),
    valid + valid, valid + '<div class="slst"></div>',
    heading('航线', 1) + valid.replace(heading('航线', 1), ''),
    valid.replace('</h2>', '</h2><p>unrecognized direct child</p>'),
    result(firstRow + '<li class="list">unrecognized result</li>'),
    result(firstRow + firstRow), result(firstRow.replace('</li>', '')),
    result(firstRow.replace('</a>', '</a><a href="thread-97531-1-1.html">额外主题</a>')),
    result(firstRow, 1, '<b>航线</b>'),
    `<!--${valid}-->`, `<template>${valid}</template>`, `<script>${valid}</script>`,
    valid.replace('class="threadlist_box"', 'class="threadlist_box" hidden'),
  ];
  for (const inner of malformed) assert.throws(() => yamibo.parseSearchStepV1(page(inner), url, r, 1), /MALFORMED/);
  // A matching substring is not a live result tree: raw text and inherited
  // inactive presentation must never manufacture terminal-page evidence.
  for (const name of ['textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'style', 'noscript', 'object']) {
    assert.throws(() => yamibo.parseSearchStepV1(page(`<${name}>${valid}</${name}>`), url, r, 1), /MALFORMED/);
  }
  assert.throws(() => yamibo.parseSearchStepV1(page(`<plaintext>${valid}`), url, r, 1), /MALFORMED/);
  for (const attributes of ['hidden', 'inert', 'style="display:none"', 'aria-hidden="true"', 'class="hidden"', 'class="d-none"']) {
    assert.throws(() => yamibo.parseSearchStepV1(page(`<section ${attributes}><div>${valid}</div></section>`), url, r, 1), /MALFORMED/);
  }
  for (const name of ['details', 'dialog']) assert.throws(() => yamibo.parseSearchStepV1(page(`<${name}>${valid}</${name}>`), url, r, 1), /MALFORMED/);
  assert.throws(() => yamibo.parseSearchStepV1(page(valid.replace('<ul>', '<ul hidden>')), url, r, 1), /MALFORMED/);
  assert.throws(() => yamibo.parseSearchStepV1(page(`<section><article>${valid}</section></article>`), url, r, 1), /MALFORMED/);
  const activeWrapper = page(`<section data-note="hidden inert style"><br><div>${valid}</div></section>`);
  assert.equal(yamibo.parseSearchStepV1(activeWrapper, url, r, 1).page.nextCursor, null);
  for (const decoration of ['<img alt="Fixture decoration" src="/static/fixture.gif"/>', '<img alt="Fixture decoration" src="/static/fixture.gif"/ >', '<br/>']) {
    assert.equal(yamibo.parseSearchStepV1(page(decoration + valid), url, r, 1).page.nextCursor, null);
    const inside = valid.replace('<li class="list">', `<li class="list">${decoration}`);
    assert.deepEqual(yamibo.parseSearchStepV1(page(inside), url, r, 1).page.items.map(({ remoteBookId }) => remoteBookId), ['86420']);
  }
  for (const decoration of ['<img alt="Fixture"src="/static/fixture.gif"/>', '<img alt="Fixture"/junk>']) {
    assert.throws(() => yamibo.parseSearchStepV1(page(decoration + valid), url, r, 1), /MALFORMED/);
  }
  for (const inactive of ['<span data-note="Fixture"/>', '<img hidden src="/static/fixture.gif"/>']) {
    assert.throws(() => yamibo.parseSearchStepV1(page(valid.replace('<li class="list">', `<li class="list">${inactive}`)), url, r, 1), /MALFORMED/);
  }
  const ordinaryDuplicate = page(`<input name="Fixture first" name="Fixture second" value="Fixture">${valid}`);
  assert.deepEqual(yamibo.parseSearchStepV1(ordinaryDuplicate, url, r, 1).page.items.map(({ remoteBookId }) => remoteBookId), ['86420']);
  assert.equal(yamibo.parseSearchStepV1(ordinaryDuplicate, url, r, 1).page.nextCursor, null);
  for (const attributes of ['id="first" id="second"', 'class="ordinary" class="hidden"', 'hidden hidden']) {
    assert.throws(() => yamibo.parseSearchStepV1(page(`<section ${attributes}>${valid}</section>`), url, r, 1), /MALFORMED/);
  }
  const decoy = request(yamibo, { value: '相关内容 1 个' });
  assert.equal(yamibo.parseSearchStepV1(page(result(firstRow, 1, decoy.value)), url, decoy, 1).page.items.length, 1);
  assert.throws(() => yamibo.parseSearchStepV1(page(result(firstRow, 2, decoy.value)), url, decoy, 1), /MALFORMED/);
  const escaped = request(yamibo, { value: 'A&B <航线>' });
  assert.equal(yamibo.parseSearchStepV1(page(result(firstRow, 1, 'A&amp;B &lt;航线&gt;')), url, escaped, 1).page.nextCursor, null);
  const punctuation = request(yamibo, { value: 'alpha?beta!gamma' });
  const rewritten = yamibo.parseSearchStepV1(page(result(firstRow, 1, 'alpha beta gamma')), url, punctuation, 1);
  assert.deepEqual(rewritten.page.items.map(({ remoteBookId }) => remoteBookId), ['86420']);
  assert.equal(rewritten.page.nextCursor, null);
  const paged = yamibo.parseSearchStepV1(await fixture('yamibo', 'search'), url, r, 1);
  const next = { ...r, cursor: paged.page.nextCursor };
  assert.throws(() => yamibo.parseSearchStepV1(page(valid), `${url}&page=2`, next, 0), /MALFORMED/);
  const author = request(yamibo, { kind: 'author', value: 'Fixture author', authorId: '2468' });
  assert.throws(() => yamibo.parseSearchStepV1(page(result(firstRow, 1, author.value)), 'https://bbs.yamibo.com/home.php?mod=space&uid=2468&do=thread&page=1', author, 0), /MALFORMED/);
  assert.deepEqual(yamibo.parseSearchStepV1(page(valid), url.replace('&searchid=76543', ''), r, 1), error('cursor-expired'));
  assert.throws(() => yamibo.parseSearchStepV1(page(valid), url.replace('bbs.yamibo.com', 'foreign.example'), r, 1), /MALFORMED/);
  const wrongPager = '<div class="pg"><strong>1</strong><a rel="next" href="https://foreign.example/page/2">下一页</a></div>';
  assert.throws(() => yamibo.parseSearchStepV1(page(valid + wrongPager), url, r, 1), /MALFORMED/);
});

test('Yamibo UID topics and canonical direct Detail preserve actual source-qualified author identity', async () => {
  const r = request(yamibo, { kind: 'author', value: '晓岚', authorId: '2468' });
  const network = yamibo.buildSearchRequestV1(r);
  assert.deepEqual(query(network), { mod: 'space', uid: '2468', do: 'thread', view: 'me', from: 'space', mobile: '2', page: '1' });
  const url = 'https://bbs.yamibo.com/home.php?mod=space&uid=2468&do=thread&view=me&from=space&mobile=2&page=1';
  const result = yamibo.parseSearchStepV1(await fixture('yamibo', 'author'), url, r, 0);
  assert.deepEqual(result.page.items[0].authorReference, { sourceId: r.sourceId, id: '2468', name: '晓岚' });
  assert.equal(query(yamibo.buildSearchRequestV1({ ...r, cursor: result.page.nextCursor })).page, '2');
  assert.deepEqual(yamibo.buildSearchRequestV1({ ...r, authorId: null }), error('invalid-input'));
  assert.deepEqual(yamibo.buildSearchRequestV1({ ...r, authorId: 'org.other.2468' }), error('invalid-input'));
  for (const filters of [{ board: '49' }, { sort: 'views' }, { direction: 'asc' }, { period: 'week' }]) assert.deepEqual(yamibo.buildSearchRequestV1({ ...r, filters }), error('invalid-input'));
  for (const filters of [{}, { board: 'all' }, { period: 'all', sort: 'dateline' }, { board: 'all', sort: 'dateline', direction: 'desc', period: 'all' }]) {
    assert.deepEqual(yamibo.buildSearchRequestV1({ ...r, filters }), network);
    assert.equal(query(yamibo.buildSearchRequestV1({ ...r, filters, cursor: result.page.nextCursor })).page, '2');
  }
  const response = await readFile(new URL('./fixtures/yamibo-page-1.json', import.meta.url), 'utf8');
  const detail = yamibo.parseDetail(response, '86420');
  assert.equal(detail.directoryAvailable, true); assert.equal(detail.summary.remoteBookId, '86420');
  assert.deepEqual(detail.summary.authorReference, { sourceId: r.sourceId, id: '2468', name: 'Fixture owner' });
  assert.equal(detail.summary.canonicalUrl, 'https://bbs.yamibo.com/thread-86420-1-1.html');
  for (const changes of [{ kind: 'bookId', value: '86420' }, { kind: 'bookUrl', value: 'https://bbs.yamibo.com/thread-86420-1-1.html' }, { kind: 'bookUrl', value: 'https://bbs.yamibo.com/forum.php?mod=viewthread&tid=86420&mobile=2' }]) {
    const direct = request(yamibo, changes); const built = yamibo.buildSearchRequestV1(direct);
    const finalUrl = `${built.url}?${new URLSearchParams(built.query.map(({ name, value }) => [name, value]))}`;
    assert.deepEqual(yamibo.parseSearchStepV1(response, finalUrl, direct, 0).page.items[0], detail.summary);
    assert.equal(yamibo.classifyPage(response, finalUrl, 'search-v1', null, null), 'ok');
    assert.throws(() => yamibo.parseSearchStepV1(response, finalUrl.replace('tid=86420', 'tid=97531'), direct, 0), /MALFORMED/);
    assert.throws(() => yamibo.parseSearchStepV1(response, `${finalUrl}&tid=86420`, direct, 0), /MALFORMED/);
    const foreign = JSON.parse(response); foreign.Variables.thread.tid = '97531';
    assert.throws(() => yamibo.parseSearchStepV1(JSON.stringify(foreign), finalUrl, direct, 0), /IDENTITY_MISMATCH/);
    assert.throws(() => yamibo.parseSearchStepV1('<html><body><form id="loginform">请先登录</form></body></html>', finalUrl, direct, 0), /SESSION_REQUIRED/);
  }
});

test('Yamibo direct URLs retain the closed selector grammar and reject navigation extras', () => {
  const origin = 'https://bbs.yamibo.com'; const id = '562203';
  const base = `${origin}/forum.php?mod=viewthread&tid=${id}`;
  const supplied = `${base}&extra=page%3D1&mobile=2`;
  for (const value of [
    supplied,
    ...['', 'page=1', 'page%3D1', 'page%3d99999', 'page%3D0', 'page%3D100000', 'page%253D1', 'page%3D1%26tid%3D86420', 'page%3D1%23pid9001', 'https%3A%2F%2Fforeign.test', 'page%3D1%00', 'page%3D1&redirect=foreign'].map((extra) => `${base}&extra=${extra}`),
    ...['mod=viewthread', `tid=${id}`, 'mobile=1&mobile=2', 'page=1&page=2', 'authorid=2468', 'pid=9001', 'redirect=https://foreign.test', 't%69d=86420'].map((query) => `${base}&${query}`),
    base.replace('mod=viewthread', 'mod=redirect'), base.replace('mod=viewthread', 'mod=viewthread%00'),
    base.replace(`tid=${id}`, 'tid=562203x'), base.replace(`&tid=${id}`, ''),
    base.replace(origin, 'https://foreign.test'), base.replace(origin, `${origin}.foreign.test`),
    base.replace(origin, 'https://user@bbs.yamibo.com'), base.replace(origin, `${origin}:443`),
    base.replace('/forum.php', '/../forum.php'), `${base}#pid9001`,
  ]) assert.deepEqual(yamibo.buildSearchRequestV1(request(yamibo, { kind: 'bookUrl', value })), error('invalid-input'), value);
});

test('real producers reject malformed request, filter, cursor, direct identity and URL before returning a GET', () => {
  for (const source of [esj, yamibo]) {
    const r = request(source);
    for (const changes of [{ sourceId: 'org.other' }, { schemaVersion: 2 }, { requestId: 'with space' }, { kind: 'unknown' }, { value: '' }, { value: 'a'.repeat(513) }, { value: '\u0000bad' }, { filters: { unknown: 'value' } }, { cursor: 'x'.repeat(1025) }, { authorId: 'other' }, { extra: true }]) assert.deepEqual(source.buildSearchRequestV1({ ...r, ...changes }), error('invalid-input'));
    for (const value of ['1x', '-12', '1/2', '']) assert.deepEqual(source.buildSearchRequestV1({ ...r, kind: 'bookId', value }), error('invalid-input'));
    const origin = source === esj ? 'https://www.esjzone.one' : 'https://bbs.yamibo.com';
    for (const value of ['https://foreign.test/detail/12.html', `${origin.replace('https://', 'https://user:secret@')}/detail/12.html`, `${origin}.evil.test/detail/12.html`, `${origin}/../detail/12.html`, `${origin}/detail/12.html#token`, `${origin}/detail/12.html?token=secret`, origin.replace('https:', 'http:') + '/detail/12.html']) assert.deepEqual(source.buildSearchRequestV1({ ...r, kind: 'bookUrl', value }), error('invalid-input'));
    assert.deepEqual(source.buildSearchRequestV1({ ...r, cursor: 'page-2' }), error('cursor-expired'));
  }
  assert.deepEqual(esj.buildSearchRequestV1(request(esj, { filters: { sort: '9' } })), error('invalid-input'));
  assert.deepEqual(esj.buildSearchRequestV1(request(esj, { kind: 'bookId', value: '12', filters: { sort: '8' } })), error('invalid-input'));
  assert.deepEqual(yamibo.buildSearchRequestV1(request(yamibo, { filters: { board: '999' } })), error('invalid-input'));
});

test('classifiers and actual parsers distinguish challenge/login/throttle/expired sessions from empty and changed HTML', async () => {
  for (const source of [esj, yamibo]) {
    const r = request(source); const url = source === esj ? esj.buildSearchRequestV1(r).url : 'https://bbs.yamibo.com/search.php?mod=forum&searchid=76543';
    const step = source === yamibo ? 1 : 0;
    const docs = [
      ['<html><body>请先登录</body></html>', 'session-required'],
      ['<html><body><div id="cf-chl-stage">challenge-platform</div></body></html>', 'verification-required'],
      ['<html><body>搜索间隔过短，请稍后再试</body></html>', 'rate-limited'],
      ['<html><body>搜索结果已过期</body></html>', 'expired-cursor'],
      ['<html><body>session expired</body></html>', 'session-expired'],
    ];
    for (const [html, classification] of docs) assert.equal(source.classifyPage(html, url, 'search-v1'), classification);
    assert.deepEqual(source.parseSearchStepV1(docs[2][0], url, r, step), error('rate-limited'));
    assert.deepEqual(source.parseSearchStepV1(docs[3][0], url, r, step), error('cursor-expired'));
    assert.throws(() => source.parseSearchStepV1(docs[0][0], url, r, step), /SESSION_REQUIRED/);
    assert.throws(() => source.parseSearchStepV1(docs[1][0], url, r, step), /VERIFICATION_REQUIRED/);
    const firstHtml = await fixture(source === esj ? 'esjzone' : 'yamibo', 'search');
    const admitted = source.parseSearchStepV1(firstHtml, url, r, step);
    assert.deepEqual(source.parseSearchStepV1(docs[4][0], url, { ...r, cursor: admitted.page.nextCursor }, 0), error('cursor-expired'));
    for (const html of ['<html><body>layout changed</body></html>', '<html><body>truncated']) {
      assert.equal(source.classifyPage(html, url, 'search-v1'), 'malformed');
      assert.throws(() => source.parseSearchStepV1(html, url, r, step), /MALFORMED/);
    }
  }
  const e = await fixture('esjzone', 'search'); const r = request(esj);
  assert.throws(() => esj.parseSearchStepV1(e.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, ''), esj.buildSearchRequestV1(r).url, r, 0), /MALFORMED/);
  assert.throws(() => esj.parseSearchStepV1(e, 'https://foreign.test/tags-21/value/1.html', r, 0), /MALFORMED/);
  const y = await fixture('yamibo', 'search');
  assert.throws(() => yamibo.parseSearchStepV1(y.replace(/<div class="pg">[\s\S]*?<\/div>/, ''), 'https://bbs.yamibo.com/search.php?mod=forum&searchid=76543', request(yamibo), 1), /MALFORMED/);
});

test('bounded normalized pages preserve empty continuation and reject malformed token and URL evidence', async () => {
  const er = request(esj); const yr = request(yamibo);
  const eurl = esj.buildSearchRequestV1(er).url;
  const yurl = 'https://bbs.yamibo.com/search.php?mod=forum&searchid=76543';
  for (const [source, r] of [[esj, er], [yamibo, yr]]) {
    assert.deepEqual(source.buildSearchRequestV1({ ...r, value: '\ud800' }), error('invalid-input'));
    assert.deepEqual(source.buildSearchRequestV1({ ...r, cursor: '界'.repeat(342) }), error('invalid-input'));
  }
  const epager = '<ul class="pagination"><li class="active">1</li><li><a href="/tags-21/%E8%88%AA%E7%BA%BF/2.html">下一頁</a></li></ul>';
  const ypager = '<div class="pg"><strong>1</strong><a href="search.php?mod=forum&amp;searchid=76543&amp;page=2">下一页</a></div>';
  const emptyE = (await fixture('esjzone', 'empty')).replace('</body>', `${epager}</body>`);
  const emptyY = (await fixture('yamibo', 'empty')).replace('</body>', `${ypager}</body>`);
  assert.equal(esj.parseSearchStepV1(emptyE, eurl, er, 0).page.items.length, 0);
  assert.notEqual(esj.parseSearchStepV1(emptyE, eurl, er, 0).page.nextCursor, null);
  assert.equal(yamibo.parseSearchStepV1(emptyY, yurl, yr, 1).page.items.length, 0);
  assert.notEqual(yamibo.parseSearchStepV1(emptyY, yurl, yr, 1).page.nextCursor, null);
  const ehtml = await fixture('esjzone', 'search'); const yhtml = await fixture('yamibo', 'search');
  assert.throws(() => esj.parseSearchStepV1(ehtml.replace('/tags-21/%E8%88%AA%E7%BA%BF/2.html', 'https://foreign.test/page/2'), eurl, er, 0), /MALFORMED/);
  assert.throws(() => yamibo.parseSearchStepV1(yhtml.replace('search.php?mod=forum&amp;searchid=76543&amp;page=2', 'https://foreign.test/page/2'), yurl, yr, 1), /MALFORMED/);
  assert.throws(() => yamibo.parseSearchStepV1(yhtml.replace('searchid=76543', 'searchid=bad-token'), yurl, yr, 1), /MALFORMED/);
  const ecards = Array.from({ length: 101 }, (_, i) => `<div class="card"><h5 class="card-title"><a href="/detail/${i + 1}.html">受控作品 ${i}</a></h5></div>`).join('');
  const ycards = Array.from({ length: 101 }, (_, i) => `<li><a href="thread-${i + 1}-1-1.html">受控主题 ${i}</a></li>`).join('');
  assert.throws(() => esj.parseSearchStepV1(`<html><body><div class="offcanvas-wrapper">${ecards}<ul class="pagination"><li>1</li></ul></div></body></html>`, eurl, er, 0), /MALFORMED/);
  assert.throws(() => yamibo.parseSearchStepV1(`<html><body><div class="slst"><ul>${ycards}</ul></div><div class="pg"><strong>1</strong></div></body></html>`, yurl, yr, 1), /MALFORMED/);
});

test('complete release preparation retains standalone V1 exports and protected publisher compatibility', async (t) => {
  const root = new URL('..', import.meta.url); const config = JSON.parse(await readFile(new URL('../release/sources.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.packages.map(({ manifest }) => manifest.id), ['org.tsuyomi.wenku8', 'org.tsuyomi.esjzone', 'org.tsuyomi.yamibo']);
  const dir = await mkdtemp(join(tmpdir(), 'tsuyomi-search-release-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, 'release-input.json');
  await prepareRelease({ root: fileURLToPath(root), revision: '5576b09aeb77ab27df34259a494c367bde6cefe4', output });
  const bytes = await readFile(output); const bundle = JSON.parse(bytes);
  const admitted = parseReleaseBundle(bytes);
  assert.deepEqual(admitted.packages.map(({ id }) => id), config.packages.map(({ manifest }) => manifest.id));
  assert.equal(bundle.packages.length, 3);
  for (const { manifest, files } of bundle.packages) {
    // The release/publisher validators own the negotiated Host API floor. V1
    // compatibility is the unchanged closed wire/export contract, not a copy of
    // unrelated package capabilities or the previous module's minimum version.
    assert.equal(manifest.manifestVersion, 1); assert.equal(manifest.capabilities.search, undefined);
    const module = Buffer.from(files['index.mjs'], 'base64').toString('utf8');
    assert(!/^import\s/m.test(module));
    if (manifest.id === 'org.tsuyomi.wenku8') continue;
    for (const name of ['getSearchDescriptorV1', 'buildSearchRequestV1', 'parseSearchStepV1', 'getSearchDescriptorV2', 'buildSearchRequestV2', 'parseSearchStepV2']) assert(module.includes(name));
  }
});
