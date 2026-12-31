// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import source, {
  buildHomeRequestV2, parseHomeV2, parseAccountV1, parseReadHistoryPageV1,
  parseFavoritesPageV1, parseFavoriteStateV1, buildChapterRequest, parseDirectory, classifyPage,
} from '../dist/modules/esjzone/index.mjs';

const origin = 'https://www.esjzone.one';
const sourceId = 'org.tsuyomi.esjzone';
const fixture = (name) => readFile(new URL(`./fixtures/esjzone-projection-${name}.html`, import.meta.url), 'utf8');
const home = (selectedFilters = {}, cursor = null, requestId = 'home:physical-1') => ({ schemaVersion: 2, sourceId, requestId, selectedFilters, cursor });
const account = (requestId = 'account:physical-1') => ({ schemaVersion: 1, sourceId, requestId });
const paging = (cursor = null, requestId = 'read:physical-1') => ({ ...account(requestId), cursor });
const state = (bookId = '24680', accountId = null) => ({ ...account('state:physical-1'), bookId, accountId });
const failure = (result, request, code) => assert.deepEqual(result, { kind: 'error', sourceId: request.sourceId, requestId: request.requestId, code });
const homeRouteFixture = (html, sort = '1', tag = null, category = '2') => html.replaceAll('/list-21/', tag === null ? `/list-${category}${sort}/` : `/tags-${category}${sort}/${encodeURIComponent(tag)}/`);
const lastFavorites = (html, number = 1) => html
  .replaceAll('/my/favorite/udate/1', `/my/favorite/udate/${number}`)
  .replace(/<li><a href="\/my\/favorite\/udate\/2" rel="next">下一頁<\/a><\/li>/, '<li class="disabled"><span>下一頁</span></li>')
  .replace(/(<li class="active"><a[^>]*>)1(<\/a>)/, `$1${number}$2`);
const emptyFavorites = (html) => html.replace(/<tbody>[\s\S]*?<\/tbody>/, '<tbody><tr><td>沒有收藏</td></tr></tbody>');
const staticFavorites = (html, number = 1, total = 1) => html
  .replaceAll('/my/favorite/udate/1', `/my/favorite/udate/${number}`)
  .replace(/<link\b[^>]*rel="canonical"[^>]*>/, '')
  .replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
  .replace('</body>', `<div id="page-selection"></div><script>$('#page-selection').bootpag({total:${total},page:${number},maxVisible:5,href:'/my/favorite/udate/{{number}}',leaps:false,firstLastUse:true,first:'‹',last:'›'});</script></body>`);
const favoriteSortHandler = `$('#fav_sorting').on('change', function() {
  location.href = '/my/favorite/' + ($(this).val() != '' ? $(this).val() + '/' : '');
});`;
const favoritePagerDependency = '<script src="/assets/js/jquery.bootpag.min.js"></script>';
const withFavoriteSort = (html, handler = favoriteSortHandler) => html
  .replace('<script>', '<script>$(document).ready(function() {')
  .replace('</script>', `${handler}});</script>`);
const currentEmptyFavorites = (html) => html
  .replace(/<div class="table-responsive">[\s\S]*?<\/table><\/div>/, '<div class="table-responsive mb-0"><table class="table"><tbody></tbody></table></div>')
  .replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '<div id="page-selection"></div>')
  .replace('</body>', `<select id="fav_sorting" class="form-control"><option value="new">最新收藏</option><option value="udate" selected>最新更新</option></select><script>$(document).ready(function() {${favoriteSortHandler}});</script></body>`);
const rejectedEmptyFavorites = (html, label) => {
  const url = `${origin}/my/favorite/udate/1`;
  assert.equal(classifyPage(html, url, 'favorites'), 'malformed', label);
  failure(parseFavoritesPageV1(html, url, paging()), paging(), 'malformed');
  failure(parseFavoriteStateV1(html, url, state()), state(), 'malformed');
};
// Synthetic navigation-only shapes from the bounded public guest discriminator;
// no response body, book metadata, credentials or live requests are retained.
const guestNavbar = '<header class="navbar navbar-sticky"><div class="toolbar"><div class="inner"><div class="tools"><div class="hidden-xs hidden-sm account "><ul class="toolbar-dropdown"><li><a href="/my/login">登入 / 註冊</a></li></ul></div></div></div></div></header>';
const guestOffcanvas = '<div class="offcanvas-container" id="mobile-menu"><nav class="offcanvas-menu"><ul class="menu"><li><span><a href="/my/login">登入 / 註冊</a></span></li></ul></nav></div>';

test('renewal classification recognizes each exact declared ESJ projection read using its parser evidence', async () => {
  const policy = JSON.parse(await readFile(new URL('../src/esjzone/assets/source-policy-v1.json', import.meta.url), 'utf8'));
  const declaredUrl = (read) => `${read.origin}/${read.path.map((segment) => segment.kind === 'literal' ? encodeURIComponent(segment.value) : '1').join('/')}`;
  const cases = [
    ['home', await fixture('home'), buildHomeRequestV2(home()).url],
    ['account', await fixture('account'), declaredUrl(policy.account.read)],
    ['history', await fixture('history'), declaredUrl(policy.history.read)],
    ['favorites', await fixture('favorites'), declaredUrl(policy.favorites.read)],
  ];
  for (const [operation, html, finalUrl] of cases) {
    assert.equal(classifyPage(html, finalUrl, operation), 'ok', operation);
    for (const url of [`${finalUrl}?other=1`, `${finalUrl}#fragment`, finalUrl.replace(origin, 'https://other.example'), `${origin}/detail/24680.html`]) {
      assert.equal(classifyPage(html, url, operation), 'malformed', `${operation}: ${url}`);
    }
    assert.equal(classifyPage('<html><body><div class="book-detail">Unrelated content</div></body></html>', finalUrl, operation), 'malformed', operation);
    assert.equal(classifyPage(html.replace('</html>', ''), finalUrl, operation), 'malformed', operation);
  }
  assert.equal(classifyPage(await fixture('account'), `${origin}/my/profile`, 'account'), 'malformed');
  const second = lastFavorites(await fixture('favorites'), 2);
  assert.equal(classifyPage(second, `${origin}/my/favorite/udate/2`, 'favorites'), 'ok');
  assert.equal(classifyPage(second, `${origin}/my/favorite/udate/1`, 'favorites'), 'malformed');
});

test('renewal classification never treats anonymous, login or challenge pages as successful ESJ reads', async () => {
  const anonymous = '<html><body><nav class="navbar"><a href="/login">登入</a></nav></body></html>';
  const login = await fixture('anonymous');
  const challenge = '<html><body><div class="cf-chl-verify">安全驗證</div></body></html>';
  for (const [operation, url] of [
    ['home', `${origin}/list-21/1.html`], ['account', `${origin}/my/view`],
    ['history', `${origin}/my/view`], ['favorites', `${origin}/my/favorite/udate/1`],
  ]) {
    assert.equal(classifyPage(anonymous, url, operation), operation === 'home' ? 'malformed' : 'session-required', operation);
    assert.equal(classifyPage(login, url, operation), 'session-required', operation);
    assert.equal(classifyPage(challenge, url, operation), 'verification-required', operation);
    assert.equal(classifyPage('<html><body>會話已過期</body></html>', url, operation), 'session-expired', operation);
    assert.notEqual(classifyPage(login, `${origin}/login`, operation), 'ok', operation);
  }
  assert.equal(parseAccountV1(anonymous, `${origin}/my/view`, account()).state, 'anonymous');
});

test('protected account login fragments preserve session remediation and reject executable lookalikes', () => {
  const request = account(); const url = `${origin}/my/view`;
  const meta = '<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">';
  const redirect = '<script language="javascript">location.href = "/my/login";</script>';
  const beaconData = `data-cf-beacon='{"token":"synthetic-regression"}'`;
  const beacon = `<script type="module" src="https://telemetry.example/beacon.min.js" ${beaconData}></script>`;
  const html = `${meta}\n${redirect}\n${beacon}`;
  assert.equal(classifyPage(html, url, 'account'), 'session-required');
  failure(parseAccountV1(html, url, request), request, 'login-required');

  for (const [label, invalid] of [
    ['meta refresh', html.replace(meta, '<meta http-equiv="refresh" content="0;url=/my/login">')],
    ['duplicate meta attribute', html.replace('http-equiv="Content-Type"', 'http-equiv="Content-Type" http-equiv="Content-Type"')],
    ['wrong encoding', html.replace('charset=UTF-8', 'charset=Big5')],
    ['extra inline statement', html.replace('location.href = "/my/login";', 'location.href = "/my/login"; syntheticCall();')],
    ['extra executable script', `${html}<script>syntheticCall();</script>`],
    ['duplicate redirect', `${html}${redirect}`],
    ['foreign destination', html.replace('"/my/login"', '"https://foreign.example/my/login"')],
    ['dynamic destination', html.replace('"/my/login"', 'nextLogin')],
    ['nonce type spoof', html.replace(redirect, `<script nonce=' type="text/javascript" ' type="application/json">location.href="/my/login";</script>`)],
    ['inline beacon attribute', html.replace('language="javascript"', `language="javascript" ${beaconData}`)],
    ['nonempty external beacon', html.replace(beacon, beacon.replace('></script>', '>syntheticCall();</script>'))],
    ['nonce shadows valueless external src', html.replace(beacon, `<script nonce=' src="https://telemetry.example/beacon.min.js" ' src></script>`)],
  ]) {
    assert.equal(classifyPage(invalid, url, 'account'), 'malformed', label);
    failure(parseAccountV1(invalid, url, request), request, 'malformed');
  }

  const challenge = html.replace('/beacon.min.js', '/cdn-cgi/challenge-platform/synthetic.js');
  assert.equal(classifyPage(challenge, url, 'account'), 'verification-required');
  failure(parseAccountV1(challenge, url, request), request, 'verification-required');
});

test('renewal classification preserves operation parser structural and completion requirements', async () => {
  const homeHtml = await fixture('home'); const favorites = await fixture('favorites');
  for (const [operation, html, url] of [
    ['home', homeHtml.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, ''), `${origin}/list-21/1.html`],
    ['account', (await fixture('account')).replace('Controlled233<span>3104 EXP</span>', '觀看紀錄'), `${origin}/my/view`],
    ['history', (await fixture('history')).replace('</table>', ''), `${origin}/my/view`],
    ['favorites', favorites.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, ''), `${origin}/my/favorite/udate/1`],
  ]) assert.equal(classifyPage(html, url, operation), 'malformed', operation);
});

// Fixtures use original sanitized metadata and the pinned Hikari selectors.
// Explicit end controls/empty markers are structural parser cases, NOT proof
// of current ESJ account identity, current-site exhaustion or live write access.

test('ESJ Home exposes ordered categories before sort and tag while retaining original defaults', async () => {
  const html = await fixture('home');
  const request = home();
  const network = buildHomeRequestV2(request);
  assert.equal(network.url, `${origin}/list-21/1.html`);
  assert.equal(network.method, 'GET');
  assert.equal(network.cache, 'network-only');
  assert.equal(network.form, undefined);
  assert.equal(network.headers.Cookie, undefined);
  const page = parseHomeV2(homeRouteFixture(html), network.url, request);
  assert.equal(classifyPage(homeRouteFixture(html), network.url, 'home'), 'ok');
  assert.equal(page.sourceId, sourceId);
  assert.equal(page.requestId, request.requestId);
  assert.deepEqual(page.filters.map((filter) => filter.id), ['category', 'sort', 'tag']);
  assert.deepEqual(page.filters[0].options, [{ value: '0', label: '全部' }, { value: '1', label: '日轻' }, { value: '2', label: '原创' }, { value: '3', label: '韩轻' }]);
  assert.deepEqual(page.filters.map((filter) => filter.defaultValue), ['2', '1', 'all']);
  assert.deepEqual(page.sections.map((section) => section.id), ['catalogue']);
  assert.deepEqual(page.features, []);
  assert.equal(page.complete, false);
  assert.ok(page.nextCursor);
});

test('ESJ Home category/sort/list+tag matrix binds cards, physical paging, classifier and cursor identity', async () => {
  const fixtureHtml = await fixture('home');
  for (const category of ['0', '1', '2', '3']) for (const sort of ['1', '2', '3', '4', '5', '6', '7', '8']) for (const tagged of [false, true]) {
    const request = home({ category, sort, tag: tagged ? 'tag-0' : 'all' });
    const route = tagged ? `/tags-${category}${sort}/${encodeURIComponent('異世界')}/` : `/list-${category}${sort}/`;
    const network = buildHomeRequestV2(request);
    assert.equal(network.url, `${origin}${route}1.html`);
    const html = homeRouteFixture(fixtureHtml, sort, tagged ? '異世界' : null, category);
    const page = parseHomeV2(html, network.url, request);
    assert.equal(classifyPage(html, network.url, 'home'), 'ok');
    assert.deepEqual(page.sections[0].items.map(({ summary }) => summary.remoteBookId), ['24680', '13579']);
    assert.equal(page.filters.find((filter) => filter.id === 'sort').options.length, 8);
    assert.deepEqual(page.selectedFilters, request.selectedFilters);
    assert.equal(page.complete, false);
    const continued = home(request.selectedFilters, page.nextCursor);
    assert.equal(buildHomeRequestV2(continued).url, `${origin}${route}2.html`);
    const lastHtml = html.replaceAll('/1.html', '/2.html')
      .replace(/<li><a rel="next"[^>]*>下一頁<\/a><\/li>/, '<li class="disabled"><span>下一頁</span></li>')
      .replace(/(<li class="active"><a[^>]*>)1(<\/a>)/, '$12$2');
    const last = parseHomeV2(lastHtml, buildHomeRequestV2(continued).url, continued);
    assert.equal(last.complete, true); assert.equal(last.nextCursor, null);
    assert.equal(classifyPage(lastHtml, buildHomeRequestV2(continued).url, 'home'), 'ok');
    const foreignCategory = String((Number(category) + 1) % 4);
    const changed = home({ ...request.selectedFilters, category: foreignCategory }, page.nextCursor);
    failure(buildHomeRequestV2(changed), changed, 'cursor-expired');
    failure(parseHomeV2(html, network.url, changed), changed, 'cursor-expired');
    const foreignRoute = route.replace(`-${category}${sort}/`, `-${foreignCategory}${sort}/`);
    const wrongCanonical = html.replace(`href="${network.url}"`, `href="${origin}${foreignRoute}1.html"`);
    failure(parseHomeV2(wrongCanonical, network.url, request), request, 'malformed');
    assert.equal(classifyPage(wrongCanonical, network.url, 'home'), 'malformed');
    failure(parseHomeV2(html, `${origin}${foreignRoute}1.html`, request), request, 'malformed');
    failure(parseHomeV2(html.replace(`${route}2.html`, `${foreignRoute}2.html`), network.url, request), request, 'incomplete');
    const staticHtml = html.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
      .replace('</body>', `<div id="page-selection"></div><script>$("#page-selection").bootpag({total:2,page:1,href:"${route}{{number}}.html"});</script></body>`);
    assert.equal(parseHomeV2(staticHtml, network.url, request).nextCursor, page.nextCursor);
    failure(parseHomeV2(staticHtml.replace(`${route}{{number}}`, `${foreignRoute}{{number}}`), network.url, request), request, 'malformed');
    failure(parseHomeV2(html.replace(/<li><a rel="next"[^>]*>下一頁<\/a><\/li>/, ''), network.url, request), request, 'incomplete');
  }
  for (const category of ['4', '-1', '01']) {
    const invalid = home({ category }); failure(buildHomeRequestV2(invalid), invalid, 'invalid-input');
  }
  const legacy = home({}, 'home2:1:all:2'); failure(buildHomeRequestV2(legacy), legacy, 'cursor-expired');
});

test('anonymous Japanese and Korean Home fallback to original bootpag requires login without relabeling the request', async () => {
  const original = (await fixture('home')).replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
    .replace('<body>', '<body><nav class="navbar"><a href="/login">登入</a></nav>')
    .replace('</body>', '<div id="page-selection"></div><script>$("#page-selection").bootpag({total:2,page:1,href:"/list-21/{{number}}.html"});</script></body>');
  for (const category of ['1', '3']) for (const sort of ['1', '8']) for (const tag of ['all', 'tag-0']) {
    const request = home({ category, sort, tag }); const before = structuredClone(request); const url = buildHomeRequestV2(request).url;
    for (const html of [original, original.replace(/<link\b[^>]*rel="canonical"[^>]*>/, '')]) {
      failure(parseHomeV2(html, url, request), request, 'login-required');
      assert.equal(classifyPage(html, url, 'home'), 'session-required');
      assert.deepEqual(request, before);
    }
  }
  const request = home(); const url = buildHomeRequestV2(request).url;
  const page = parseHomeV2(original, url, request);
  assert.deepEqual(page.sections[0].items.map(({ summary }) => summary.remoteBookId), ['24680', '13579']);
  assert.equal(page.nextCursor, 'home2:2:1:all:2'); assert.equal(page.complete, false);
  assert.equal(classifyPage(original, url, 'home'), 'ok');
});

test('Home fallback login classification requires anonymous evidence and exactly a non-original category returning 21', async () => {
  const navbar = /<nav class="navbar">[\s\S]*?<\/nav>/.exec(await fixture('account'))[0];
  const original = (await fixture('home')).replace(/<link\b[^>]*rel="canonical"[^>]*>/, '')
    .replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
    .replace('</body>', '<div id="page-selection"></div><script>$("#page-selection").bootpag({total:2,page:1,href:"/list-21/{{number}}.html"});</script></body>');
  const anonymous = original.replace('<body>', '<body><nav class="navbar"><a href="/login">登入</a></nav>');
  for (const category of ['1', '3']) {
    const request = home({ category }); const url = buildHomeRequestV2(request).url;
    for (const html of [original, original.replace('<body>', `<body>${navbar}`), original.replace('<body>', `<body>${navbar.replace('</nav>', '<a href="/login">登入</a></nav>')}`)]) {
      failure(parseHomeV2(html, url, request), request, 'malformed');
      assert.equal(classifyPage(html, url, 'home'), 'malformed');
    }
    for (const html of [
      anonymous.replace('/list-21/{{number}}', '/list-22/{{number}}'),
      anonymous.replace('/list-21/{{number}}', `/list-${category === '1' ? '31' : '11'}/{{number}}`),
      anonymous.replace('/list-21/{{number}}', 'https://foreign.example/list-21/{{number}}'),
      anonymous.replace('</head>', `<link rel="canonical" href="${origin}/list-22/1.html"></head>`),
    ]) {
      failure(parseHomeV2(html, url, request), request, 'malformed');
      assert.equal(classifyPage(html, url, 'home'), 'malformed');
    }
  }
  for (const selectedFilters of [{ category: '2', sort: '2' }, { category: '2', tag: 'tag-0' }]) {
    const request = home(selectedFilters); const url = buildHomeRequestV2(request).url;
    failure(parseHomeV2(anonymous, url, request), request, 'malformed');
    assert.equal(classifyPage(anonymous, url, 'home'), 'malformed');
  }
});

test('current scoped combined guest navigation shares anonymous account and Home downgrade evidence', async () => {
  const accountHtml = (await fixture('account')).replace(/<nav class="navbar">[\s\S]*?<\/nav>/, '');
  const homeHtml = (await fixture('home')).replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
    .replace('</body>', '<div id="page-selection"></div><script>$(document).ready(function() {$(\'#page-selection\').bootpag({total:58,page:1,maxVisible:10,href:"/list-21/{{number}}.html"});});</script></body>');
  const accountRequest = account();
  for (const navigation of [guestNavbar, guestOffcanvas, guestOffcanvas + guestNavbar,
    guestNavbar.replace('登入 / 註冊', '<i class="icon-user"></i>登入/註冊'),
    guestOffcanvas.replace('登入 / 註冊', '登录 / 注册'),
    guestNavbar.replace('/my/login', `${origin}/my/login`),
  ]) {
    const anonymous = accountHtml.replace('<body>', `<body>${navigation}`);
    assert.deepEqual(parseAccountV1(anonymous, `${origin}/my/view`, accountRequest), { ...accountRequest, state: 'anonymous', account: null });
    const original = homeHtml.replace('<body>', `<body>${navigation}`);
    const originalRequest = home(); const originalUrl = buildHomeRequestV2(originalRequest).url;
    const page = parseHomeV2(original, originalUrl, originalRequest);
    assert.deepEqual(page.sections[0].items.map(({ summary }) => summary.remoteBookId), ['24680', '13579']);
    assert.equal(page.nextCursor, 'home2:2:1:all:2');
    assert.equal(page.complete, false);
    assert.equal(classifyPage(original, originalUrl, 'home'), 'ok');
    for (const category of ['1', '3']) for (const sort of ['1', '8']) for (const tag of ['all', 'tag-0']) {
      const request = home({ category, sort, tag }); const before = structuredClone(request); const url = buildHomeRequestV2(request).url;
      for (const html of [original, original.replace(/<link\b[^>]*rel="canonical"[^>]*>/, '')]) {
        failure(parseHomeV2(html, url, request), request, 'login-required');
        assert.equal(classifyPage(html, url, 'home'), 'session-required');
        assert.deepEqual(request, before);
      }
    }
  }
});

test('combined guest evidence rejects unrelated scopes, foreign paths, malformed pages and contradictory accounts', async () => {
  const accountHtml = await fixture('account');
  const accountRequest = account(); const accountUrl = `${origin}/my/view`;
  const noAccount = accountHtml.replace(/<nav class="navbar">[\s\S]*?<\/nav>/, '');
  const original = (await fixture('home')).replace(/<link\b[^>]*rel="canonical"[^>]*>/, '')
    .replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
    .replace('</body>', '<div id="page-selection"></div><script>$("#page-selection").bootpag({total:58,page:1,href:"/list-21/{{number}}.html"});</script></body>');
  const request = home({ category: '1' }); const url = buildHomeRequestV2(request).url;
  for (const [label, navigation] of [
    ['missing evidence', ''],
    ['footer login', '<footer><a href="/my/login">登入 / 註冊</a></footer>'],
    ['other offcanvas', guestOffcanvas.replace('id="mobile-menu"', 'id="other-menu"')],
    ['missing offcanvas nav', guestOffcanvas.replace('class="offcanvas-menu"', 'class="other-nav"')],
    ['missing offcanvas menu', guestOffcanvas.replace('class="menu"', 'class="other-list"')],
    ['foreign login', guestNavbar.replace('/my/login', 'https://foreign.example/my/login')],
    ['login query', guestNavbar.replace('/my/login', '/my/login?next=/my/view')],
    ['login fragment', guestOffcanvas.replace('/my/login', '/my/login#register')],
    ['register path', guestNavbar.replace('/my/login', '/my/register')],
    ['register label', guestOffcanvas.replace('登入 / 註冊', '註冊')],
    ['unrelated label', guestNavbar.replace('登入 / 註冊', '登入 / 註冊說明')],
    ['commented navigation', `<!--${guestOffcanvas}${guestNavbar}-->`],
    ['inert navigation', `<template>${guestOffcanvas}${guestNavbar}</template>`],
  ]) {
    failure(parseAccountV1(noAccount.replace('<body>', `<body>${navigation}`), accountUrl, accountRequest), accountRequest, 'malformed');
    const html = original.replace('<body>', `<body>${navigation}`);
    failure(parseHomeV2(html, url, request), request, 'malformed');
    assert.equal(classifyPage(html, url, 'home'), 'malformed', label);
  }
  const authenticatedNavbar = /<nav class="navbar">[\s\S]*?<\/nav>/.exec(accountHtml)[0];
  for (const navigation of [guestNavbar, guestOffcanvas]) {
    // The shared navbar owner reads one navbar, not arbitrary sibling navbars.
    const contradictoryNavigation = navigation === guestNavbar
      ? authenticatedNavbar.replace('</nav>', '<a href="/my/login">登入 / 註冊</a></nav>')
      : authenticatedNavbar + navigation;
    failure(parseAccountV1(accountHtml.replace(authenticatedNavbar, contradictoryNavigation), accountUrl, accountRequest), accountRequest, 'malformed');
    failure(parseAccountV1(noAccount.replace('<body>', `<body>${navigation}`).replace('</html>', ''), accountUrl, accountRequest), accountRequest, 'malformed');
    const contradictory = original.replace('<body>', `<body>${contradictoryNavigation}`);
    failure(parseHomeV2(contradictory, url, request), request, 'malformed');
    assert.equal(classifyPage(contradictory, url, 'home'), 'malformed');
    const guest = original.replace('<body>', `<body>${navigation}`);
    for (const html of [guest.replace('/list-21/{{number}}', '/list-22/{{number}}'),
      guest.replace('/list-21/{{number}}', 'https://foreign.example/list-21/{{number}}'),
      guest.replace('page:1,', 'page:2,'), guest.replace('</html>', ''),
    ]) {
      failure(parseHomeV2(html, url, request), request, 'malformed');
      assert.equal(classifyPage(html, url, 'home'), 'malformed');
    }
  }
  assert.equal(parseAccountV1(accountHtml, accountUrl, accountRequest).state, 'authenticated');
});

test('Home metadata comes from actual response cards, never a logo, default author or fake thread', async () => {
  const request = home();
  const page = parseHomeV2(await fixture('home'), buildHomeRequestV2(request).url, request);
  assert.equal(page.title, '受控作品列表');
  assert.deepEqual(page.sections[0].items[0], {
    summary: { sourceId, remoteBookId: '24680', title: '受控遠航', author: '受控作者', cover: { url: 'https://img.kookapp.cn/assets/controlled-cover.png', purpose: 'public' }, canonicalUrl: `${origin}/detail/24680.html` },
    thread: null,
  });
  assert.equal(page.sections[0].items[1].summary.author, null);
  assert.equal(page.sections[0].items[1].summary.cover, null);
  assert.equal(page.sections[0].items[1].thread, null);
  assert.ok(page.filters.every((filter) => !Object.hasOwn(filter, 'scope')));
  assert.deepEqual(Object.keys(page).sort(), ['schemaVersion', 'sourceId', 'requestId', 'title', 'filters', 'selectedFilters', 'sections', 'features', 'tagReferences', 'nextCursor', 'complete'].sort());
});

test('Japanese Home skips only unusable cards while retaining valid siblings, metadata and physical cursor', async () => {
  const request = home({ category: '1' }); const url = `${origin}/list-11/1.html`;
  const html = homeRouteFixture(await fixture('home'), '1', null, '1');
  const expected = parseHomeV2(html, url, request);
  const insertion = '<div class="product-card"><h5 class="card-title">';
  const unusable = [
    '<h5 class="card-title">沒有作品連結</h5>',
    '<h5 class="card-title"><a href="https://foreign.example/detail/98765.html">外站作品</a></h5>',
    '<h5 class="card-title"><a href="/detail/98765.html"></a></h5>',
    `<h5 class="card-title"><a href="/detail/98765.html">${'題'.repeat(513)}</a></h5>`,
  ];
  for (const card of unusable) {
    const mixed = html.replace(insertion, `<div class="product-card">${card}</div>${insertion}`);
    const page = parseHomeV2(mixed, url, request);
    assert.deepEqual(page, expected);
    assert.deepEqual(page.sections[0].items.map(({ summary }) => summary.remoteBookId), ['24680', '13579']);
    assert.equal(page.nextCursor, 'home2:1:1:all:2'); assert.equal(page.complete, false);
    assert.equal(classifyPage(mixed, url, 'home'), 'ok');
    failure(parseHomeV2(mixed, `${origin}/list-21/1.html`, request), request, 'malformed');
    failure(parseHomeV2(mixed.replace('/list-11/1.html', '/list-21/1.html'), url, request), request, 'malformed');
    failure(parseHomeV2(mixed.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, ''), url, request), request, 'incomplete');
  }
});

test('Japanese Home omits only invalid optional metadata and retains each usable book and cursor', async () => {
  const request = home({ category: '1' }); const url = `${origin}/list-11/1.html`;
  const html = homeRouteFixture(await fixture('home'), '1', null, '1');
  const original = parseHomeV2(html, url, request);
  for (const [changed, omitted] of [
    [html.replace('作者：受控作者', `作者：${'名'.repeat(257)}`), 'author'],
    [html.replace('作者：受控作者', '作者：受控\u0080作者'), 'author'],
    [html.replace(/<img\b[^>]*>/, '<img src="https://img.example/cover\u0080.jpg">'), 'cover'],
    [html.replace(/<img\b[^>]*>/, '<img title="A > B" data-src="https://bad..host/a.png">'), 'cover'],
    [html.replace(/<img\b[^>]*>/, `<img src="https://img.example/${'x'.repeat(4096)}.jpg">`), 'cover'],
  ]) {
    const page = parseHomeV2(changed, url, request);
    assert.deepEqual(page.sections[0].items[0], { ...original.sections[0].items[0], summary: { ...original.sections[0].items[0].summary, [omitted]: null } });
    assert.deepEqual(page.sections[0].items[1], original.sections[0].items[1]);
    assert.deepEqual(page.sections[0].items.map(({ summary }) => summary.remoteBookId), ['24680', '13579']);
    assert.equal(page.nextCursor, 'home2:1:1:all:2'); assert.equal(page.complete, false);
    assert.equal(classifyPage(changed, url, 'home'), 'ok');
  }
});

test('Home does not turn all unusable cards into a fabricated empty or exhausted page', async () => {
  const request = home({ category: '1' }); const url = `${origin}/list-11/1.html`;
  const html = homeRouteFixture(await fixture('home'), '1', null, '1').replaceAll('/detail/', '/unknown/');
  failure(parseHomeV2(html, url, request), request, 'malformed');
  assert.equal(classifyPage(html, url, 'home'), 'malformed');
});

test('Home reads real img and lazy div covers across quoted tag and attribute lookalikes', async () => {
  const request = home(); const url = buildHomeRequestV2(request).url;
  const html = (await fixture('home'))
    .replace('<img class=', `<span title='<img src="/fake.jpg"></div>'></span><img title="A > B data-src='/fake.jpg'" class=`)
    .replace('<div class="product-card"><h5', `<div title='X > Y' class="product-card"><div title="A > B" class="main-img"><div title='A > B data-src="/fake.jpg"' class="lazyload" data-src="/real.jpg"></div></div><h5`);
  assert.equal(classifyPage(html, url, 'home'), 'ok');
  const page = parseHomeV2(html, url, request);
  assert.deepEqual(page.sections[0].items.map(({ summary }) => summary.cover?.url), [
    'https://img.kookapp.cn/assets/controlled-cover.png', `${origin}/real.jpg`,
  ]);
});

test('Home extracts a granted lazy div cover from card/inner/main-img without changing book identity', async () => {
  const html = await fixture('home'); const request = home(); const url = buildHomeRequestV2(request).url;
  const original = parseHomeV2(html, url, request);
  const coverUrl = 'https://p.sda1.dev/assets/controlled-cover.png?size=1&v=2';
  const card = html.replace('class="product-card"', 'class="card"').replace(/<img\b[^>]*>/, `<div class="inner"><div class="main-img"><div data-src="${coverUrl.replace('&', '&amp;')}" class="cover lazyload loaded"></div></div></div>`);
  const page = parseHomeV2(card, url, request);
  assert.deepEqual(page.sections[0].items[0].summary, { ...original.sections[0].items[0].summary, cover: { url: coverUrl, purpose: 'public' } });
  assert.deepEqual(page.sections[0].items[1], original.sections[0].items[1]);
});

test('card covers ignore out-of-card and out-of-main-img lazy divs and retain the existing img path', async () => {
  const html = await fixture('home'); const request = home(); const url = buildHomeRequestV2(request).url;
  const missing = html.replace(/<img\b[^>]*>/, '');
  const decoy = '<div class="main-img"><div class="lazyload" data-src="https://unknown.example/decoy.jpg"></div></div>';
  const outside = missing.replace('<div class="offcanvas-wrapper">', `<div class="offcanvas-wrapper">${decoy}`);
  const wrongContext = missing.replace('<h5 class="card-title">', '<div class="lazyload" data-src="https://unknown.example/decoy.jpg"></div><div class="main-img"><div class="not-lazyload" data-src="https://unknown.example/decoy.jpg"></div></div><h5 class="card-title">');
  for (const changed of [outside, wrongContext]) assert.deepEqual(parseHomeV2(changed, url, request), parseHomeV2(missing, url, request));
  assert.deepEqual(parseHomeV2(html.replace('<h5 class="card-title">', `${decoy}<h5 class="card-title">`), url, request), parseHomeV2(html, url, request));
});

test('only the exact same-origin empty-image sentinel becomes a null cover', async () => {
  const html = await fixture('home'); const request = home(); const url = buildHomeRequestV2(request).url;
  for (const value of ['/assets/img/empty.jpg', `${origin}/assets/img/empty.jpg`]) {
    for (const image of [`<img data-src="${value}">`, `<div class="main-img"><div class="lazyload" data-src="${value}"></div></div>`]) {
      assert.equal(parseHomeV2(html.replace(/<img\b[^>]*>/, image), url, request).sections[0].items[0].summary.cover, null);
    }
  }
  for (const value of [`${origin}/assets/img/empty.jpg?actual=1`, `${origin}/assets/covers/empty.jpg`, 'https://p.sda1.dev/assets/img/empty.jpg']) {
    assert.equal(parseHomeV2(html.replace(/<img\b[^>]*>/, `<img src="${value}">`), url, request).sections[0].items[0].summary.cover.url, value);
  }
  const detail = await readFile(new URL('./fixtures/esjzone-detail-directory.html', import.meta.url), 'utf8');
  assert.equal(source.parseDetail(detail.replace('/assets/covers/24680.jpg', '/assets/img/empty.jpg'), '24680').summary.coverUrl, null);
  for (const [name, parse, finalUrl] of [
    ['history', parseReadHistoryPageV1, `${origin}/my/view`],
    ['favorites', parseFavoritesPageV1, `${origin}/my/favorite/udate/1`],
  ]) {
    const page = parse((await fixture(name)).replace(/<img\b[^>]*>/, '<img data-src="/assets/img/empty.jpg">'), finalUrl, paging());
    assert.equal(page.items[0].summary.cover, null);
    assert.equal(page.items[0].summary.remoteBookId, '24680');
  }
});

test('arbitrary safe public card covers survive while malformed covers omit only the image', async () => {
  const html = await fixture('home'); const request = home(); const url = buildHomeRequestV2(request).url;
  for (const value of ['https://new-cdn.example/cover.jpg', 'https://new-cdn.example:8443/cover.jpg']) {
    const item = parseHomeV2(html.replace(/<img\b[^>]*>/, `<img data-src="${value}">`), url, request).sections[0].items[0].summary;
    assert.deepEqual(item.cover, { url: value, purpose: 'public' }); assert.equal(item.remoteBookId, '24680');
  }
  for (const value of ['http://new-cdn.example/cover.jpg', 'https://user@new-cdn.example/cover.jpg', 'https://new-cdn.example/cover.jpg#fragment', 'https://new-cdn.example/a b.png']) {
    const item = parseHomeV2(html.replace(/<img\b[^>]*>/, `<img data-src="${value}">`), url, request).sections[0].items[0].summary;
    assert.equal(item.cover, null); assert.equal(item.remoteBookId, '24680');
  }
});

test('Home literal page metadata survives unrelated scripts, extra classes and ordinary chrome', async () => {
  const request = home(); const url = buildHomeRequestV2(request).url;
  const raw = (await fixture('home')).replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
    .replace('</body>', '<div class="extra pager-wrapper" id="page-selection"></div><script>const other = () => 1; $("#page-selection").bootpag({total:2,page:1,href:"/list-21/{{number}}.html",maxVisible:5,unknown:true}); unrelated();</script></body>');
  const scripts = Array.from({ length: 80 }, () => '<script>const caption = `unrelated`;</script>').join('');
  const page = parseHomeV2(raw.replace('</head>', `${scripts}</head>`).replace('</nav>', '</li></nav>'), url, request);
  assert.deepEqual(page.sections[0].items.map(({ summary }) => summary.remoteBookId), ['24680', '13579']);
  assert.equal(page.nextCursor, 'home2:2:1:all:2'); assert.equal(page.complete, false);
  const continued = home({}, page.nextCursor);
  const final = raw.replaceAll('/1.html', '/2.html').replace('total:2,page:1', 'total:2,page:2');
  assert.equal(parseHomeV2(final, buildHomeRequestV2(continued).url, continued).complete, true);
});

test('a zero-total site pager is empty evidence only without cards', async () => {
  const html = await fixture('home'); const request = home(); const url = buildHomeRequestV2(request).url;
  const pager = '<div id="page-selection"></div><script>$("#page-selection").bootpag({total:0,page:1,href:"/list-21/{{number}}.html"});</script></body>';
  const withoutCards = html.replace(/<div class="row">[\s\S]*?<\/div><\/div>/, '<div class="row"></div>').replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '').replace('</body>', pager);
  const empty = parseHomeV2(withoutCards, url, request);
  assert.deepEqual([empty.sections[0].items.length, empty.nextCursor, empty.complete], [0, null, true]);
  failure(parseHomeV2(html.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '').replace('</body>', pager), url, request), request, 'malformed');
});

test('a single canonical tag retains sort and advances physical pages; changed filters expire its cursor', async () => {
  const request = home({ sort: '8', tag: 'tag-0' });
  const network = buildHomeRequestV2(request);
  assert.equal(network.url, `${origin}/tags-28/${encodeURIComponent('異世界')}/1.html`);
  const page = parseHomeV2(homeRouteFixture(await fixture('home'), '8', '異世界'), network.url, request);
  assert.equal(classifyPage(homeRouteFixture(await fixture('home'), '8', '異世界'), network.url, 'home'), 'ok');
  assert.equal(page.tagReferences.find((tag) => tag.id === 'tag-0').name, '異世界');
  const next = home(request.selectedFilters, page.nextCursor, 'home:physical-2');
  assert.equal(buildHomeRequestV2(next).url, `${origin}/tags-28/${encodeURIComponent('異世界')}/2.html`);
  const lastHtml = homeRouteFixture(await fixture('home'), '8', '異世界')
    .replaceAll('/1.html', '/2.html')
    .replace(/<li><a rel="next"[^>]*>下一頁<\/a><\/li>/, '<li class="disabled"><span>下一頁</span></li>')
    .replace(/(<li class="active"><a[^>]*>)1(<\/a>)/, '$12$2');
  const last = parseHomeV2(lastHtml, buildHomeRequestV2(next).url, next);
  assert.equal(last.requestId, 'home:physical-2');
  assert.equal(classifyPage(lastHtml, buildHomeRequestV2(next).url, 'home'), 'ok');
  assert.equal(last.complete, true);
  assert.equal(last.nextCursor, null);
  const changed = home({ ...request.selectedFilters, sort: '1' }, page.nextCursor);
  failure(buildHomeRequestV2(changed), changed, 'cursor-expired');
  const multitag = home({ tag: ['tag-0', 'tag-1'] });
  failure(buildHomeRequestV2(multitag), multitag, 'invalid-input');
});

test('Home does not equate a missing pager, duplicate cards or altered response identity with completion', async () => {
  const html = await fixture('home'); const request = home(); const url = buildHomeRequestV2(request).url;
  failure(parseHomeV2(html.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, ''), url, request), request, 'incomplete');
  failure(parseHomeV2(html.replaceAll('13579', '24680'), url, request), request, 'malformed');
  failure(parseHomeV2(html.replace('rel="canonical" href="https://www.esjzone.one/list-21/1.html"', 'rel="canonical" href="https://www.esjzone.one/list-22/1.html"'), url, request), request, 'malformed');
  failure(parseHomeV2(html, `${origin}/list-22/1.html`, request), request, 'malformed');
});

test('raw static authority never relabels the default sort as a foreign sort selection', async () => {
  const request = home(); const url = buildHomeRequestV2(request).url;
  const raw = (await fixture('home')).replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '')
    .replace('</body>', '<div id="page-selection"></div><script>$("#page-selection").bootpag({total:2,page:1,href:"/list-22/{{number}}.html"});</script></body>');
  failure(parseHomeV2(raw, url, request), request, 'malformed');
  assert.equal(classifyPage(raw, url, 'home'), 'malformed');
});

test('account status recognizes fresh nickname/EXP evidence without manufacturing a stable account ID', async () => {
  const request = account(); const html = await fixture('account');
  assert.deepEqual(parseAccountV1(html, `${origin}/my/view`, request), { ...request, state: 'authenticated', account: { id: null, displayName: 'Controlled233' } });
  const glued = html.replace('Controlled233<span>3104 EXP</span>', 'Controlled2333104 EXP');
  assert.equal(parseAccountV1(glued, `${origin}/my/view`, request).account.displayName, 'Controlled233');
  const conflicting = html.replace('</nav>', '<a href="/my/view">AnotherAccount<span>3104 EXP</span></a></nav>');
  failure(parseAccountV1(conflicting, `${origin}/my/view`, request), request, 'malformed');
  const missing = html.replace('Controlled233<span>3104 EXP</span>', '觀看紀錄');
  failure(parseAccountV1(missing, `${origin}/my/view`, request), request, 'malformed');
});

test('recognized source login form is anonymous account status but requires login for protected reads', async () => {
  const html = await fixture('anonymous'); const request = account();
  assert.deepEqual(parseAccountV1(html, `${origin}/login`, request), { ...request, state: 'anonymous', account: null });
  const read = paging();
  failure(parseReadHistoryPageV1(html, `${origin}/login`, read), read, 'login-required');
  failure(parseFavoritesPageV1(html, `${origin}/login`, read), read, 'login-required');
  const browse = home();
  failure(parseHomeV2(html, `${origin}/login`, browse), browse, 'login-required');
  failure(parseAccountV1('<html><body>Unknown account body</body></html>', `${origin}/my/view`, request), request, 'malformed');
});

test('history is undated chapter-level evidence with genuine source-local chapter identity', async () => {
  const request = paging(); const page = parseReadHistoryPageV1(await fixture('history'), `${origin}/my/view`, request);
  assert.equal(page.sourceId, sourceId);
  assert.equal(page.requestId, request.requestId);
  assert.equal(page.accountId, null); // Host credential-authority isolation, never the nickname.
  assert.equal(page.complete, true);
  assert.equal(page.nextCursor, null);
  assert.deepEqual(page.items.map((item) => [item.summary.remoteBookId, item.chapter.chapterId, item.chapter.title, item.precision, item.remoteReadAt]), [
    ['24680', '91', '起點', 'chapter', null], ['13579', '7', '回航', 'chapter', null],
  ]);
  const existing = await readFile(new URL('./fixtures/esjzone-detail-directory.html', import.meta.url), 'utf8');
  const directory = parseDirectory(existing.replace('/forum/24680/91.html', `${origin}/forum/24680/91.html#content`), '24680');
  assert.equal(directory.chapters.find((chapter) => chapter.chapterId === '91').url, page.items[0].chapter.canonicalUrl);
  assert.equal(buildChapterRequest(page.items[0].chapter.canonicalUrl, '24680', page.items[0].chapter.chapterId).url, `${origin}/forum/24680/91.html`);
  assert.deepEqual(Object.keys(page).sort(), ['schemaVersion', 'sourceId', 'requestId', 'accountId', 'items', 'nextCursor', 'complete'].sort());
  assert.ok(page.items.every((item) => !Object.hasOwn(item, 'observedAt') && !Object.hasOwn(item, 'location')));
});

test('history retains advertised native transport separately from original-book directory membership', async () => {
  const html = await fixture('history'); const request = paging();
  const advertised = `${origin}/forum/86420/91.html`;
  const page = parseReadHistoryPageV1(html.replace('/forum/24680/91.html', advertised), `${origin}/my/view`, request);
  const spelledUrl = `${origin}/forum/00086420/00091.html`;
  const spelled = parseReadHistoryPageV1(html.replace('/forum/24680/91.html', spelledUrl), `${origin}/my/view`, request);
  assert.equal(spelled.items[0].chapter.chapterId, '00091');
  assert.equal(spelled.items[0].chapter.canonicalUrl, spelledUrl);
  assert.equal(page.items[0].summary.remoteBookId, '24680');
  assert.equal(page.items[0].summary.canonicalUrl, `${origin}/detail/24680.html`);
  assert.deepEqual(page.items[0].chapter, { chapterId: '91', title: '起點', canonicalUrl: advertised });
  const existing = await readFile(new URL('./fixtures/esjzone-detail-directory.html', import.meta.url), 'utf8');
  const published = `${origin}/forum/75310/91.html`;
  const directory = parseDirectory(existing.replace('/forum/24680/91.html', `${published}#content`), '24680');
  const chapter = directory.chapters.find((chapter) => chapter.chapterId === page.items[0].chapter.chapterId);
  assert.equal(directory.remoteBookId, '24680');
  assert.equal(chapter.url, published);
  assert.notEqual(chapter.url, advertised);
  const read = buildChapterRequest(chapter.url, '24680', chapter.chapterId);
  assert.equal(read.url, published);
  assert.equal(read.referrerUrl, `${origin}/detail/24680.html`);
  assert.equal(classifyPage(html.replace('/forum/24680/91.html', advertised), `${origin}/my/view`, 'history'), 'ok');
});

test('history omits individual bad chapter/title rows and retains valid rows and account identity', async () => {
  const html = await fixture('history'); const request = paging();
  for (const href of [
    'https://foreign.example/forum/24680/91.html', 'http://www.esjzone.one/forum/24680/91.html',
    `${origin}:443/forum/24680/91.html`, 'https://user@www.esjzone.one/forum/24680/91.html',
    '/forum/not-numeric/91.html', '/forum/24680/not-numeric.html', '/forum/24680/91.html?preview=1',
    '/forum/24680/91.html#content', '/forum/24680/%39%31.html', '/forum/24680/../86420/91.html',
    '/forum/24680/91.html/extra', '/forum/24680/123456789012345678901.html',
    '/forum/123456789012345678901/91.html',
  ]) {
    const page = parseReadHistoryPageV1(html.replace('/forum/24680/91.html', href), `${origin}/my/view`, request);
    assert.deepEqual(page.items.map((item) => item.summary.remoteBookId), ['13579'], href);
    assert.equal(page.accountId, null); assert.equal(page.complete, true);
  }
  for (const changed of [html.replace('>受控遠航<', '> <'), html.replace('/detail/24680.html', 'https://foreign.example/detail/24680.html')]) {
    assert.deepEqual(parseReadHistoryPageV1(changed, `${origin}/my/view`, request).items.map((item) => item.summary.remoteBookId), ['13579']);
  }
  for (const changed of [html.replaceAll('13579', '24680'), html.replace(/<tbody>[\s\S]*?<\/tbody>/, '<tbody></tbody>'), html.replace('class="table-responsive"', 'class="changed-table"'), html.replace('</table>', ''), html.replace('</tbody>', '')]) failure(parseReadHistoryPageV1(changed, `${origin}/my/view`, request), request, 'malformed');
  const next = paging('history:2');
  failure(parseReadHistoryPageV1(html, `${origin}/my/view`, next), next, 'cursor-expired');
  const partial = html.replace('</body>', '<ul class="pagination"><li>下一頁</li></ul></body>');
  failure(parseReadHistoryPageV1(partial, `${origin}/my/view`, request), request, 'incomplete');
});

test('flat favorites preserve canonical books, nullable site identities and truthful continuation', async () => {
  const html = await fixture('favorites'); const request = paging();
  const first = parseFavoritesPageV1(html, `${origin}/my/favorite/udate/1`, request);
  assert.equal(first.accountId, null);
  assert.equal(first.topology, 'flat');
  assert.equal(first.complete, false);
  assert.ok(first.nextCursor);
  assert.equal(first.items[0].summary.remoteBookId, '24680');
  assert.equal(first.items[0].recordId, null);
  assert.match(first.items[0].metadataRevision, /^esj1:[0-9a-f]{1,8}:\d+$/);
  assert.equal(first.items[0].summary.remoteTargetId, undefined);
  assert.equal(first.targets, undefined);
  const next = paging(first.nextCursor, 'favorites:physical-2');
  const last = parseFavoritesPageV1(lastFavorites(html, 2), `${origin}/my/favorite/udate/2`, next);
  assert.equal(last.requestId, next.requestId);
  assert.equal(last.complete, true);
  assert.equal(last.nextCursor, null);
  assert.deepEqual(Object.keys(last).sort(), ['schemaVersion', 'sourceId', 'requestId', 'accountId', 'topology', 'items', 'nextCursor', 'complete', 'membershipComplete'].sort());
});

test('favorite revisions follow listed update text only: same page same token, changed note new token, title change no change', async () => {
  const html = await fixture('favorites'); const request = paging(); const url = `${origin}/my/favorite/udate/1`;
  const revision = (page) => parseFavoritesPageV1(page, url, request).items[0].metadataRevision;
  const base = revision(html);
  assert.equal(revision(html), base);
  assert.notEqual(revision(html.replace('來源更新說明', '更新至第12話')), base);
  assert.equal(revision(html.replace('>受控遠航<', '>改名遠航<')), base);
});

test('empty favorites retain actual continuation and a protected empty first-page table can be terminal', async () => {
  const html = await fixture('favorites'); const request = paging();
  const final = parseFavoritesPageV1(emptyFavorites(lastFavorites(html)), `${origin}/my/favorite/udate/1`, request);
  assert.deepEqual(final.items, []);
  assert.equal(final.complete, true);
  assert.equal(final.nextCursor, null);
  const continued = parseFavoritesPageV1(emptyFavorites(html), `${origin}/my/favorite/udate/1`, request);
  assert.deepEqual(continued.items, []); assert.equal(continued.complete, false); assert.equal(continued.nextCursor, 'favorites1:2');
  failure(parseFavoritesPageV1(emptyFavorites(lastFavorites(html)).replace(/<ul class="pagination">[\s\S]*?<\/ul>/, ''), `${origin}/my/favorite/udate/1`, request), request, 'incomplete');
  const tableEmpty = parseFavoritesPageV1(lastFavorites(html).replace(/<tbody>[\s\S]*?<\/tbody>/, '<tbody></tbody>'), `${origin}/my/favorite/udate/1`, request);
  assert.deepEqual([tableEmpty.items, tableEmpty.nextCursor, tableEmpty.complete], [[], null, true]);
});

test('raw favorites reuse bounded literal pager authority on their own current native route', async () => {
  const fixtureHtml = await fixture('favorites'); const request = paging();
  const row = /<tbody>([\s\S]*?)<\/tbody>/.exec(fixtureHtml)[1];
  const rows = Array.from({ length: 4 }, (_, index) => row.replaceAll('24680', String(10001 + index)).replace('受控遠航', `受控作品${index + 1}`)).join('');
  const html = staticFavorites(fixtureHtml.replace(row, rows));
  const page = parseFavoritesPageV1(html, `${origin}/my/favorite/udate/1`, request);
  assert.deepEqual(page.items.map((item) => item.summary.remoteBookId), ['10001', '10002', '10003', '10004']);
  assert.equal(page.accountId, null);
  assert.equal(page.complete, true);
  assert.equal(page.nextCursor, null);
  assert.ok(page.items.every((item) => item.recordId === null));
  assert.equal(JSON.stringify(page).includes('bootpag'), false);
  for (const number of [1, 2, 3]) {
    const physical = paging(number === 1 ? null : `favorites1:${number}`, `favorites:static-${number}`);
    const observed = parseFavoritesPageV1(staticFavorites(fixtureHtml, number, 3), `${origin}/my/favorite/udate/${number}`, physical);
    assert.equal(observed.requestId, physical.requestId);
    assert.equal(observed.complete, number === 3);
    assert.equal(observed.nextCursor, number === 3 ? null : `favorites1:${number + 1}`);
  }
  const nearLimit = paging('favorites1:99998');
  assert.equal(parseFavoritesPageV1(staticFavorites(fixtureHtml, 99998, 99999), `${origin}/my/favorite/udate/99998`, nearLimit).nextCursor, 'favorites1:99999');
  assert.equal(parseFavoriteStateV1(html, `${origin}/my/favorite/udate/1`, state('10001')).observedPresent, true);
});

test('favorites literal pager ignores surrounding presentation and sort code', async () => {
  const html = await fixture('favorites');
  for (const [number, total] of [[1, 1], [1, 2], [2, 2]]) {
    const request = paging(number === 1 ? null : `favorites1:${number}`); const url = `${origin}/my/favorite/udate/${number}`;
    const raw = staticFavorites(html, number, total);
    const expected = parseFavoritesPageV1(raw, url, request);
    for (const wrapped of [withFavoriteSort(raw), withFavoriteSort(raw, `${favoriteSortHandler}$('.lazyload').lazy();`).replace('<script>', '<script>const caption="Controlled";')]) {
      const page = parseFavoritesPageV1(wrapped, url, request);
      assert.deepEqual(page, expected);
      assert.deepEqual(page.items.map((item) => item.summary.remoteBookId), ['24680']);
      assert.equal(page.complete, number === total);
      assert.equal(page.nextCursor, number === total ? null : `favorites1:${number + 1}`);
    }
  }
  const terminal = withFavoriteSort(staticFavorites(html)); const url = `${origin}/my/favorite/udate/1`;
  assert.equal(parseFavoriteStateV1(terminal, url, state()).observedPresent, true);
  const empty = parseFavoritesPageV1(withFavoriteSort(staticFavorites(emptyFavorites(html), 1, 0)), url, paging());
  assert.deepEqual([empty.items, empty.nextCursor, empty.complete], [[], null, true]);
});

test('the complete current-site empty Favorites renderer positively proves page-1 exhaustion and whole-index absence', async () => {
  const html = currentEmptyFavorites(await fixture('favorites')); const url = `${origin}/my/favorite/udate/1`;
  for (const [label, page] of [
    ['same-page canonical identity', html],
    ['without canonical metadata', html.replace(/<link\b[^>]*rel="canonical"[^>]*>/, '')],
    ['exact nonauthoritative pager dependency', html.replace('</head>', `${favoritePagerDependency}</head>`)],
    ['dependency without canonical metadata', html.replace(/<link\b[^>]*rel="canonical"[^>]*>/, '').replace('</head>', `${favoritePagerDependency}</head>`)],
    ['explicit selected attribute value', html.replace(' selected>', ' selected="selected">')],
    ['unrelated unmatched chrome end tag', html.replace('</nav>', '</li></nav>')],
    ['forum navigation is not chapter content', html.replace('</nav>', '<a href="/forum/">Forum</a><a href="/forum/library/latest">Latest topics</a><a href="/forum/1/2">Forum page</a></nav>')],
    ['unrelated notification scripts and chrome', html.replace('</head>', '<script src="/assets/site.js"></script><script>const caption="Controlled"; fetch("/notifications"); $("#notifications").load("/api/notifications");</script></head>').replace('<nav class="navbar">', '<nav class="navbar" onclick="caption()">')],
    ['unrelated notification event and bracket lookup', html.replace('<nav class="navbar">', `<nav class="navbar" onclick="$('#notifications').load('/api/notifications')">`).replace('</body>', `<script>document['getElementById']('notifications').textContent = 'Notice';</script></body>`)],
    ['unrelated supported atomic selectors', html.replace('</body>', `<script>document.querySelectorAll('.notifications'); document.getElementsByTagName('aside'); document.getElementsByClassName('notifications unread');</script></body>`)],
  ]) {
    assert.equal(classifyPage(page, url, 'favorites'), 'ok', label);
    assert.deepEqual(parseFavoritesPageV1(page, url, paging()), { ...account(paging().requestId), accountId: null, topology: 'flat', items: [], nextCursor: null, complete: true, membershipComplete: true }, label);
    assert.deepEqual(parseFavoriteStateV1(page, url, state()), { sourceId, requestId: state().requestId, bookId: state().bookId, accountId: null, observedPresent: false, recordId: null, complete: true }, label);
  }
  // This is a native udate-page representation, not default-sort or later-page proof.
  const second = html.replaceAll('/my/favorite/udate/1', '/my/favorite/udate/2'); const request = paging('favorites1:2');
  failure(parseFavoritesPageV1(second, `${origin}/my/favorite/udate/2`, request), request, 'malformed');
  assert.deepEqual(parseFavoriteStateV1(second, `${origin}/my/favorite/udate/2`, state()), { sourceId, requestId: state().requestId, bookId: state().bookId, accountId: null, observedPresent: null, recordId: null, complete: false });
  assert.equal(classifyPage(second, `${origin}/my/favorite/udate/2`, 'favorites'), 'malformed');
  for (const finalUrl of [`${origin}/my/favorite`, `${origin}/my/favorite/1`, `${url}?sort=udate`, `${url}#page`]) {
    failure(parseFavoritesPageV1(html, finalUrl, paging()), paging(), 'malformed');
    assert.equal(classifyPage(html, finalUrl, 'favorites'), 'malformed');
  }
  const invented = state('24680', 'invented-account');
  failure(parseFavoriteStateV1(html, url, invented), invented, 'malformed');
  for (const page of [html.replace(/<nav class="navbar">[\s\S]*?<\/nav>/, ''), html.replace('</nav>', '<a href="/login">登入</a></nav>')]) rejectedEmptyFavorites(page, 'missing or contradictory account proof');
  const homeHtml = html.replaceAll('/my/favorite/udate/1', '/list-21/1.html').replace('<body>', '<body><div class="offcanvas-wrapper">').replace('</body>', '</div></body>');
  failure(parseHomeV2(homeHtml, `${origin}/list-21/1.html`, home()), home(), 'malformed');
});

test('empty Favorites uses the protected source table, not a sort-handler or whole-DOM proof', async () => {
  const html = currentEmptyFavorites(await fixture('favorites')); const url = `${origin}/my/favorite/udate/1`;
  const expected = parseFavoritesPageV1(html, url, paging());
  for (const changed of [
    html.replace(/<select\b[\s\S]*?<\/select>/, ''),
    html.replace(/<script>[\s\S]*?<\/script>/, ''),
    html.replace('class="table"', 'class="table table-hover extra"'),
    html.replace('class="table-responsive mb-0"', 'class="extra table-responsive mb-0"'),
    html.replace('<div id="page-selection"></div>', ''),
    html.replace('<body>', '<body><section>').replace('</nav>', '</li></nav>'),
    html.replace('</head>', '<style>.navbar {margin:0}</style><script src="/favorites.js"></script></head>'),
    html.replace('</body>', '<script>const decoration = () => document.querySelector(".notifications.active"); refresh();</script></body>'),
  ]) {
    assert.deepEqual(parseFavoritesPageV1(changed, url, paging()), expected);
    assert.equal(parseFavoriteStateV1(changed, url, state()).observedPresent, false);
  }
  for (const changed of [html.replace('</tbody>', ''), html.replace('</table>', ''), html.replace('<tbody></tbody>', '')]) rejectedEmptyFavorites(changed, 'missing/truncated list owner');
  rejectedEmptyFavorites(html.replace(`${origin}/my/favorite/udate/1`, 'https://foreign.example/my/favorite/udate/1'), 'wrong source identity');
});

test('literal pager reads page/total/route without interpreting surrounding JavaScript', async () => {
  const html = staticFavorites(await fixture('favorites'), 1, 2); const request = paging(); const url = `${origin}/my/favorite/udate/1`;
  const expected = parseFavoritesPageV1(html, url, request);
  for (const changed of [
    withFavoriteSort(html, `${favoriteSortHandler}refresh();`),
    html.replace('<script>', '<script>const unrelated = () => /notification/.test("notice");'),
    html.replace('maxVisible:5', 'maxVisible:5,unknown:true'),
    html.replace('});</script>', "}).on('page',function(){});</script>"),
    html.replace('<script>', '<script nomodule>'),
    html.replace('</body>', '<script>const unrelated = `template ${1 + 1}`;</script></body>'),
    html.replace('<script>', '<script>' + ' '.repeat(32 * 1024)),
  ]) assert.deepEqual(parseFavoritesPageV1(changed, url, request), expected);
  assert.equal(JSON.stringify(expected).includes('bootpag'), false);
  for (const changed of [
    html.replace('page:1', 'page:2'), html.replace('page:1', 'page:01'),
    html.replace('total:2', 'total:0'), html.replace('total:2', 'total:2,total:2'),
    html.replace('total:2,', ''), html.replace('page:1,', ''),
    html.replace('total:2', "total:'2'"), html.replace('total:2', 'total:1+1'),
    html.replace('/my/favorite/udate/{{number}}', '/my/favorite/{{number}}'),
    html.replace('/my/favorite/udate/{{number}}', 'https://foreign.example/my/favorite/udate/{{number}}'),
    html.replace('/my/favorite/udate/{{number}}', '/my/favorite/udate/{{number}}?sort=udate'),
    html.replace('/my/favorite/udate/{{number}}', '/my/favorite/udate/{{number}}{{number}}'),
    html.replace("href:'/my/favorite/udate/{{number}}'", "href:'/my/favorite/udate/'+'{{number}}'"),
  ]) failure(parseFavoritesPageV1(changed, url, request), request, 'malformed');
  failure(parseFavoritesPageV1(html.replace('total:2', 'total:100000'), url, request), request, 'capped');
  failure(parseFavoritesPageV1(html.replace('</body>', ' '.repeat(2 * 1024 * 1024) + '</body>'), url, request), request, 'capped');
});

test('absent, quoted, commented and inert pager examples do not fabricate pagination', async () => {
  const html = staticFavorites(await fixture('favorites')); const request = paging(); const url = `${origin}/my/favorite/udate/1`;
  const script = /<script>[\s\S]*?<\/script>/.exec(html)[0];
  const literal = script.replace(/^<script>|<\/script>$/g, '');
  for (const changed of [
    html.replace(script, ''), html.replace('<script>', '<script type="application/json">'),
    html.replace('<script>', '<script src="/synthetic.js">'),
    html.replace(script, `<template>${script}</template>`), html.replace(script, `<!--${script}-->`),
    html.replace(script, `<script>const example=${JSON.stringify(literal)};</script>`),
    html.replace(script, `<script>/*${literal}*/</script>`),
  ]) failure(parseFavoritesPageV1(changed, url, request), request, 'incomplete');
  const empty = emptyFavorites(html);
  assert.deepEqual(parseFavoritesPageV1(empty, url, request).items, []);
  const continued = parseFavoritesPageV1(empty.replace('total:1', 'total:2'), url, request);
  assert.equal(continued.complete, false); assert.equal(continued.nextCursor, 'favorites1:2');
  failure(parseFavoritesPageV1(html.replace(/<nav class="navbar">[\s\S]*?<\/nav>/, ''), url, request), request, 'malformed');
  failure(parseFavoritesPageV1(html.replace('Controlled233<span>3104 EXP</span>', '登入').replace('/my/view', '/login'), url, request), request, 'login-required');
});

test('favorites skip bad rows, preserve real paging and never infer absence from omitted records', async () => {
  const html = await fixture('favorites'); const row = /<tbody>([\s\S]*?)<\/tbody>/.exec(html)[1];
  const valid = row.replaceAll('24680', '13579').replace('受控遠航', 'Valid second');
  const blank = row.replace('>受控遠航<', '> <');
  const bad = row.replace('/detail/24680.html', 'https://foreign.example/detail/24680.html');
  const mixed = html.replace(row, blank + valid + bad);
  const page = parseFavoritesPageV1(mixed, `${origin}/my/favorite/udate/1`, paging());
  assert.deepEqual(page.items.map((item) => item.summary.remoteBookId), ['13579']);
  assert.equal(page.nextCursor, 'favorites1:2'); assert.equal(page.complete, false);
  assert.equal(parseFavoriteStateV1(mixed, `${origin}/my/favorite/udate/1`, state('13579')).observedPresent, true);
  failure(parseFavoriteStateV1(mixed, `${origin}/my/favorite/udate/1`, state()), state(), 'incomplete');
  failure(parseFavoriteStateV1(lastFavorites(mixed), `${origin}/my/favorite/udate/1`, state()), state(), 'incomplete');
  failure(parseFavoriteStateV1(lastFavorites(mixed, 2), `${origin}/my/favorite/udate/2`, state()), state(), 'incomplete');
});

test('raw favorite authority and any rendered anchors must agree including the explicit server total', async () => {
  const fixtureHtml = await fixture('favorites'); const request = paging(); const url = `${origin}/my/favorite/udate/1`;
  const rendered = /<ul class="pagination">[\s\S]*?<\/ul>/.exec(fixtureHtml)[0];
  const both = staticFavorites(fixtureHtml, 1, 3).replace('</body>', rendered + '</body>');
  assert.equal(parseFavoritesPageV1(both, url, request).nextCursor, 'favorites1:2');
  failure(parseFavoritesPageV1(both.replace('total:3', 'total:1'), url, request), request, 'incomplete');
  const terminal = /<ul class="pagination">[\s\S]*?<\/ul>/.exec(lastFavorites(fixtureHtml))[0];
  failure(parseFavoritesPageV1(both.replace(rendered, terminal), url, request), request, 'malformed');
  assert.equal(parseFavoritesPageV1(both.replace('</ul>', '<li><a href="/my/favorite/udate/4">4</a></li></ul>'), url, request).nextCursor, 'favorites1:2');
  failure(parseFavoritesPageV1(both.replace('href="/my/favorite/udate/2"', 'href="/my/favorite/2"'), url, request), request, 'incomplete');
});

test('favorites never invent website records from book IDs, folder-like attributes or arbitrary script state', async () => {
  const html = (await fixture('favorites')).replace('class="product-info"', 'class="product-info" data-id="folder-7" data-favorite-id="not-evidenced"')
    .replace('</body>', '<script>var uid="invented-account";var favoriteId="fake";</script></body>');
  const request = paging(); const page = parseFavoritesPageV1(html, `${origin}/my/favorite/udate/1`, request);
  assert.equal(page.accountId, null);
  assert.equal(page.items[0].recordId, null);
  assert.equal(JSON.stringify(page).includes('invented-account'), false);
  assert.equal(JSON.stringify(page).includes('not-evidenced'), false);
});

test('favorites reject duplicate/no-progress pages, changed selectors and cross-origin pagination', async () => {
  const html = await fixture('favorites'); const request = paging();
  const row = /<tbody>([\s\S]*?)<\/tbody>/.exec(html)[1];
  failure(parseFavoritesPageV1(html.replace(row, row + row), `${origin}/my/favorite/udate/1`, request), request, 'malformed');
  const skipped = parseFavoritesPageV1(html.replace('product-title', 'changed-title').replace('/detail/24680.html', '/unknown/24680.html'), `${origin}/my/favorite/udate/1`, request);
  assert.deepEqual(skipped.items, []); assert.equal(skipped.nextCursor, 'favorites1:2');
  failure(parseFavoritesPageV1(html.replace('href="/my/favorite/udate/2"', 'href="https://foreign.example/my/favorite/udate/2"'), `${origin}/my/favorite/udate/1`, request), request, 'incomplete');
  failure(parseFavoritesPageV1(html.replace('href="/my/favorite/udate/2"', 'href="/my/favorite/udate/1"'), `${origin}/my/favorite/udate/1`, request), request, 'malformed');
  const next = paging('favorites1:2');
  failure(parseFavoritesPageV1(html, `${origin}/my/favorite/udate/1`, next), next, 'malformed');
});

test('credential-bound state accepts positive membership on any current page and limits absence to a complete index', async () => {
  const html = await fixture('favorites'); const url = `${origin}/my/favorite/udate/1`;
  for (const page of [lastFavorites(html), staticFavorites(html)]) {
    for (const [bookId, observedPresent] of [['24680', true], ['999', false]]) {
      const request = state(bookId);
      assert.deepEqual(parseFavoriteStateV1(page, url, request), { sourceId, requestId: request.requestId, bookId, accountId: null, observedPresent, recordId: null, complete: true });
    }
  }
  assert.equal(parseFavoriteStateV1(emptyFavorites(staticFavorites(html)), url, state()).observedPresent, false);
  for (const [page, number] of [[html, 1], [staticFavorites(html, 1, 3), 1], [staticFavorites(html, 3, 3), 3]]) {
    const request = state(); const finalUrl = `${origin}/my/favorite/udate/${number}`;
    assert.deepEqual(parseFavoriteStateV1(page, finalUrl, request), { sourceId, requestId: request.requestId, bookId: request.bookId, accountId: null, observedPresent: true, recordId: null, complete: true });
    const absent = state('999');
    assert.deepEqual(parseFavoriteStateV1(page, finalUrl, absent), { sourceId, requestId: absent.requestId, bookId: absent.bookId, accountId: null, observedPresent: null, recordId: null, complete: false });
  }
  const withoutPager = html.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '');
  assert.equal(parseFavoriteStateV1(withoutPager, url, state()).observedPresent, true);
  const invented = state('24680', 'not-a-proved-site-id');
  failure(parseFavoriteStateV1(staticFavorites(html), url, invented), invented, 'malformed');
  for (const accountId of [undefined, '', 2468, {}, 'a'.repeat(1025)]) {
    const request = { ...state(), accountId };
    failure(parseFavoriteStateV1(staticFavorites(html), url, request), request, 'invalid-input');
  }
  failure(parseFavoriteStateV1(staticFavorites(html).replace(/<nav class="navbar">[\s\S]*?<\/nav>/, ''), url, state()), state(), 'malformed');
  failure(parseFavoriteStateV1(staticFavorites(html).replace('</nav>', '<a href="/login">登入</a></nav>'), url, state()), state(), 'malformed');
  failure(parseFavoriteStateV1(staticFavorites(html).replaceAll('/my/favorite/udate/', '/my/favorite/'), `${origin}/my/favorite/1`, state()), state(), 'malformed');
  assert.equal(source.toggleFavorite, undefined);
  assert.equal(source.buildFavoriteMutationRequest, undefined);
  assert.equal(source.getAuthToken, undefined);
});

test('all projection failures echo the original source/request identity and preserve classified remediation', async () => {
  const cases = [
    ['<html><body><form id="login"><input type="password"></form></body></html>', 'login-required'],
    ['<html><body><div class="cf-chl-challenge">Verify</div></body></html>', 'verification-required'],
    ['<html><body>session expired</body></html>', 'session-expired'],
    ['<html><body>too many requests</body></html>', 'rate-limited'],
    ['<html><body>Access denied</body></html>', 'access-denied'],
    ['<html><body>Method not allowed</body></html>', 'method-rejected'],
    ['<html><body>Service unavailable</body></html>', 'server-unavailable'],
    ['<html><body>維護中</body></html>', 'maintenance'],
    ['', 'empty-content'], ['<html><body>truncated', 'malformed'],
    ['<html><body>Unknown changed body</body></html>', 'malformed'],
  ];
  for (const [html, code] of cases) {
    const browse = home(); const read = paging(); const status = account(); const proof = state();
    failure(parseHomeV2(html, `${origin}/list-21/1.html`, browse), browse, code);
    failure(parseAccountV1(html, `${origin}/my/view`, status), status, code);
    failure(parseReadHistoryPageV1(html, `${origin}/my/view`, read), read, code);
    failure(parseFavoritesPageV1(html, `${origin}/my/favorite/udate/1`, read), read, code);
    failure(parseFavoriteStateV1(html, `${origin}/my/favorite/udate/1`, proof), proof, code);
  }
});

test('reading permission denial preserves access-denied rather than unsupported content', () => {
  for (const message of ['禁止访问', '權限不足', 'Permission denied']) {
    const html = `<html><body>${message}</body></html>`;
    for (const operation of ['detail', 'directory', 'update-check']) {
      assert.equal(classifyPage(html, `${origin}/detail/24680.html`, operation, '24680'), 'access-denied');
    }
    assert.throws(() => source.parseDetail(html, '24680'), /ACCESS_DENIED/);
    assert.throws(() => parseDirectory(html, '24680'), /ACCESS_DENIED/);
  }
});

test('directory completeness separates admitted native and dynamic Wenku members from skipped external links', () => {
  const dynamic = 'https://wenku8.cc/modules/article/reader.php?aid=1&cid=2';
  const page = (links) => `<html><body><div id="chapterList">${links}</div></body></html>`;
  const supported = '<a href="/forum/24680/91.html">原生章</a>' +
    '<a href="http://wenku8.cc/modules/article/reader.php?cid=2&amp;aid=1">文库章</a>';
  const expectedIds = ['91', `wenku8:${encodeURIComponent(dynamic)}`];
  const clean = parseDirectory(page(supported), '24680');
  assert.equal(clean.complete, true);
  assert.deepEqual(clean.chapters.map(({ chapterId }) => chapterId), expectedIds);
  const unsupported = '<a href="https://docs.google.com/document/d/synthetic/edit">未导入章</a>';
  const mixed = parseDirectory(page(supported + unsupported), '24680');
  assert.equal(mixed.complete, false);
  assert.deepEqual(mixed.chapters, clean.chapters);
  assert.equal(classifyPage(page(supported + unsupported), `${origin}/detail/24680.html`, 'directory', '24680'), 'ok');
  assert.throws(() => parseDirectory(page(unsupported), '24680'), /CONTENT_UNSUPPORTED/);
  assert.equal(classifyPage(page(unsupported), `${origin}/detail/24680.html`, 'directory', '24680'), 'unsupported');
});

test('closed requests reject cross-source calls, unknown fields, invalid selections and identity controls', async () => {
  const homeHtml = await fixture('home'); const historyHtml = await fixture('history'); const favoritesHtml = await fixture('favorites');
  for (const fields of [{ sourceId: 'org.tsuyomi.yamibo' }, { requestId: 'bad\nrequest' }, { schemaVersion: '2' }, { selectedFilters: { unknown: '1' } }, { selectedFilters: { sort: '9' } }, { extra: true }]) {
    const request = { ...home(), ...fields };
    failure(buildHomeRequestV2(request), request, 'invalid-input');
    failure(parseHomeV2(homeHtml, `${origin}/list-21/1.html`, request), request, 'invalid-input');
  }
  const other = { ...paging(), sourceId: 'org.tsuyomi.yamibo' };
  failure(parseReadHistoryPageV1(historyHtml, `${origin}/my/view`, other), other, 'invalid-input');
  failure(parseFavoritesPageV1(favoritesHtml, `${origin}/my/favorite/udate/1`, other), other, 'invalid-input');
  const invalidState = { ...state(), bookId: 24680 };
  failure(parseFavoriteStateV1(favoritesHtml, `${origin}/my/favorite/udate/1`, invalidState), invalidState, 'invalid-input');
});

test('projection URLs stay declared-origin HTTPS and reject credentials, fragments and escaped routes', async () => {
  const html = await fixture('home'); const request = home(); const url = `${origin}/list-21/1.html`;
  for (const finalUrl of ['http://www.esjzone.one/list-21/1.html', 'https://www.esjzone.one.evil.example/list-21/1.html', 'https://user@www.esjzone.one/list-21/1.html', `${url}#fragment`, `${origin}/list-21/../list-21/1.html`, `${origin}/list-21/%31.html`]) {
    failure(parseHomeV2(html, finalUrl, request), request, 'malformed');
  }
  const isolated = parseHomeV2(html.replace('/detail/24680.html', 'https://foreign.example/detail/24680.html'), url, request);
  assert.deepEqual(isolated.sections[0].items, parseHomeV2(html, url, request).sections[0].items.slice(1));
  assert.equal(isolated.nextCursor, 'home2:2:1:all:2'); assert.equal(isolated.complete, false);
});

test('projection pages stop at the shared 100-book cap rather than truncating to a fabricated complete list', async () => {
  const html = await fixture('home'); const request = home();
  const cards = Array.from({ length: 101 }, (_, index) => `<div class="product-card"><h5 class="card-title"><a href="/detail/${10000 + index}.html">受控${index}</a></h5></div>`).join('');
  const capped = html.replace(/<div class="row"><div class="row">[\s\S]*?<\/div><\/div>/, cards);
  failure(parseHomeV2(capped, `${origin}/list-21/1.html`, request), request, 'capped');
});

test('favorites retain the pinned card fallback without inventing a table or author', async () => {
  const navbar = /<nav class="navbar">[\s\S]*?<\/nav>/.exec(await fixture('account'))[0];
  const html = (await fixture('home')).replace('<body>', `<body>${navbar}`)
    .replaceAll('/list-21/1.html', '/my/favorite/udate/1')
    .replaceAll('/list-21/2.html', '/my/favorite/udate/2');
  const request = paging(); const page = parseFavoritesPageV1(html, `${origin}/my/favorite/udate/1`, request);
  assert.deepEqual(page.items.map((item) => item.summary.remoteBookId), ['24680', '13579']);
  assert.equal(page.items[1].summary.author, null);
  assert.equal(page.complete, false);
  assert.equal(page.accountId, null);
  for (const changed of [
    html.replace('作者：受控作者', `作者：${'名'.repeat(257)}`),
    html.replace(/<img\b[^>]*>/, '<img src="https://img.example/cover\u0080.jpg">'),
  ]) {
    const retained = parseFavoritesPageV1(changed, `${origin}/my/favorite/udate/1`, request);
    assert.deepEqual(retained.items.map(({ summary }) => summary.remoteBookId), ['24680', '13579']);
    assert.equal(retained.nextCursor, page.nextCursor);
    assert.equal(parseFavoriteStateV1(changed, `${origin}/my/favorite/udate/1`, state()).observedPresent, true);
    const absent = state('98765');
    const partialProof = parseFavoriteStateV1(changed, `${origin}/my/favorite/udate/1`, absent);
    assert.equal(partialProof.observedPresent, null); assert.equal(partialProof.complete, false);
    const terminal = staticFavorites(changed);
    const terminalPage = parseFavoritesPageV1(terminal, `${origin}/my/favorite/udate/1`, request);
    assert.equal(terminalPage.nextCursor, null); assert.equal(terminalPage.complete, true);
    const proof = parseFavoriteStateV1(terminal, `${origin}/my/favorite/udate/1`, absent);
    assert.equal(proof.observedPresent, false); assert.equal(proof.complete, true);
  }
  const omitted = html.replace('/detail/24680.html', '/unknown/24680.html');
  const partial = parseFavoritesPageV1(omitted, `${origin}/my/favorite/udate/1`, request);
  assert.deepEqual(partial.items, page.items.slice(1)); assert.equal(partial.nextCursor, page.nextCursor);
  failure(parseFavoriteStateV1(omitted, `${origin}/my/favorite/udate/1`, state()), state(), 'incomplete');
  const present = state('13579');
  assert.equal(parseFavoriteStateV1(omitted, `${origin}/my/favorite/udate/1`, present).observedPresent, true);
});

test('protected lists require recognized same-page account metadata, not a protected URL alone', async () => {
  const historyHtml = await fixture('history'); const favoritesHtml = await fixture('favorites'); const request = paging();
  const removeAccount = (html) => html.replace(/<nav class="navbar">[\s\S]*?<\/nav>/, '');
  failure(parseReadHistoryPageV1(removeAccount(historyHtml), `${origin}/my/view`, request), request, 'malformed');
  failure(parseFavoritesPageV1(removeAccount(favoritesHtml), `${origin}/my/favorite/udate/1`, request), request, 'malformed');
  const loggedOut = favoritesHtml.replace(/<nav class="navbar">[\s\S]*?<\/nav>/, '<nav class="navbar"><a href="/login">登入</a></nav>');
  failure(parseFavoritesPageV1(loggedOut, `${origin}/my/favorite/udate/1`, request), request, 'login-required');
});

test('favorites reject contradictory empty/data rows and physically truncated list tables', async () => {
  const html = await fixture('favorites'); const request = paging();
  for (const changed of [html.replace('<tbody>', '<tbody><tr><td>沒有收藏</td></tr>'), html.replace('</table>', ''), html.replace('</tbody>', '')]) {
    failure(parseFavoritesPageV1(changed, `${origin}/my/favorite/udate/1`, request), request, 'malformed');
  }
});

test('normalized metadata over 256 KiB is a capped failure rather than an invalid success envelope', async () => {
  const html = await fixture('home'); const request = home();
  const cards = Array.from({ length: 100 }, (_, index) => `<div class="product-card"><img src="${origin}/assets/${'x'.repeat(2800)}${index}.jpg"><h5 class="card-title"><a href="/detail/${10000 + index}.html">受控${index}</a></h5></div>`).join('');
  const capped = html.replace(/<div class="row"><div class="row">[\s\S]*?<\/div><\/div>/, cards);
  failure(parseHomeV2(capped, `${origin}/list-21/1.html`, request), request, 'capped');
});

test('card-fallback empty favorites succeed with zero-total bootpag or empty text plus pager and report incomplete without a pager', async () => {
  const navbar = /<nav class="navbar">[\s\S]*?<\/nav>/.exec(await fixture('account'))[0];
  const base = (await fixture('home')).replace('<body>', `<body>${navbar}`)
    .replaceAll('/list-21/1.html', '/my/favorite/udate/1')
    .replaceAll('/list-21/2.html', '/my/favorite/udate/2')
    .replace(/<div class="row"><div class="row">[\s\S]*?<\/div><\/div>/, '<div class="row"></div>');
  const url = `${origin}/my/favorite/udate/1`;
  const request = paging();
  const zeroBootpag = staticFavorites(base, 1, 0);
  assert.equal(classifyPage(zeroBootpag, url, 'favorites'), 'ok');
  const parsedBootpag = parseFavoritesPageV1(zeroBootpag, url, request);
  assert.deepEqual([parsedBootpag.items, parsedBootpag.complete, parsedBootpag.nextCursor], [[], true, null]);
  const textWithTerminalPager = base
    .replace('<div class="row"></div>', '<div class="row"><p>沒有收藏</p></div>')
    .replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '<ul class="pagination"><li class="active"><a href="/my/favorite/udate/1">1</a></li><li class="disabled"><span>下一頁</span></li><li><a href="/my/favorite/udate/1">最後一頁</a></li></ul>');
  assert.equal(classifyPage(textWithTerminalPager, url, 'favorites'), 'ok');
  const parsedText = parseFavoritesPageV1(textWithTerminalPager, url, request);
  assert.deepEqual([parsedText.items, parsedText.complete, parsedText.nextCursor], [[], true, null]);
  const textWithoutPager = textWithTerminalPager.replace(/<ul class="pagination">[\s\S]*?<\/ul>/, '');
  failure(parseFavoritesPageV1(textWithoutPager, url, request), request, 'incomplete');
});
