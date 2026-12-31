// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as yamibo from '../dist/modules/yamibo/index.mjs';

const fixture = (page) => readFile(new URL(`./fixtures/yamibo-page-${page}.json`, import.meta.url), 'utf8');
const tid = '86420';
const origin = 'https://bbs.yamibo.com';
const contentId = (page) => `thread-${tid}-page-${page}`;
const pageUrl = (page) => `${origin}/api/mobile/index.php?module=viewthread&version=1&tid=${tid}&page=${page}`;
const mutate = (response, change) => { const value = JSON.parse(response); change(value.Variables); return JSON.stringify(value); };
const paragraphs = (post) => post.blocks.filter((block) => block.kind === 'paragraph').map((block) => block.text);

test('empty active nox verification shell requires controlled verification, not malformed API retry', () => {
  const shell = '<html><head><script>window.__noxImd=1;</script><script src="/static/wb/2.1/nox_20260413.js"></script><script src="/static/wb/2.0/gangplank_20251103.js"></script></head><body></body></html>';
  assert.equal(yamibo.classifyPage(shell, pageUrl(1), 'detail', tid), 'verification-required');
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'verification', remoteBookId: tid, threadId: tid, ownerId: '2468', ownerPage: 1 };
  assert.equal(yamibo.parseForumBoundaryV1(shell, `${pageUrl(1)}&authorid=2468`, request).code, 'verification-required');
  assert.notEqual(yamibo.classifyPage(shell.replace('<body></body>', '<body><p>Ordinary page content</p></body>'), pageUrl(1), 'detail', tid), 'verification-required');
  for (const value of ['1.9', '1e9', '1+expression', '10', '0']) {
    const unknown = shell.replace('window.__noxImd=1;', `window.__noxImd=${value};`);
    assert.equal(yamibo.classifyPage(unknown, pageUrl(1), 'detail', tid), 'malformed');
    assert.equal(yamibo.parseForumBoundaryV1(unknown, `${pageUrl(1)}&authorid=2468`, request).code, 'malformed');
  }
  for (const missing of ['nox_20260413.js', 'gangplank_20251103.js']) {
    assert.equal(yamibo.classifyPage(shell.replace(missing, 'unknown.js'), pageUrl(1), 'detail', tid), 'malformed');
  }
  assert.equal(yamibo.classifyPage(shell.replace('</html>', ''), pageUrl(1), 'detail', tid), 'malformed');
  assert.equal(yamibo.classifyPage(shell.replace('=1;', ' = 1 '), pageUrl(1), 'detail', tid), 'verification-required');
  assert.equal(yamibo.classifyPage(shell.replace('=1;</script>', ' = 1 </SCRIPT>'), pageUrl(1), 'detail', tid), 'verification-required');
});

test('renewal classification distinguishes incomplete list evidence, guests and wrong operations', () => {
  const homeUrl = `${origin}/api/mobile/index.php?module=forumdisplay&version=4&fid=49&page=1`;
  const favoritesUrl = `${origin}/api/mobile/index.php?module=myfavthread&version=1&page=1`;
  const guestList = JSON.stringify({ Version: '1', Variables: { member_uid: '0', forum_threadlist: [] } });
  assert.equal(yamibo.classifyPage(guestList, homeUrl, 'home'), 'malformed');
  assert.equal(yamibo.classifyPage(guestList, favoritesUrl, 'favorites'), 'session-required');
  assert.equal(yamibo.classifyPage(guestList, favoritesUrl, 'history'), 'malformed');
  assert.equal(yamibo.classifyPage(guestList, favoritesUrl, 'account'), 'malformed');
  // A list body never proves a different operation, module version or thread read.
  assert.equal(yamibo.classifyPage(guestList, homeUrl, 'favorites'), 'malformed');
  assert.equal(yamibo.classifyPage(guestList, favoritesUrl, 'home'), 'malformed');
  assert.equal(yamibo.classifyPage(guestList, homeUrl.replace('version=4', 'version=1'), 'home'), 'malformed');
  assert.equal(yamibo.classifyPage(guestList, homeUrl, 'detail', tid), 'malformed');
  const message = (messageval) => JSON.stringify({ Version: '1', Variables: {}, Message: { messageval, messagestr: '' } });
  assert.equal(yamibo.classifyPage(message('verification-required'), homeUrl, 'home'), 'verification-required');
  assert.equal(yamibo.classifyPage(message('login-required'), favoritesUrl, 'favorites'), 'session-required');
  assert.equal(yamibo.classifyPage(message('viewperm_login_nopermission//1'), homeUrl, 'home'), 'session-required');
  assert.equal(yamibo.classifyPage(message('unknown_native_failure'), homeUrl, 'home'), 'malformed');
  assert.equal(yamibo.classifyPage('{"Variables":', homeUrl, 'home'), 'malformed');
});

test('account renewal classifies the exact signed account.read route and preserves mapped failures', async () => {
  const policy = JSON.parse(await readFile(new URL('../src/yamibo/assets/source-policy-v1.json', import.meta.url), 'utf8'));
  const rule = policy.account.read;
  const accountUrl = `${rule.origin}/${rule.path.map((part) => part.value).join('/')}?${new URLSearchParams(rule.query.map(({ name, value }) => [name, value.value]))}`;
  const envelope = JSON.stringify({ Version: '1', Charset: 'UTF-8', Variables: { member_uid: '2468', member_username: 'Fixture account' } });
  assert.equal(yamibo.classifyPage(envelope, accountUrl, 'account'), 'ok');
  for (const [messageval, expected] of [['login-required', 'session-required'], ['session-expired', 'session-required'], ['verification-required', 'verification-required'], ['rate-limited', 'rate-limited'], ['method-rejected', 'method-rejected'], ['access-denied', 'access-denied'], ['maintenance', 'maintenance'], ['server-unavailable', 'server-unavailable'], ['unknown_native_failure', 'malformed']]) {
    const failure = JSON.stringify({ Version: '1', Variables: {}, Message: { messageval, messagestr: '' } });
    assert.equal(yamibo.classifyPage(failure, accountUrl, 'account'), expected);
  }
  for (const wrong of [
    accountUrl.replace('version=1', 'version=4'), accountUrl.replace('&version=1', ''),
    accountUrl.replace('module=profile&version=1', 'version=1&module=profile'),
    accountUrl.replace('module=profile', 'module=pro%66ile'), `${accountUrl}&`,
    `${origin}/api/mobile/index.php?module=forumdisplay&version=1&fid=49&page=1`,
    ...['uid=2468', 'username=Fixture', 'page=1', 'module=profile', 'version=1', 'filter=typeid&typeid=7'].map((query) => `${accountUrl}&${query}`),
  ]) {
    assert.equal(yamibo.classifyPage(envelope, wrong, 'account'), 'malformed');
  }
  for (const operation of ['home', 'favorites', 'history', 'detail', 'directory', 'chapter', 'generic']) {
    assert.equal(yamibo.classifyPage(envelope, accountUrl, operation), 'malformed');
  }
  const guest = JSON.stringify({ Variables: { member_uid: '0', member_username: '' } });
  assert.equal(yamibo.classifyPage(guest, accountUrl, 'account'), 'session-required');
  assert.equal(yamibo.classifyPage('{"Variables":', accountUrl, 'account'), 'malformed');
  assert.equal(yamibo.classifyPage(JSON.stringify({ Variables: { member_username: 'x'.repeat(262144) } }), accountUrl, 'account'), 'malformed');
});

test('detail binds API thread and UID identity and chooses a real original-post image', async () => {
  const response = await fixture(1);
  const network = yamibo.buildDetailRequest(tid);
  assert.equal(network.url, `${origin}/api/mobile/index.php`);
  assert.deepEqual(Object.fromEntries(network.query.map(({ name, value }) => [name, value])), { module: 'viewthread', version: '1', tid, page: '1' });
  assert.equal(network.method, 'GET');
  assert.equal(network.headers.Accept, 'application/json');
  assert.equal(yamibo.classifyPage(response, pageUrl(1), 'detail', tid), 'ok');
  const detail = yamibo.parseDetail(response, tid);
  assert.equal(detail.summary.remoteBookId, tid);
  assert.equal(detail.summary.title, 'Synthetic physical thread');
  assert.deepEqual(detail.summary.authorReference, { sourceId: 'org.tsuyomi.yamibo', id: '2468', name: 'Fixture owner' });
  assert.equal(detail.summary.canonicalUrl, `${origin}/thread-${tid}-1-1.html`);
  assert.equal(detail.summary.coverUrl, `${origin}/data/attachment/forum/cover.png`);
  assert(detail.description.includes('Controlled introduction & first paragraph.'));
  assert(!detail.description.includes('Signature decoration'));
  assert.deepEqual(detail.tags, ['原创']);
  assert.equal(detail.directoryAvailable, true);
  assert.equal(yamibo.getSearchDescriptorV1().directoryAvailable, true);
  assert.equal(detail.status, null);
});

test('Detail merges only standalone first-owner declarations with title tags in stable order', async () => {
  const response = mutate(await fixture(1), (v) => {
    v.thread.subject = '[原创]【慢热】《受控作品》';
    v.postlist[0].message = '<p>Story prose mentions Tags: incidental words, not metadata.</p>' +
      '<p><b>Tags</b>： 原创, 校园，慢热、重逢; 日常；校园</p>' +
      '<div>Tag: 单数<br>标签：友情、校园</div>' +
      '<pre>Before the declaration.\n標籤: 成长、重逢\nAfter the declaration.</pre>' +
      '<p>Tags: 相遇&#10;Not part of the declaration.</p>' +
      '<blockquote><p>Tags: quoted</p></blockquote><div class="quote"><p>标签：nested quote</p></div>' +
      '<div class="reply_wrap"><p>Tags: reply wrapper</p></div>' +
      '<div class="signature"><p>Tags: signature</p></div><div id="signature-9001">标签：signature ID</div>' +
      '<script>Tags: script</script><style>Tags: style</style><noscript>Tags: noscript</noscript>' +
      '<p>These 标签：words are ordinary prose.</p><p>Tags</p><p>not a declared value</p>';
    v.postlist[1].message = '<p>Tags: reader reply</p>';
    v.postlist[2].message = '<p>Tags: later owner post</p>';
    // Native structured tags are not producer evidence or an admitted profile field.
    v.postlist[0].tags = ['unadmitted native tags'];
  });
  const detail = yamibo.parseDetail(response, tid);
  assert.equal(detail.summary.title, '《受控作品》');
  assert.deepEqual(detail.tags, ['原创', '慢热', '校园', '重逢', '日常', '单数', '友情', '成长', '相遇']);
  assert.equal(detail.summary.remoteBookId, tid);
  assert.deepEqual(detail.summary.authorReference, { sourceId: 'org.tsuyomi.yamibo', id: '2468', name: 'Fixture owner' });
  const floorless = mutate(response, (v) => { delete v.postlist[0].number; });
  assert.deepEqual(yamibo.parseDetail(floorless, tid).tags, detail.tags);
  const noOriginal = mutate(response, (v) => { v.postlist.shift(); });
  assert.deepEqual(yamibo.parseDetail(noOriginal, tid).tags, ['原创', '慢热']);
});

test('ordinary chapters preserve owner reply IDs and quotes but omit signature decorations', async () => {
  const page = await fixture(2);
  for (const id of ['reply_wrap', 'reply_content']) {
    const response = mutate(page, (v) => {
      v.postlist[0].message = `<div id="${id}"><a href="#pid9002">引用</a></div>答复<div id="sign">签名</div>`;
    });
    for (const parse of [yamibo.parseChapter, yamibo.parseChapterV2]) {
      const post = parse(response, tid, contentId(2), '').blocks[0];
      assert.equal(post.replyToPostId, '9002');
      assert.deepEqual(post.blocks.map(({ kind, text }) => [kind, text]), [['quote', '引用'], ['paragraph', '答复']]);
    }
  }
});

test('ordinary owner replies distinguish query PIDs and exact anchors from fragment prose', async () => {
  const page = await fixture(2);
  for (const [href, expected] of [
    ['/forum.php?mod=viewthread&tid=86420&page=2&pid=9005', '9005'],
    ['/forum.php?mod=viewthread&tid=86420&pid=9005#notes', '9005'],
    ['/thread-86420-2-1.html#pid9005', '9005'],
    ['/thread-86420-2-1.html#notes?pid=9005', null],
  ]) {
    const response = mutate(page, (v) => {
      v.postlist[2].message = `<a id="reply_content" href="${href}">引用</a>答复`;
    });
    for (const parse of [yamibo.parseChapter, yamibo.parseChapterV2]) {
      const owner = parse(response, tid, contentId(2), '').blocks.find((post) => post.postId === '9006');
      assert.deepEqual(owner.blocks.map(({ kind, text }) => [kind, text]), [['quote', '引用'], ['paragraph', '答复']]);
      assert.equal(owner.replyToPostId, parse === yamibo.parseChapterV2 && expected === null ? undefined : expected, href);
    }
  }
});

test('self-marked reply images stay inline once and cannot become the cover via loose attachments', async () => {
  const response = mutate(await fixture(1), (v) => {
    const original = v.postlist[0];
    const image = '<img id="reply_content" src="/data/attachment/forum/quoted.png" width="900" height="700">';
    original.message = `${image}答复${image}`;
    original.attachments = { 41: { aid: '41', pid: original.pid, tid, isimage: '1', url: `${origin}/data/attachment/forum/`, attachment: 'quoted.png' } };
  });
  const post = yamibo.parseChapter(response, tid, contentId(1), '').blocks[0];
  assert.deepEqual(post.blocks.map((block) => block.url ?? block.text), [
    `${origin}/data/attachment/forum/quoted.png`, '答复',
  ]);
  assert.equal(yamibo.parseDetail(response, tid).summary.coverUrl, null);
});

test('shared post bodies skip comments and quoted-attribute signatures without reviving inert attachments', async () => {
  const response = mutate(await fixture(1), (v) => {
    const original = v.postlist[0];
    original.message = '<p>Tags: valid</p><!-- <p>Tags: forged</p>[attachimg]41[/attachimg] -->' +
      '<div title=">" class="signature"><p>Tags: signature-only</p>[attachimg]42[/attachimg]' +
      '<span title="<div>">Signature text.</span><!-- <div> -->' +
      '<script>const hidden = "</div>";</script><p>Tags: still-signature</p></div>' +
      '<div title=\'>\' class="quote"><p>Tags: quoted-only</p>[attachimg]43[/attachimg]</div>' +
      '<p title=" class=\'signature\' >">Tags: visible</p>[attachimg]44[/attachimg]';
    original.attachments = Object.fromEntries([41, 42, 43, 44].map((id) => [String(id), { aid: String(id), pid: original.pid, tid, isimage: '1', url: `${origin}/data/attachment/forum/`, attachment: `controlled-${id}.png` }]));
  });
  const detail = yamibo.parseDetail(response, tid);
  assert.deepEqual(detail.tags, ['原创', 'valid', 'visible']);
  assert.equal(detail.summary.coverUrl, `${origin}/data/attachment/forum/controlled-44.png`);
  assert.deepEqual(yamibo.parseDetailV2(response, tid).summary.cover, { url: `${origin}/data/attachment/forum/controlled-44.png`, purpose: 'public' });
  assert(!/forged|signature-only|still-signature|quoted-only/.test(detail.description));
  const first = yamibo.parseChapter(response, tid, contentId(1), '').blocks[0];
  assert.deepEqual(paragraphs(first), ['Tags: valid', 'Tags: visible']);
  assert(first.blocks.some((block) => block.kind === 'quote' && block.text === 'Tags: quoted-only'));
  assert.deepEqual(first.blocks.filter((block) => block.kind === 'image').map((block) => block.url), [43, 44].map((id) => `${origin}/data/attachment/forum/controlled-${id}.png`));
  const firstV2 = yamibo.parseChapterV2(response, tid, contentId(1), '').blocks[0];
  assert.deepEqual(firstV2.blocks.filter((block) => block.kind === 'image').map((block) => block.resource), [43, 44].map((id) => ({ url: `${origin}/data/attachment/forum/controlled-${id}.png`, purpose: 'public' })));
  const unterminated = mutate(response, (v) => { v.postlist[0].message = '<p>Tags: valid</p><!-- <p>Tags: forged</p>'; delete v.postlist[0].attachments; });
  assert.deepEqual(yamibo.parseDetail(unterminated, tid).tags, ['原创', 'valid']);
  for (const [tag, content] of [['script', 'const marker = "<!--";'], ['style', '/* <!-- */']]) {
    const rawText = mutate(response, (v) => { v.postlist[0].message = `<${tag}>${content}</${tag}><p>Tags: valid</p>`; delete v.postlist[0].attachments; });
    assert.deepEqual(yamibo.parseDetail(rawText, tid).tags, ['原创', 'valid']);
    assert.deepEqual(paragraphs(yamibo.parseChapter(rawText, tid, contentId(1), '').blocks[0]), ['Tags: valid']);
    const missingClose = mutate(rawText, (v) => { v.postlist[0].message = v.postlist[0].message.replace(`</${tag}>`, ''); });
    assert.throws(() => yamibo.parseDetail(missingClose, tid), /MALFORMED_SOURCE_RESPONSE/);
    assert.throws(() => yamibo.parseChapter(missingClose, tid, contentId(1), ''), /MALFORMED_SOURCE_RESPONSE/);
  }
});

test('Detail preserves declared values and bounds the merged DTO without losing title-tag priority', async () => {
  const response = mutate(await fixture(1), (v) => {
    v.postlist[0].message = `<p>Tags: 原创, ${'x'.repeat(65)}, ${'界'.repeat(64)}, ,</p>` +
      `<p>标签：${Array.from({ length: 130 }, (_, i) => `tag-${i}`).join('、')}</p>`;
  });
  const tags = yamibo.parseDetail(response, tid).tags;
  assert.deepEqual(tags, ['原创', 'x'.repeat(65), '界'.repeat(64), ...Array.from({ length: 125 }, (_, i) => `tag-${i}`)]);
  assert.equal(tags.length, 128);
});

test('title metadata beyond the tag DTO capacity stays visible instead of disappearing', async () => {
  const title = `${Array.from({ length: 128 }, (_, i) => `[tag-${i}]`).join('')}《受控作品》[完结]`;
  const response = mutate(await fixture(1), (v) => { v.thread.subject = title; });
  const detail = yamibo.parseDetail(response, tid);
  assert.equal(detail.summary.title, '《受控作品》[完结]');
  assert.deepEqual(detail.tags, Array.from({ length: 128 }, (_, i) => `tag-${i}`));
});

test('Body and end scans agree on complete element names and skip unrelated attribute markup', async () => {
  const response = mutate(await fixture(1), (v) => {
    const fake = '<a href="#pid9002">Forged</a>';
    v.postlist[0].message = `<p title='><blockquote>${fake}</blockquote><div class="signature">Forged</div>'>Before</p>` +
      `<div-widget class="signature">Hidden${fake}</div-widget><p>After</p>` +
      `<x:quote class="quote"><span title='${fake}'>Quoted</span></x:quote>` +
      `<span title='><img src="/forged.png">${fake}`;
  });
  assert.equal(yamibo.classifyPage(response, pageUrl(1), 'chapter', tid, contentId(1)), 'ok');
  const detail = yamibo.parseDetail(response, tid);
  assert.equal(detail.description, 'Before After'); assert.equal(detail.summary.coverUrl, null);
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'markup', remoteBookId: tid, threadId: tid,
    target: { kind: 'physicalPage', page: 1 }, resolvedPhysicalPage: null };
  const page = yamibo.parseForumPageV3(response, pageUrl(1), request);
  assert.deepEqual(page.candidates, []);
  assert.deepEqual(page.postPresentation[0].signature.map((block) => block.text), ['HiddenForged']);
  for (const doc of [page.document, yamibo.parseChapterV2(response, tid, contentId(1), '')]) {
    const first = doc.blocks[0];
    assert.equal(first.replyToPostId ?? null, null);
    assert.deepEqual(first.blocks.map((b) => [b.kind, b.text]), [['paragraph', 'Before'], ['paragraph', 'After'], ['quote', 'Quoted']]);
  }
});

test('Owner directory keeps real neighboring links and literal labels around inert or incomplete markup', async () => {
  const response = mutate(await fixture(1), (v) => {
    const fake = '<a href="#pid9004">Forged</a>';
    v.postlist[0].message = '<a title="1 > 0" href="#pid9003">Before</a>' +
      `<div title='>' class='signature'>${fake}</div><span title='>' id='quote-1'>${fake}</span>` +
      `<script>const marker = "<!--";</script><!-- ${fake} --><span title='${fake}'></span>` +
      '<a href="#pid9006">Unclosed<a href="#pid9004" title="a > b">2 < 3 > 1 &amp; &lt;quote&gt;</a>' +
      '<a href="#pid9005">After</a><!-- <div class="quote"><a href="#pid9006">Hidden</a>';
  });
  assert.deepEqual(yamibo.parseDirectory(response, tid, 'forumCatalogue').chapters.map(({ chapterId, title }) => [chapterId, title]),
    [['candidate-9003', 'Before'], ['candidate-9004', '2 < 3 > 1 & <quote>'], ['candidate-9005', 'After']]);
  for (const tail of ['<!-- <a href="#pid9004">Hidden</a> -->', `<span title='<a href="#pid9004">Inside unfinished attribute</a>`]) {
    const noLinks = mutate(response, (v) => { v.postlist[0].message = '<p>Intro</p>' + tail; });
    assert.deepEqual(yamibo.parseDirectory(noLinks, tid, 'forumCatalogue'), yamibo.parseDirectory(noLinks, tid));
  }
});

test('ordinary directory retains physical pages independently of opt-in author catalogue projection', async () => {
  const response = await fixture(1);
  const directory = yamibo.parseDirectory(response, tid);
  assert.deepEqual(directory.chapters, [1, 2].map((page) => ({ chapterId: contentId(page), title: `第 ${page} 页`, url: pageUrl(page), volumeTitle: null })));
  assert.equal(directory.ownerCatalogue, undefined);
  assert.equal(directory.navigation, undefined);
  for (const chapter of directory.chapters) {
    const network = yamibo.buildChapterRequest(chapter.url, tid, chapter.chapterId);
    assert(!network.query.some(({ name }) => name === 'authorid'));
    assert.equal(network.query.find(({ name }) => name === 'page').value, chapter.chapterId.endsWith('-2') ? '2' : '1');
  }
  assert.throws(() => yamibo.parseDirectory(mutate(response, (v) => { delete v.ppp; }), tid), /MALFORMED/);
  assert.throws(() => yamibo.parseDirectory(mutate(response, (v) => { v.totalpage = '2'; v.maxpage = '3'; }), tid), /MALFORMED/);
});

test('two pages retain physical PID order, quotes, image-only posts and non-invented floors', async () => {
  const first = yamibo.parseChapter(await fixture(1), tid, contentId(1), 'Unused fallback');
  const secondResponse = await fixture(2);
  const second = yamibo.parseChapter(secondResponse, tid, contentId(2), 'Unused fallback');
  assert.deepEqual(first.blocks.map(({ postId }) => postId), ['9001', '9002', '9003']);
  assert.deepEqual(second.blocks.map(({ postId }) => postId), ['9004', '9005', '9006']);
  assert.equal(second.contentId, contentId(2));
  assert.equal(first.blocks[1].replyToPostId, '9001');
  assert(first.blocks[1].blocks.every(({ kind }) => kind === 'quote'));
  assert(first.blocks[1].blocks.some(({ text }) => text.includes('Controlled quoted paragraph.')));
  assert.equal(first.blocks[2].blocks.length, 1);
  assert.equal(first.blocks[2].blocks[0].kind, 'image');
  assert.equal(first.blocks[2].blocks[0].url, `${origin}/data/attachment/forum/image-only.png`);
  assert.deepEqual(second.blocks[0].blocks.map(({ kind }) => kind), ['paragraph', 'image', 'paragraph']);
  assert.equal(second.blocks[0].blocks[1].url, `${origin}/data/attachment/forum/page-two.png`);
  assert.equal(second.blocks[1].replyToPostId, '9004');
  assert.equal(second.blocks[1].floor, null);
  assert.equal(second.blocks[2].floor, 9);
  assert.deepEqual(paragraphs(second.blocks[2]), ['Final owner post, with a source floor gap.']);
  assert(!JSON.stringify(first).includes('Signature decoration'));
  assert(!JSON.stringify(first).includes('signature.png'));
  assert(!JSON.stringify(second).includes('not chapter text'));
  assert.equal(yamibo.classifyPage(secondResponse, pageUrl(2), 'chapter', tid, contentId(2)), 'ok');
  const ids = [...first.blocks, ...second.blocks].flatMap((post) => [post.blockId, ...post.blocks.map(({ blockId }) => blockId)]);
  assert.equal(new Set(ids).size, ids.length);
});

test('omitted physical-page identity rejects a later position window in both reading and classification', async () => {
  const later = mutate(await fixture(2), (v) => {
    delete v.page; delete v.totalpage; v.thread.replies = '8';
    v.postlist.forEach((post, i) => { post.number = String(i + 7); });
  });
  assert.throws(() => yamibo.parseChapter(later, tid, contentId(2), ''), /CHAPTER_IDENTITY_MISMATCH/);
  assert.equal(yamibo.classifyPage(later, pageUrl(2), 'chapter', tid, contentId(2)), 'malformed');
  const correct = yamibo.parseChapter(later, tid, contentId(3), '');
  assert.deepEqual(correct.blocks.map((post) => post.floor), [7, 8, 9]);
  assert.equal(yamibo.classifyPage(later, pageUrl(3), 'chapter', tid, contentId(3)), 'ok');
});

for (const [aliases, change] of [
  ['pid/id', (post) => { post.id = '9904'; }],
  ['number/position', (post) => { post.position = 5; }],
  ['number/floor', (post) => { post.floor = '5'; }],
  ['position/floor', (post) => { delete post.number; post.position = '4'; post.floor = 5; }],
]) {
  test(`Reading rejects conflicting usable post aliases: ${aliases}`, async () => {
    const response = mutate(await fixture(2), (v) => { change(v.postlist[0]); });
    assert.throws(() => yamibo.parseChapter(response, tid, contentId(2), ''), /MALFORMED_SOURCE_RESPONSE/);
    assert.equal(yamibo.classifyPage(response, pageUrl(2), 'chapter', tid, contentId(2)), 'malformed');
  });
}

test('Reading preserves equal numeric/string post aliases and nullable fallback aliases', async () => {
  const response = await fixture(2);
  for (const aliases of [
    { pid: '9004', id: 9004, number: '4', position: 4, floor: '4' },
    { pid: null, id: 9004, number: null, position: null, floor: 4 },
    { pid: 9004, id: null, number: null, position: null, floor: undefined },
  ]) {
    const compatible = mutate(response, (v) => { Object.assign(v.postlist[0], aliases); });
    const post = yamibo.parseChapter(compatible, tid, contentId(2), '').blocks[0];
    assert.equal(post.postId, '9004'); assert.equal(post.floor, aliases.floor === undefined ? null : 4);
    assert.equal(yamibo.classifyPage(compatible, pageUrl(2), 'chapter', tid, contentId(2)), 'ok');
  }
});

test('wrong thread, physical page, post identity or bound route never becomes content', async () => {
  const response = await fixture(1);
  for (const change of [
    (v) => { v.thread.tid = '123'; },
    (v) => { v.page = '2'; },
    (v) => { v.postlist[1].pid = v.postlist[0].pid; },
    (v) => { v.postlist[0].tid = '123'; },
    (v) => { v.postlist[0].authorid = '9753'; },
  ]) assert.throws(() => yamibo.parseChapter(mutate(response, change), tid, contentId(1), ''), /IDENTITY_MISMATCH/);
  assert.throws(() => yamibo.parseChapter(mutate(response, (v) => { delete v.thread.authorid; }), tid, contentId(1), ''), /MALFORMED/);
  assert.throws(() => yamibo.parseChapter(mutate(response, (v) => { delete v.postlist[0].pid; }), tid, contentId(1), ''), /MALFORMED/);
  assert.throws(() => yamibo.parseChapter(mutate(response, (v) => { v.postlist[0].message = null; }), tid, contentId(1), ''), /MALFORMED/);
  assert.throws(() => yamibo.parseChapter(response, tid, 'thread-123-page-1', ''), /IDENTITY_MISMATCH/);
  assert.throws(() => yamibo.buildChapterRequest(pageUrl(2), tid, contentId(1)), /IDENTITY_MISMATCH/);
  assert.throws(() => yamibo.buildChapterRequest(pageUrl(1).replace(origin, 'https://unreviewed.invalid'), tid, contentId(1)), /ORIGIN_NOT_GRANTED/);
  assert.throws(() => yamibo.buildChapterRequest(`${pageUrl(1)}&authorid=2468`, tid, contentId(1)), /IDENTITY_MISMATCH/);
  assert.equal(yamibo.classifyPage(response, pageUrl(2), 'chapter', tid, contentId(2)), 'malformed');
  assert.equal(yamibo.classifyPage(response, `${pageUrl(1)}&authorid=2468`, 'detail', tid), 'malformed');
  const crossThreadQuote = mutate(response, (v) => { v.postlist[1].message = v.postlist[1].message.replace('ptid=86420', 'ptid=123'); });
  const quoted = yamibo.parseChapter(crossThreadQuote, tid, contentId(1), '').blocks[1];
  assert.equal(quoted.replyToPostId, null);
  assert(quoted.blocks.some(({ kind, text }) => kind === 'quote' && text.includes('Controlled quoted paragraph.')));
});
test('cover candidates require owner evidence and exclude unrelated images', async () => {
  const response = await fixture(1);
  const withoutCover = mutate(response, (v) => { v.postlist[0].message = '<p>Introduction without a cover.</p>'; });
  assert.equal(yamibo.parseDetail(withoutCover, tid).summary.coverUrl, null);
  const contextual = mutate(withoutCover, (v) => { v.postlist[2].message = '<p>封面</p><img src="/data/attachment/forum/later-cover.png" width="800" height="1200">'; });
  assert.equal(yamibo.parseDetail(contextual, tid).summary.coverUrl, `${origin}/data/attachment/forum/later-cover.png`);
  const readerCover = mutate(withoutCover, (v) => { v.postlist[1].message = '<p>封面</p><img src="/data/attachment/forum/reader.png" width="800" height="1200">'; });
  assert.equal(yamibo.parseDetail(readerCover, tid).summary.coverUrl, null);
  const unrelated = mutate(contextual, (v) => { v.postlist[2].message = '<p>封面截图，图文无关</p><img src="/data/attachment/forum/unrelated.png" width="800" height="1200">'; });
  assert.equal(yamibo.parseDetail(unrelated, tid).summary.coverUrl, null);
  assert.throws(() => yamibo.parseChapter('<html><body><form id="loginform">请先登录</form></body></html>', tid, contentId(1), ''), /SESSION_REQUIRED/);
});

test('Detail retains original metadata with a public CDN and preserves the first valid cover', async () => {
  const response = await fixture(1);
  const original = yamibo.parseDetail(response, tid);
  const external = mutate(response, (v) => {
    v.postlist[0].message = v.postlist[0].message.replace("zoomfile='data/attachment/forum/cover.png'", "zoomfile='https://unreviewed.invalid/image.png'");
  });
  const detail = yamibo.parseDetail(external, tid);
  assert.equal(detail.summary.title, 'Synthetic physical thread');
  assert.equal(detail.description, original.description);
  assert(detail.description.includes('Controlled introduction & first paragraph.'));
  assert.deepEqual(detail.tags, original.tags);
  assert.equal(detail.summary.coverUrl, 'https://unreviewed.invalid/image.png');
  const validThenExternal = mutate(response, (v) => {
    v.postlist[0].message += '<img src="https://unreviewed.invalid/image.png" width="800" height="1200">';
  });
  const retained = yamibo.parseDetail(validThenExternal, tid);
  assert.equal(retained.summary.coverUrl, `${origin}/data/attachment/forum/cover.png`);
  assert.equal(retained.description, original.description);
});

test('Detail skips later owner foreign images without cover context and still discovers an eligible later cover', async () => {
  const external = mutate(await fixture(1), (v) => {
    v.postlist[0].message = '<p>Introduction without a cover.</p>';
    v.postlist[1].authorid = v.thread.authorid; v.postlist[1].author = v.thread.author;
    v.postlist[1].message = '<p>Owner note.</p><img src="https://unreviewed.invalid/image.png" width="800" height="1200">';
  });
  const detail = yamibo.parseDetail(external, tid);
  assert.equal(detail.summary.title, 'Synthetic physical thread');
  assert.equal(detail.description, 'Introduction without a cover.');
  assert.equal(detail.summary.coverUrl, null);
  const contextual = mutate(external, (v) => {
    v.postlist[2].message = '<blockquote><p>封面</p><img src="/data/attachment/forum/quoted.png"></blockquote>' +
      '<div class="signature"><p>封面</p><img src="/data/attachment/forum/signature.png"></div>' +
      '<img src="/data/attachment/forum/decoration.png" alt="封面" width="64" height="64">' +
      '<img src="/static/image/common/decoration.png" alt="封面">' +
      '<p>封面</p><img src="/data/attachment/forum/later-cover.png" width="800" height="1200">';
  });
  const discovered = yamibo.parseDetail(contextual, tid);
  assert.equal(discovered.summary.coverUrl, `${origin}/data/attachment/forum/later-cover.png`);
  assert.equal(discovered.description, detail.description);
});

test('Reader retains reviewed Tutu inline images in original and later posts with existing BBS normalization', async () => {
  const response = mutate(await fixture(1), (v) => {
    v.postlist[0].message = '<p>Controlled introduction.</p><img zoomfile="https://t.tutu.to/synthetic/cover.png" src="/static/image/common/placeholder.png" width="800" height="1200">';
    v.postlist[2].message = '<p>Later controlled body.</p><img src="//t.tutu.to/synthetic/later.png">' +
      '<img src="http://bbs.yamibo.com/data/attachment/forum/legacy.png"><img src="//bbs.yamibo.com/data/attachment/forum/protocol-relative.png">' +
      '<img src="/data/attachment/forum/root.png"><img src="data/attachment/forum/relative.png">';
  });
  const chapter = yamibo.parseChapter(response, tid, contentId(1), '');
  assert.deepEqual(chapter.blocks.map((post) => post.postId), ['9001', '9002', '9003']);
  assert.deepEqual(chapter.blocks[0].blocks.map((block) => block.text ?? block.url), ['Controlled introduction.', 'https://t.tutu.to/synthetic/cover.png']);
  assert.deepEqual(chapter.blocks[2].blocks.map((block) => block.text ?? block.url), [
    'Later controlled body.', 'https://t.tutu.to/synthetic/later.png', ...['legacy', 'protocol-relative', 'root', 'relative'].map((name) => `${origin}/data/attachment/forum/${name}.png`),
  ]);
  const detail = yamibo.parseDetail(response, tid);
  assert.equal(detail.summary.coverUrl, 'https://t.tutu.to/synthetic/cover.png');
  assert.equal(detail.description, 'Controlled introduction.');
  const laterCover = mutate(response, (v) => { v.postlist[0].message = '<p>Controlled introduction.</p>'; v.postlist[2].message = '<p>封面</p><img src="//t.tutu.to/synthetic/later.png" width="800" height="1200">'; });
  assert.equal(yamibo.parseDetail(laterCover, tid).summary.coverUrl, 'https://t.tutu.to/synthetic/later.png');
});

test('Rejected inline images never split prose, hide the next paragraph or supply a cover', async () => {
  const base = await fixture(1);
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'inline', remoteBookId: tid, threadId: tid,
    target: { kind: 'physicalPage', page: 1 }, resolvedPhysicalPage: null };
  for (const image of ['<img src="data:image/png;base64,AA">', '<img src="https://user@host/image.png">', '<img src="/x.jpg" width="32">',
    '<img src="/x.jpg" width="8000" height="8000">', '<img src="/x.jpg" height="1000000">',
    '<img src="https://bad..host/a.png">', '<img src="https://cdn.example/a%xy">',
    '<img src="/x.jpg" height="100001">', `<img src="/x.jpg" alt="${'x'.repeat(4097)}">`]) {
    const raw = mutate(base, (v) => { v.postlist[0].message = `<p>甲${image}乙</p>${image}<p>丙<img src="/next.png">丁</p>`; });
    assert.equal(yamibo.classifyPage(raw, pageUrl(1), 'chapter', tid, contentId(1)), 'ok');
    assert.equal(yamibo.parseDetailV2(raw, tid).summary.cover.url, `${origin}/next.png`);
    for (const doc of [yamibo.parseChapter(raw, tid, contentId(1), ''), yamibo.parseChapterV2(raw, tid, contentId(1), ''),
      yamibo.parseForumPageV3(raw, pageUrl(1), request).document]) {
      assert.deepEqual(doc.blocks[0].blocks.map((b) => b.text ?? b.url ?? b.resource.url), ['甲乙', '丙', `${origin}/next.png`, '丁']);
    }
  }
  const empty = mutate(base, (v) => { for (const post of v.postlist) post.message = ' <img src="data:image/png;base64,AA"> '; });
  assert.equal(yamibo.classifyPage(empty, pageUrl(1), 'chapter', tid, contentId(1)), 'empty-content');
  assert.equal(yamibo.parseForumPageV3(empty, pageUrl(1), request).code, 'empty-content');
  for (const broken of [base.trimEnd().slice(0, -1), base + '<form id="loginform">请先登录</form>', base + '<a href="login">登录</a>']) {
    assert.equal(yamibo.classifyPage(broken, pageUrl(1), 'chapter', tid, contentId(1)), 'malformed');
    assert.equal(yamibo.parseForumPageV3(broken, pageUrl(1), request).code, 'malformed');
  }
});

test('Yamibo omits oversized referenced and loose images but keeps the exact Reader pixel boundary', async () => {
  const raw = mutate(await fixture(1), (v) => {
    const post = v.postlist[0];
    post.message = '<p>甲[attachimg]41[/attachimg]乙[attach]42[/attach]丙</p>[attachimg]43[/attachimg]';
    post.attachments = Object.fromEntries(['41', '42', '43', '44'].map((aid) => [aid, {
      aid, pid: post.pid, tid, isimage: '1', url: `${origin}/`, attachment: `${aid}.png`,
      width: '10000', height: aid === '43' ? '5000' : '5001',
    }]));
  });
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'pixels', remoteBookId: tid, threadId: tid,
    target: { kind: 'physicalPage', page: 1 }, resolvedPhysicalPage: null };
  for (const doc of [yamibo.parseChapter(raw, tid, contentId(1), ''), yamibo.parseChapterV2(raw, tid, contentId(1), ''),
    yamibo.parseForumPageV3(raw, pageUrl(1), request).document]) {
    assert.deepEqual(doc.blocks[0].blocks.map((b) => b.text ?? b.url ?? b.resource.url), ['甲乙丙', `${origin}/43.png`]);
  }
});

test('Chapter and physical page limits count code points without splitting a long paragraph', async () => {
  const base = await fixture(1);
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'limits', remoteBookId: tid, threadId: tid,
    target: { kind: 'physicalPage', page: 1 }, resolvedPhysicalPage: null };
  const body = (line) => mutate(base, (v) => { v.postlist[0].message = line; });
  for (const [parse, limit] of [[yamibo.parseChapter, 65536], [yamibo.parseChapterV2, 200000]]) {
    const line = '𠀀'.repeat(limit);
    assert.deepEqual(paragraphs(parse(body(line), tid, contentId(1), '').blocks[0]), [line]);
    assert.throws(() => parse(body(line + '甲'), tid, contentId(1), ''), /capped/);
    assert.equal(yamibo.parseDetailV2(body(line), tid).description, '𠀀'.repeat(240));
    if (limit === 200000) {
      assert.deepEqual(paragraphs(yamibo.parseForumPageV3(body(line), pageUrl(1), request).document.blocks[0]), [line]);
      assert.equal(yamibo.parseForumPageV3(body(line + '甲'), pageUrl(1), request).code, 'capped');
      assert.equal(yamibo.classifyPage(body(line + '甲'), pageUrl(1), 'chapter', tid, contentId(1)), 'malformed');
    }
  }
});
test('Reader and Forum retain anonymous HTTPS CDNs and omit malformed individual images locally', async () => {
  const response = await fixture(1);
  const request = { schemaVersion: 1, sourceId: 'org.tsuyomi.yamibo', requestId: 'image-admission', remoteBookId: tid, threadId: tid,
    target: { kind: 'physicalPage', page: 1 }, resolvedPhysicalPage: null };
  for (const src of ['https://new-cdn.example/image.png', 'https://new-cdn.example:443/image.png', '//new-cdn.example/image.png']) {
    const changed = mutate(response, (v) => { v.postlist[0].message = `<p>Controlled body.</p><img src="${src}" width="800" height="1200">`; });
    const url = src.startsWith('//') ? `https:${src}` : src;
    assert(yamibo.parseChapter(changed, tid, contentId(1), '').blocks[0].blocks.some((block) => block.url === url));
    assert(yamibo.parseForumPageV2(changed, pageUrl(1), request).document.blocks[0].blocks.some((block) => block.resource?.url === url));
    assert.equal(yamibo.parseDetail(changed, tid).summary.coverUrl, url);
  }
  for (const src of ['http://new-cdn.example/image.png', 'https://user:pass@new-cdn.example/image.png', 'https://new-cdn.example/image.png#fragment', 'https://new-cdn.example/image%0a.png', 'data:image/png;base64,AA']) {
    const changed = mutate(response, (v) => { v.postlist[0].message = `<p>Controlled body.</p><img src="${src}">`; });
    assert.deepEqual(yamibo.parseChapter(changed, tid, contentId(1), '').blocks[0].blocks.map((block) => block.kind), ['paragraph']);
    assert.deepEqual(yamibo.parseForumPageV2(changed, pageUrl(1), request).document.blocks[0].blocks.map((block) => block.kind), ['paragraph']);
    assert.equal(yamibo.parseDetail(changed, tid).summary.coverUrl, null);
  }
  const imageOnly = mutate(response, (v) => { v.postlist[2].message = '<img src="https://user@new-cdn.example/image.png">'; });
  const surviving = yamibo.parseForumPageV2(imageOnly, pageUrl(1), request);
  assert.equal(surviving.schemaVersion, 2); assert(surviving.document.blocks.some((post) => post.postId === '9001'));
  assert(!surviving.document.blocks.some((post) => post.postId === '9003'));
  const attachment = { aid: '41', pid: '9001', tid, isimage: '1', url: 'https://new-cdn.example/', attachment: 'controlled.png' };
  const raw = mutate(response, (v) => { v.postlist[0].message = '<p>Controlled body.</p>'; v.postlist[0].attachments = { 41: attachment }; });
  assert.equal(yamibo.parseDetail(raw, tid).summary.coverUrl, 'https://new-cdn.example/controlled.png');
  for (const patch of [{ attachment: '../image.png' }, { aid: '42' }, { tid: '123' }, { pid: '9003' }, { url: 'http://new-cdn.example/' }]) {
    const changed = mutate(raw, (v) => { Object.assign(v.postlist[0].attachments['41'], patch); });
    assert.deepEqual(yamibo.parseChapter(changed, tid, contentId(1), '').blocks[0].blocks.map((block) => block.kind), ['paragraph']);
    assert.equal(yamibo.parseDetail(changed, tid).summary.coverUrl, null);
  }
});

test('Yamibo remediation detects active challenges in search shells, exempts branched JSD, and ignores result prose words', async () => {
  const searchUrl = `${origin}/search.php?mod=forum&searchid=76543`;
  const searchFixture = await readFile(new URL('../fixtures/yamibo/search.html', import.meta.url), 'utf8');
  const searchBase = searchFixture
    .replace('<html><body>', '<html><head><title>请先登录的百合物语 - 搜索结果</title></head><body><form id="searchform"></form>')
    .replace('风的信笺', '请先登录异世界：操作太频繁与安全验证和会话已过期');
  assert.ok(searchBase.includes('</head>') && searchBase.includes('操作太频繁与安全验证和会话已过期'));
  assert.equal(yamibo.classifyPage(searchBase, searchUrl, 'search-v1'), 'ok');
  const branchedJsd = searchBase.replace('</body>', '<script src="/cdn-cgi/challenge-platform/h/b/scripts/jsd/main.js"></script><script>var s=document.createElement("script");s.src="/cdn-cgi/challenge-platform/h/g/scripts/jsd/main.js";</script></body>');
  assert.notEqual(branchedJsd, searchBase);
  assert.equal(yamibo.classifyPage(branchedJsd, searchUrl, 'search-v1'), 'ok');
  for (const activeChallenge of [
    '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>',
    '<script>window._cf_chl_opt={cvId:"3"};</script>',
    '<iframe src="https://challenges.cloudflare.com/turnstile"></iframe>',
  ]) {
    const challenged = searchBase.replace('</head>', `${activeChallenge}</head>`);
    assert.notEqual(challenged, searchBase);
    assert.equal(yamibo.classifyPage(challenged, searchUrl, 'search-v1'), 'verification-required', activeChallenge);
  }
  const noxInSearchShell = '<html><head><script>window.__noxImd=1;</script><script src="/static/wb/2.1/nox_20260413.js"></script><script src="/static/wb/2.0/gangplank_20251103.js"></script></head><body><form id="searchform"></form></body></html>';
  assert.equal(yamibo.classifyPage(noxInSearchShell, searchUrl, 'search-v1'), 'verification-required');
  const rateNotice = searchBase.replace('<body>', '<body><div class="messagetext">操作太频繁，请稍后再试</div>');
  assert.notEqual(rateNotice, searchBase);
  assert.equal(yamibo.classifyPage(rateNotice, searchUrl, 'search-v1'), 'rate-limited');
});
test('Yamibo favorites classification admits intermediate pages with zero valid items when later pages exist', () => {
  const page1Url = `${origin}/api/mobile/index.php?module=myfavthread&version=1&page=1`;
  const page2Url = `${origin}/api/mobile/index.php?module=myfavthread&version=1&page=2`;
  const makeBody = (page) => JSON.stringify({
    Version: '1',
    Variables: {
      member_uid: '2468',
      member_username: 'Fixture',
      count: '40',
      perpage: '20',
      page: String(page),
      list: [{ favid: '9001', id: 'bad-id', title: '' }],
    },
  });
  assert.equal(yamibo.classifyPage(makeBody(1), page1Url, 'favorites'), 'ok');
  assert.equal(yamibo.classifyPage(makeBody(2), page2Url, 'favorites'), 'malformed');
});
