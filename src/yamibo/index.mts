// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only
// Standalone QuickJS entry: no runtime module imports or browser URL/DOM dependencies.
type SearchRequest = {
  schemaVersion: 1; sourceId: string; requestId: string; kind: string; value: string;
  authorId: string | null; filters: Record<string, string>; cursor: string | null;
};
type Filter = { id: string; label: string; scope: 'common' | 'source'; options: Array<{ value: string; label: string }>; defaultValue: string };
type NetworkRequest = { url: string; method: 'GET'; headers: Record<string, string>; decode: 'auto'; cache: 'network-only' | 'default'; query?: Array<{ name: string; value: string }>; queryEncoding?: 'utf-8'; referrerUrl?: string };
type Summary = { sourceId: string; remoteBookId: string; title: string; author: string | null; coverUrl: string | null; canonicalUrl: string; authorReference?: { sourceId: string; id: string | null; name: string } };
class SourceFailure extends Error {}
const fail = (code: string): never => { throw new SourceFailure(code); };
const invalid = (): never => fail('TSUYOMI_SEARCH_INVALID_INPUT');
const expired = (): never => fail('TSUYOMI_SEARCH_CURSOR_EXPIRED');
const malformed: () => never = () => fail('MALFORMED_SOURCE_RESPONSE');
const entity = (s: string): string => s.replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n: string) => {
  const cp = n[0]?.toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n);
  return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
}).replace(/&nbsp;/gi, ' ').replace(/&quot;/gi, '"').replace(/&apos;|&#39;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');
const text = (s: string): string => entity(s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (s: string, name: string): string | null => {
  const wanted = name.toLowerCase();
  for (const m of s.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    if (m[1]!.toLowerCase() === wanted) return m[2] === undefined && m[3] === undefined && m[4] === undefined ? null : entity(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return null;
};
const body = (html: string, identities: string[], role?: string, accepts?: (inner: string) => boolean): string | null => {
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const names = [attr(m[2] ?? '', 'id'), ...(attr(m[2] ?? '', 'class') ?? '').split(/\s+/)];
    if (!identities.some((id) => names.includes(id)) && (role === undefined || attr(m[2] ?? '', 'role') !== role)) continue;
    const tag = m[1] ?? ''; const start = (m.index ?? 0) + m[0].length;
    const p = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'); p.lastIndex = start; let depth = 1;
    for (let t = p.exec(html); t; t = p.exec(html)) {
      if (t[0].startsWith('</')) depth--; else depth++;
      if (depth === 0) {
        const inner = html.slice(start, t.index);
        if (!accepts || accepts(inner)) return inner;
        break;
      }
    }
    if (!accepts) return null;
  }
  return null;
};
const closed = (html: string): boolean => /<html\b/i.test(html) && /<\/html>\s*$/i.test(html);
const options = (id: string, label: string, values: Record<string, string>, defaultValue: string, scope: 'common' | 'source' = 'source'): Filter => ({ id, label, scope, options: Object.entries(values).map(([value, name]) => ({ value, label: name })), defaultValue });
const utf8Bytes = (s: string): number => {
  let count = 0;
  for (const point of s) { const cp = point.codePointAt(0)!; if (cp >= 0xd800 && cp <= 0xdfff) return 1025; count += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4; }
  return count;
};
const pointEnd = (value: string, maximum: number): number => {
  if (value.length <= maximum) return value.length;
  let end = 0;
  while (end < value.length && maximum-- > 0) end += value.codePointAt(end)! > 0xffff ? 2 : 1;
  return end;
};
const tooLong = (value: string, maximum: number): boolean => pointEnd(value, maximum) < value.length;
const validate = (r: SearchRequest): void => {
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).sort().join(',') !== 'authorId,cursor,filters,kind,requestId,schemaVersion,sourceId,value' ||
      r.schemaVersion !== 1 || r.sourceId !== SOURCE_ID || typeof r.requestId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(r.requestId) ||
      !KINDS.includes(r.kind) || typeof r.value !== 'string' || !r.value.trim() || tooLong(r.value, 512) || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(r.value) ||
      !(r.authorId === null || typeof r.authorId === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(r.authorId)) ||
      !r.filters || typeof r.filters !== 'object' || Array.isArray(r.filters) || Object.keys(r.filters).length > 16 ||
      !(r.cursor === null || typeof r.cursor === 'string' && r.cursor.length > 0 && utf8Bytes(r.cursor) <= 1024)) invalid();
  for (const [id, value] of Object.entries(r.filters)) {
    const f = FILTERS.find((f) => f.id === id); if (!f || !f.options.some((o) => o.value === value)) invalid();
  }
  if (r.kind !== 'author' && r.authorId !== null) invalid();
};
const selected = (r: SearchRequest, id: string): string => r.filters[id] ?? FILTERS.find((f) => f.id === id)!.defaultValue;
// Query binding guards accidental adapter-cursor reuse; the host remains the security/lease owner.
const binding = (r: SearchRequest): string => {
  let hash = 2166136261;
  const s = JSON.stringify([r.kind, r.value, r.authorId, FILTERS.map((f) => [f.id, selected(r, f.id)])]);
  for (let i = 0; i < s.length; i++) hash = Math.imul(hash ^ s.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
};
const readCursor = (r: SearchRequest): { page: number; searchId: string | null } => {
  if (r.cursor === null) return { page: 1, searchId: null };
  const m = /^v1:([a-f0-9]{1,8}):(\d{1,5}):(-|\d{1,20})$/.exec(r.cursor);
  if (!m || m[1] !== binding(r) || Number(m[2]) < 2) expired();
  return { page: Number(m![2]), searchId: m![3] === '-' ? null : m![3]! };
};
const cursor = (r: SearchRequest, page: number, searchId: string | null = null): string => {
  if (page < 2 || page > 99999) malformed();
  return `v1:${binding(r)}:${page}:${searchId ?? '-'}`;
};
const get = (path: string, query?: Array<{ name: string; value: string }>): NetworkRequest => ({ url: `${ORIGIN}${path}`, method: 'GET', headers: { Accept: 'text/html,application/xhtml+xml' }, decode: 'auto', cache: 'network-only', referrerUrl: `${ORIGIN}/`, ...(query ? { query, queryEncoding: 'utf-8' as const } : {}) });
const pairs = (values: Record<string, string>): Array<{ name: string; value: string }> => Object.entries(values).map(([name, value]) => ({ name, value }));
const canonicalInput = (value: string): string => {
  if (value !== value.trim() || /[\s\\\u0000-\u001f\u007f]/.test(value) || !value.startsWith(`${ORIGIN}/`)) invalid();
  const rest = value.slice(ORIGIN.length); if (rest.includes('#')) invalid(); return rest;
};
const sameOriginPath = (value: string): string | null => {
  const s = entity(value); if (s.startsWith('/')) return s.startsWith('//') ? null : s;
  if (s.startsWith(`${ORIGIN}/`)) return s.slice(ORIGIN.length);
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(s)) return null;
  return `/${s}`;
};
const queryValue = (url: string, key: string): string | null => {
  const m = new RegExp(`(?:[?&])${key}=([^&#]*)`).exec(entity(url));
  if (!m) return null; try { return decodeURIComponent((m[1] ?? '').replace(/\+/g, ' ')); } catch (error) { if (error instanceof URIError) return null; throw error; }
};
const DENIAL_TEXT = /(?:(?:HTTP\s+)?403\s*[-:]?\s*)?(?:access denied|permission denied|forbidden)|禁止[访訪][问問]|[访訪][问問]被拒[绝絕]|拒[绝絕](?:存取|[访訪][问問])|[权權]限不足|(?:您|你)?(?:[没沒]有[权權]限|[无無][权權])(?:[访訪][问問](?:(?:此|[该該]|本)?(?:[页頁]面|[内內]容|版[块塊]))?)?/i;
const denialLabel = (value: string): boolean => {
  const label = value.replace(/[.!！。:：]+$/u, '').trimEnd();
  return DENIAL_TEXT.exec(label)?.[0] === label;
};
const denialPage = (html: string, businessPage: boolean): boolean => {
  // Thread and result names can contain denial words without being error notices.
  const markup = html.replace(/<(script|style|iframe|object|textarea|xmp)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const title = text(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(markup)?.[1] ?? '');
  if ((!businessPage || /^(?:HTTP\s+)?403\b/i.test(title)) && denialLabel(title)) return true;
  const page = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(markup)?.[1] ?? markup.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, '');
  const message = page.replace(/<(nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  if ((!businessPage || !/<(?:a|img)\b/i.test(message)) && denialLabel(text(message))) return true;
  return body(page, ['messagetext', 'alert-danger', 'alert-error'], 'alert',
    (notice) => DENIAL_TEXT.test(text(notice))) !== null;
};
const isChallengeScript = (source: string): boolean =>
  /^\/cdn-cgi\/challenge-platform\/(?!(?:h\/[\w-]+\/)?scripts\/jsd\/)/i.test(
    source.trim().replace(/^(?:https?:)?\/\/[^/?#]+/i, ''),
  );
const hasActiveChallenge = (active: string): boolean => {
  for (const [, attrs = '', script = ''] of active.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const src = attr(attrs, 'src') ?? '';
    if (isChallengeScript(src) || /\b_?cf_chl_opt\s*=/i.test(script) ||
        /(?:recaptcha\/api\.js|hcaptcha\.com\/1\/api\.js)/i.test(src)) return true;
    for (const [, inlineSrc = ''] of script.matchAll(/\bsrc\s*=\s*['"]([^'"\s]+)/gi)) {
      if (isChallengeScript(inlineSrc)) return true;
    }
  }
  for (const [, attrs = ''] of active.matchAll(/<iframe\b([^>]*)>/gi)) {
    const src = attr(attrs, 'src') ?? '';
    if (isChallengeScript(src) || /(?:challenges\.cloudflare\.com|recaptcha\/api2|hcaptcha\.com)/i.test(src)) return true;
  }
  const visible = active.replace(/<(script|style|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const challengeId = /^(?:cf-chl-[\w-]+|challenge-(?:platform|form|stage|running)|g-recaptcha|h-captcha)$/i;
  for (const [, attrs = ''] of visible.matchAll(/<(?!img\b|link\b|meta\b|source\b)[a-z][\w-]*\b([^>]*)>/gi)) {
    if (!/(?:chl-|challenge-|recaptcha|h-captcha)/i.test(attrs)) continue;
    const id = attr(attrs, 'id') ?? '';
    const name = attr(attrs, 'name') ?? '';
    if (challengeId.test(id) || challengeId.test(name) ||
        (attr(attrs, 'class') ?? '').split(/\s+/u).some((c) => challengeId.test(c))) return true;
  }
  return false;
};
const textRemediation = (value: string): string | null => {
  if (/人机验证|人機驗證|安全驗證|安全验证|^just a moment[.!…]*$/i.test(value.trim())) return 'verification-required';
  if (/搜索间隔|搜尋間隔|两次搜索|兩次搜尋|操作太频繁|操作太頻繁|too many requests/i.test(value)) return 'rate-limited';
  if (/搜索(?:结果|結果).{0,12}(?:过期|過期|失效)|search.{0,12}expired/i.test(value)) return 'expired-cursor';
  if (/会话(?:已)?过期|會話(?:已)?過期|session expired/i.test(value)) return 'session-expired';
  if (/请先登录|請先登入|您需要先登录|您需要先登入|登录后.{0,8}搜索|登入後.{0,8}搜尋/i.test(value)) return 'session-required';
  return null;
};
const noticeLabelRemediation = (value: string): string | null => {
  const label = value.trim().replace(/[.!！。:：…]+$/u, '').trimEnd();
  if (!label) return null;
  if (/^(?:just a moment|人[机機][验驗][证證]|安全[验驗][证證]|请(?:先|手动)?完成人机验证(?:后继续)?|請(?:先|手動)?完成人機驗證(?:後繼續)?)$/iu.test(label)) return 'verification-required';
  if (/^(?:搜索[间間]隔(?:[过過]短)?|搜尋間隔(?:過短)?|两次搜索(?:[间間]隔[过過]短)?|兩次搜尋(?:間隔過短)?|操作太[频頻]繁|(?:(?:HTTP\s+)?429\s*[-:]?\s*)?too many requests)(?:[，,。]\s*[请請]稍[后後]再[试試])?$/iu.test(label)) return 'rate-limited';
  if (/^(?:搜索(?:[结結]果)?(?:已)?(?:[过過]期|失效)|搜尋(?:結果)?(?:已)?(?:過期|失效)|search(?: results?)? expired)$/iu.test(label)) return 'expired-cursor';
  if (/^(?:[会會][话話](?:已)?[过過]期|session expired)$/iu.test(label)) return 'session-expired';
  if (/^(?:[请請](?:您)?先[登][录錄入]|[您你]需要先[登][录錄入]|[登][录錄入][后後](?:[继繼][续續]|再[试試]|搜索|搜尋))$/iu.test(label)) return 'session-required';
  return null;
};
const businessNoticeRemediation = (markup: string): string | null => {
  const title = text(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(markup)?.[1] ?? '');
  const primaryTitle = title.split(/\s+(?:-|–|\|)\s+/u, 1)[0] ?? '';
  const fromTitle = noticeLabelRemediation(title) ?? noticeLabelRemediation(primaryTitle);
  if (fromTitle) return fromTitle;
  const page = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(markup)?.[1] ?? markup.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, '');
  let noticeResult: string | null = null;
  body(page, ['messagetext', 'alert-danger', 'alert-error', 'alert-warning', 'error-message'], 'alert', (notice) => {
    noticeResult = textRemediation(text(notice));
    return noticeResult !== null;
  });
  if (noticeResult) return noticeResult;
  const message = page.replace(/<(nav|header|footer)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  if (!/<(?:a|img)\b/i.test(message)) return noticeLabelRemediation(text(message));
  return null;
};
const remediation = (html: string, businessPage = false): string | null => {
  const active = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(template|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const s = active.replace(/<(script|style|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<(?:img|link|source)\b[^>]*>/gi, '');
  const emptyBody = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(s)?.[1];
  if (closed(active) && emptyBody !== undefined && !text(emptyBody) &&
      /window\.__noxImd\s*=\s*1\s*(?:;|<\/[sS][cC][rR][iI][pP][tT]\s*>|$)/.test(active) &&
      /<script\b[^>]*src=["'][^"']*\/static\/wb\/\d+(?:\.\d+)*\/nox_\d+\.js["']/i.test(active) &&
      /<script\b[^>]*src=["'][^"']*\/static\/wb\/\d+(?:\.\d+)*\/gangplank_\d+\.js["']/i.test(active)) return 'verification-required';
  if (hasActiveChallenge(active)) return 'verification-required';
  if (businessPage) {
    const notice = businessNoticeRemediation(s);
    if (notice) return notice;
    return denialPage(active, true) ? 'access-denied' : null;
  }
  const t = text(s);
  if (/cf-chl-|challenge-platform|g-recaptcha|h-captcha/i.test(s)) return 'verification-required';
  const matched = textRemediation(t);
  if (matched) return matched;
  if (/<form\b[^>]*id=["'](?:login|loginform)["']/i.test(s)) return 'session-required';
  if (DENIAL_TEXT.test(t) && denialPage(active, false)) return 'access-denied';
  return null;
};
const ensure = (html: string, continuation = false, businessPage = false): void => {
  const c = remediation(html, businessPage); if (c === 'expired-cursor' || c === 'session-expired' && continuation) expired();
  if (c === 'session-expired') fail('SESSION_REQUIRED');
  if (c === 'rate-limited') fail('TSUYOMI_SEARCH_RATE_LIMITED');
  if (c === 'access-denied') fail('ACCESS_DENIED');
  if (c) fail(c === 'session-required' ? 'SESSION_REQUIRED' : 'VERIFICATION_REQUIRED');
  if (!closed(html)) malformed();
};
const pageResult = (r: SearchRequest, items: Summary[], nextCursor: string | null) => {
  if (items.length > 100 || new Set(items.map((i) => i.remoteBookId)).size !== items.length) malformed();
  return { kind: 'page' as const, page: { schemaVersion: 1, sourceId: SOURCE_ID, requestId: r.requestId, items, nextCursor } };
};

type DomainError = { kind: 'error'; code: 'invalid-input' | 'cursor-expired' | 'rate-limited' };
const domain = <T,>(operation: () => T): T | DomainError => {
  try { return operation(); } catch (error) {
    if (!(error instanceof SourceFailure)) throw error;
    const codes: Record<string, DomainError['code']> = { TSUYOMI_SEARCH_INVALID_INPUT: 'invalid-input', TSUYOMI_SEARCH_CURSOR_EXPIRED: 'cursor-expired', TSUYOMI_SEARCH_RATE_LIMITED: 'rate-limited' };
    const code = codes[error.message]; if (!code) throw error; return { kind: 'error', code };
  }
};
const neutralOnly = (r: SearchRequest): void => { if (FILTERS.some((f) => selected(r, f.id) !== f.defaultValue)) invalid(); };

const SOURCE_ID = 'org.tsuyomi.yamibo';
const ORIGIN = 'https://bbs.yamibo.com';
const KINDS = ['keyword', 'title', 'fullText', 'author', 'bookId', 'bookUrl'];
const FILTERS: Filter[] = [
  options('board', '文学板块', { all: '全部文学', '49': '文学区', '55': '轻小说区', '60': 'TXT 小说区' }, 'all'),
  options('sort', '来源排序', { dateline: '发布时间', lastpost: '最后回复', replies: '回复数', views: '浏览数' }, 'dateline'),
  options('direction', '排序方向', { desc: '降序', asc: '升序' }, 'desc'),
  options('period', '发布时间范围', { all: '不限', day: '一天', week: '一周', month: '一个月', year: '一年' }, 'all', 'common'),
];
const PERIOD: Record<string, string> = { all: '0', day: '86400', week: '604800', month: '2592000', year: '31536000' };
export const getSearchDescriptorV1 = () => ({ schemaVersion: 1, sourceId: SOURCE_ID, queryKinds: [...KINDS], filters: FILTERS.map((f) => ({ ...f, options: f.options.map((o) => ({ ...o })) })), authorRequiresId: true, directoryAvailable: true });
// Explicit declarations only; never infer tags from story prose or reply content.
const declaredTags = (line: string): string[] | null => {
  const match = /^(?:tags?|标签|標籤)\s*[:：]\s*(.+)$/i.exec(line.trim());
  return match ? match[1]!.split(/[,，、;；]/).map((value) => value.trim()).filter(Boolean) : null;
};
const articleTitle = (title: string): { title: string; tags: string[] } => {
  const tags = new Set<string>();
  const decorations: Array<{ start: number; end: number }> = [];
  const articleNames = [...title.matchAll(/《[^》]*》|〈[^〉]*〉/g)];
  const topLevelBrackets = new Set<number>();
  const brackets = /\[([^\[\]]{1,64})\]|【([^【】]{1,64})】|［([^［］]{1,64})］|\(([^()]{1,64})\)|（([^（）]{1,64})）/g;
  // Unknown labels need independent title or production evidence, never merely
  // a long remainder. Only a bounded leading square cluster can share evidence.
  let nesting = 0, hasArticleName = false, titleCore = '';
  for (let i = 0; i < title.length; i++) {
    const character = title[i]!;
    if ('[【［(（'.includes(character)) { if (nesting === 0) topLevelBrackets.add(i); nesting++; continue; }
    if (']】］)）'.includes(character)) { nesting = Math.max(0, nesting - 1); continue; }
    if (nesting === 0) titleCore += character;
    const closing = character === '《' ? '》' : character === '〈' ? '〉' : null;
    if (nesting === 0 && closing !== null) {
      const end = title.indexOf(closing, i + 1);
      if (end > i + 1 && title.slice(i + 1, end).trim()) hasArticleName = true;
    }
  }
  const listCore = titleCore.replace(/[\s《》〈〉「」『』"'“”‘’—–\-·•:：,，.。;；!！?？\/\\|_+~…]/g, '');
  // Keep short/numbered suffix-only remnants ambiguous rather than erasing a name.
  const partOnly = /^(?:第?[0-9０-９零〇一二两兩三四五六七八九十百千万萬上下中]+(?:部分|部|卷|章|篇|集|季|话|話|回)?|[0-9０-９]+)$/;
  const substantive = (value: string): boolean => tooLong(value, 3) && !partOnly.test(value);
  const hasListArticle = substantive(listCore);
  const labels = [...title.matchAll(brackets)].filter((match) => topLevelBrackets.has(match.index!) &&
    !articleNames.some((name) => match.index! >= name.index! && match.index! < name.index! + name[0].length));
  const squareLabel = (match: RegExpMatchArray): boolean => match[1] !== undefined || match[2] !== undefined || match[3] !== undefined;
  const labelText = (match: RegExpMatchArray): string => (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5])!.trim();
  const production = /^(?:个人翻译|個人翻譯|授权转载|授權轉載|个人汉化|個人漢化)$/;
  const lengthLabel = /^(?:短|中|长|長)篇$/;
  const prefix: RegExpMatchArray[] = []; let prefixEnd = 0, prefixBounded = true;
  for (const match of labels) {
    if (!squareLabel(match) || title.slice(prefixEnd, match.index).trim()) break;
    if (prefix.length === 16 || match.index! + match[0].length > 1024) { prefixBounded = false; break; }
    prefix.push(match); prefixEnd = match.index! + match[0].length;
  }
  const productionCluster = prefixBounded && hasListArticle && (prefix.some((match) => production.test(labelText(match))) ||
    prefix.some((match) => /^\S.*[组組]$/.test(labelText(match))) && prefix.some((match) => lengthLabel.test(labelText(match))));
  for (const match of labels) {
    const label = labelText(match);
    const declared = declaredTags(label);
    const labeledMetadata = /^(?:作者|状态|狀態)\s*[:：]\s*\S/.test(label);
    const square = squareLabel(match);
    const known = square && (production.test(label) || lengthLabel.test(label) || /^(?:(?:原创|原創|同人|转载|轉載|译文|譯文|翻译|翻譯)(?:(?:短|中|长|長)篇)?(?:\s*[/\\／＼]\s*[^/\\／＼\s][^/\\／＼]*)*|自购|自購|校对|校對|百合|完结|完結|已完结|已完結|连载|連載|连载中|連載中|慢热|慢熱)$/.test(label));
    const listed = square && /^[^/\\／＼\s][^/\\／＼]*(?:[/\\／＼]\s*[^/\\／＼\s][^/\\／＼]*)+$/.test(label);
    const unknownMetadata = square && label !== '' && !partOnly.test(label) && !/[\[\]【】［］()（）《》〈〉「」『』]/.test(label) &&
      (hasArticleName || productionCluster && prefix.includes(match) || hasListArticle && match[3] !== undefined &&
        substantive(title.slice(0, match.index).replace(brackets, '').replace(/[\s《》〈〉「」『』"'“”‘’—–\-·•:：,，.。;；!！?？\/\\|_+~…]/g, '')) &&
        /^\s*(?:个人翻译|個人翻譯)(?=\s|[0-9０-９]|$)/.test(title.slice(match.index! + match[0].length)));
    const values = declared ?? (square || labeledMetadata ? [label].filter(Boolean) : []);
    if (!(known || unknownMetadata || listed && hasListArticle || labeledMetadata || declared !== null) || !values.length) continue;
    const additions = values.filter((value, index) => !tags.has(value) && values.indexOf(value) === index);
    if (tags.size + additions.length > 128) continue;
    for (const value of additions) tags.add(value);
    decorations.push({ start: match.index!, end: match.index! + match[0].length });
  }
  // Classification and removal share one result. Ambiguous bracketed names
  // remain title text, not simultaneously advertised as extracted tags.
  let normalized = '', offset = 0;
  for (const decoration of decorations) {
    normalized += title.slice(offset, decoration.start); offset = decoration.end;
  }
  normalized = (normalized + title.slice(offset)).replace(/\s+/g, ' ').trim();
  if (!normalized) return { title, tags: [] };
  return { title: normalized, tags: [...tags] };
};
const tidFromHref = (href: string): string | null => {
  const p = sameOriginPath(href); if (!p) return null;
  const staticId = /^\/thread-(\d{1,20})-\d{1,5}-\d{1,5}\.html(?:\?[^#]*)?(?:#.*)?$/.exec(p)?.[1];
  if (staticId) return staticId;
  return /^\/forum\.php\?/.test(p) && queryValue(p, 'mod') === 'viewthread' && /^\d{1,20}$/.test(queryValue(p, 'tid') ?? '') ? queryValue(p, 'tid') : null;
};
const directId = (r: SearchRequest): string | null => {
  if (!['bookId', 'bookUrl'].includes(r.kind)) return null;
  neutralOnly(r); if (r.cursor !== null) expired();
  if (r.kind === 'bookId') { if (!/^\d{1,20}$/.test(r.value)) invalid(); return r.value; }
  const p = canonicalInput(r.value);
  if (/^\/thread-\d{1,20}-\d{1,5}-\d{1,5}\.html$/.test(p)) return tidFromHref(p);
  if (!/^\/forum\.php\?/.test(p)) invalid();
  const entries = p.slice(p.indexOf('?') + 1).split('&'); const seen = new Set<string>();
  for (const entry of entries) {
    const m = /^(mod|tid|page|mobile)=([A-Za-z0-9]+)$/.exec(entry); if (!m || seen.has(m[1]!)) invalid(); seen.add(m![1]!);
    if (m![1] === 'page' && !/^\d{1,5}$/.test(m![2]!)) invalid();
    if (m![1] === 'mobile' && !/^[12]$/.test(m![2]!)) invalid();
  }
  const id = tidFromHref(p); if (!id) invalid(); return id;
};
const authorGet = (r: SearchRequest, page: number): NetworkRequest => {
  neutralOnly(r); if (!/^\d{1,20}$/.test(r.authorId ?? '')) invalid();
  return get('/home.php', pairs({ mod: 'space', uid: r.authorId!, do: 'thread', view: 'me', from: 'space', mobile: '2', page: String(page) }));
};
export const buildSearchRequestV1 = (r: SearchRequest) => domain(() => {
  validate(r); const id = directId(r); if (id) return buildDetailRequest(id);
  const c = readCursor(r);
  if (r.kind === 'author') { if (c.searchId !== null) expired(); return authorGet(r, c.page); }
  if (r.authorId !== null) invalid();
  if (r.cursor === null) return get('/search.php', pairs({ mod: 'forum' }));
  if (c.searchId === null) expired();
  return get('/search.php', pairs({ mod: 'forum', searchid: c.searchId!, orderby: selected(r, 'sort'), ascdesc: selected(r, 'direction'), searchsubmit: 'yes', kw: r.value.trim(), page: String(c.page) }));
});
const formQuery = (html: string, r: SearchRequest): NetworkRequest => {
  const form = searchForm(html) ?? malformed();
  const hashes = [...form.matchAll(/<input\b([^>]*)>/gi)].filter((m) => attr(m[1] ?? '', 'name') === 'formhash').map((m) => attr(m[1] ?? '', 'value') ?? '');
  if (hashes.length > 1 || hashes.some((v) => !/^[A-Za-z0-9]{1,64}$/.test(v))) malformed();
  const q = pairs({ mod: 'forum', srchtxt: r.value.trim(), searchsubmit: 'yes', srchfrom: PERIOD[selected(r, 'period')]!, orderby: selected(r, 'sort'), ascdesc: selected(r, 'direction') });
  const boards = selected(r, 'board') === 'all' ? ['49', '55', '60'] : [selected(r, 'board')];
  q.push(...boards.map((value) => ({ name: 'srchfid[]', value })));
  if (r.kind === 'title') q.push({ name: 'srchtype', value: 'title' });
  if (hashes[0]) q.push({ name: 'formhash', value: hashes[0] });
  return get('/search.php', q);
};
const authorFrom = (html: string): { name: string; id: string } | null => {
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(m[1] ?? '', 'href'); if (!href) continue; const path = sameOriginPath(href); if (!path) continue;
    const id = /^\/space-uid-(\d{1,20})\.html/.exec(path)?.[1] ?? (/^\/home\.php\?/.test(path) && queryValue(path, 'mod') === 'space' ? queryValue(path, 'uid') : null);
    const name = text(m[2] ?? ''); if (id && /^\d{1,20}$/.test(id) && name && !tooLong(name, 256)) return { name, id };
  }
  return null;
};
// Direct lookup and reading share the pinned, unfiltered mobile physical page.
const threadRequest = (remoteBookId: string, page: number): NetworkRequest => ({
  ...get('/api/mobile/index.php', pairs({ module: 'viewthread', version: '1', tid: remoteBookId, page: String(page) })),
  headers: { Accept: 'application/json' },
});
export const buildDetailRequest = (remoteBookId: string): NetworkRequest => {
  if (!/^\d{1,20}$/.test(remoteBookId)) fail('INVALID_BOOK_ID'); return threadRequest(remoteBookId, 1);
};

type JsonRecord = Record<string, unknown>;
type ReadingBlock = { blockId: string; kind: 'paragraph' | 'quote'; text: string } |
  { blockId: string; kind: 'image'; url: string; altText: string | null; width: number | null; height: number | null };
const record = (value: unknown): JsonRecord => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) malformed(); return value as JsonRecord;
};
const scalar = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
const agreeingAliases = (...values: unknown[]): void => {
  let expected: string | undefined;
  for (const value of values) {
    // Unavailable aliases do not contradict evidence; selected-value validation stays unchanged.
    if (value === undefined || value === null || value === '') continue;
    const current = scalar(value); if (expected !== undefined && current !== expected) malformed(); expected = current;
  }
};
const numericId = (value: unknown): string => {
  const id = scalar(value); if (!/^[1-9]\d{0,19}$/.test(id)) malformed(); return id;
};
const compareDecimalIds = (left: string, right: string): number => left.length - right.length || (left < right ? -1 : left > right ? 1 : 0);
const positive = (value: unknown, maximum = 99999): number => {
  const s = scalar(value); const n = Number(s); if (!/^[1-9]\d*$/.test(s) || !Number.isSafeInteger(n) || n > maximum) malformed(); return n;
};
const postFloor = (post: JsonRecord): number | null => {
  agreeingAliases(post.number, post.position, post.floor);
  const supplied = post.number !== undefined && post.number !== null && post.number !== '' ? post.number
    : post.position !== undefined && post.position !== null && post.position !== '' ? post.position : post.floor;
  return supplied === undefined || supplied === null || supplied === '' ? null : positive(supplied, 1000000000);
};
const timestamp = (value: unknown): string | null => {
  const s = scalar(value); if (!/^\d{1,11}$/.test(s) || Number(s) <= 0) return null;
  const d = new Date(Number(s) * 1000); return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};
type MobileData = { variables: JsonRecord; orders: Map<number, string[]> };
const threadVariables = (response: string): MobileData => {
  if (!response.trimStart().startsWith('{')) { ensure(response); malformed(); }
  const { envelope, orders } = mobileEnvelope(response, 4194304); const failure = mobileFailure(envelope);
  if (failure) {
    if (failure === 'login-required' || failure === 'session-expired') fail('SESSION_REQUIRED');
    if (failure === 'verification-required') fail('VERIFICATION_REQUIRED');
    if (failure === 'rate-limited') fail('TSUYOMI_SEARCH_RATE_LIMITED');
    if (failure === 'cursor-expired') expired();
    if (failure === 'unsupported') projectionError(failure);
    malformed();
  }
  return { variables: record(envelope.Variables), orders };
};
const readThread = (response: string, remoteBookId: string, expectedPage: number, mobile?: MobileData) => {
  if (!/^\d{1,20}$/.test(remoteBookId)) fail('INVALID_BOOK_ID');
  const { variables, orders } = mobile ?? threadVariables(response);
  const thread = record(variables.thread);
  if (numericId(thread.tid) !== remoteBookId) fail('CHAPTER_IDENTITY_MISMATCH');
  // The site omits `Variables.page` on later physical pages. The requested page is then admitted
  // only when the page's own floors prove it (see below); page 1 needs no floor proof.
  const pageOmitted = variables.page === undefined;
  const page = pageOmitted ? expectedPage : positive(variables.page);
  if (page !== expectedPage) fail('CHAPTER_IDENTITY_MISMATCH');
  // A page without the server's owner identity must never infer ownership from names.
  const ownerId = numericId(thread.authorid); const title = text(scalar(thread.subject)); const author = text(scalar(thread.author));
  if (!title || !author || tooLong(title, 4096) || tooLong(author, 256)) malformed();
  const postlist = variables.postlist;
  if (!Array.isArray(postlist) || !postlist.length) return fail('EMPTY_SOURCE_RESPONSE');
  const seen = new Set<string>();
  const listed = postlist.map((value: unknown, index: number) => {
    const post = record(value);
    agreeingAliases(post.pid, post.id);
    const pid = numericId(post.pid ?? post.id); const authorId = numericId(post.authorid);
    if (seen.has(pid) || post.tid !== undefined && scalar(post.tid) !== remoteBookId) fail('CHAPTER_IDENTITY_MISMATCH');
    seen.add(pid); if (typeof post.message !== 'string') malformed();
    const floor = postFloor(post);
    if (floor === 1 && authorId !== ownerId) fail('CHAPTER_IDENTITY_MISMATCH');
    const authorName = text(scalar(post.author ?? post.username)) || (authorId === ownerId ? author : null);
    if (authorName !== null && tooLong(authorName, 1024)) malformed();
    return { raw: post, attachmentOrder: orders.get(index), pid, authorId, authorName, floor, createdAt: timestamp(post.dateline), message: post.message as string };
  });
  // Reordering alone never proves a copy. Exclude a displaced outside floor only
  // when the other known rows independently cover the complete ordinary window.
  let posts = listed;
  if (page === 1) {
    const laterMin: number[] = []; let min = Infinity;
    for (let i = listed.length - 1; i >= 0; i--) { laterMin[i] = min; const floor = listed[i]!.floor; if (floor !== null) min = Math.min(min, floor); }
    const displaced = listed.map((post, i) => post.floor !== null && post.floor > laterMin[i]!);
    const ppp = scalar(variables.ppp), replies = scalar(thread.replies);
    if (displaced.some(Boolean) && /^[1-9]\d*$/.test(ppp) && Number.isSafeInteger(Number(ppp)) && Number(ppp) <= 2000 &&
      /^\d+$/.test(replies) && Number.isSafeInteger(Number(replies))) {
      const capacity = Math.min(Number(ppp), Number(replies) + 1);
      let prefixEnd = 1;
      if (listed[0]!.floor === 1) while (listed[prefixEnd]?.floor === null) prefixEnd++;
      const floors = new Set<number>(); let proved = listed[0]!.floor === 1;
      for (const [index, post] of listed.entries()) {
        if (index > 0 && index < prefixEnd) continue;
        if (post.floor !== null && post.floor > capacity && displaced[index]) continue;
        if (post.floor === null || post.floor > capacity || floors.has(post.floor)) { proved = false; break; }
        floors.add(post.floor);
      }
      if (proved && floors.size === capacity) posts = listed.filter((post, index) => !displaced[index] || post.floor! <= capacity);
    }
    // Mobile API 1 omits insertion flags. Only a contiguous raw floorless prefix
    // after a proved original may be excluded, and only when the remaining rows
    // prove every ordinary floor 1..min(ppp, replies + 1), in source order.
    // Missing counts must not impose new requirements on legacy floorless reads.
    if (listed[0]!.floor === 1 && listed[1]?.floor === null) {
      const ppp = scalar(variables.ppp), replies = scalar(thread.replies);
      if (/^[1-9]\d*$/.test(ppp) && Number.isSafeInteger(Number(ppp)) && Number(ppp) <= 2000 &&
        /^\d+$/.test(replies) && Number.isSafeInteger(Number(replies))) {
        const expected = Math.min(Number(ppp), Number(replies) + 1);
        let prefixEnd = 1; while (listed[prefixEnd]?.floor === null) prefixEnd++;
        if (posts.length - prefixEnd + 1 === expected &&
          posts.every((post, index) => index < prefixEnd || post.floor === index - prefixEnd + 2)) {
          posts = posts.filter((_, index) => index === 0 || index >= prefixEnd);
        }
      }
    }
  }
  if (!posts.length) return fail('EMPTY_SOURCE_RESPONSE');
  const explicitPages = ['totalpage', 'totalPage', 'total_page', 'maxpage'].map((key) => variables[key]).filter((value) => value !== undefined);
  let pages: number;
  if (explicitPages.length) {
    pages = positive(explicitPages[0]); if (explicitPages.some((value) => positive(value) !== pages)) malformed();
  } else {
    const replies = scalar(thread.replies); if (!/^\d+$/.test(replies) || !Number.isSafeInteger(Number(replies))) malformed();
    // Unlike the historical client, do not guess a default posts-per-page count.
    pages = Math.ceil((Number(replies) + 1) / positive(variables.ppp)); if (pages < 1 || pages > 99999) malformed();
  }
  if (page > pages) fail('CHAPTER_IDENTITY_MISMATCH');
  if (pageOmitted && page > 1) {
    // Discuz position-mode pages retain a fixed floor window even when deleted posts leave gaps.
    // A clamped earlier page or substituted later page cannot borrow the requested page number.
    const perPage = positive(variables.ppp, 2000); const floors = posts.flatMap((post) => post.floor === null ? [] : [post.floor]);
    if (!floors.length || floors.some((floor) => floor <= (page - 1) * perPage || floor > page * perPage)) fail('CHAPTER_IDENTITY_MISMATCH');
  }
  return { thread, variables, page, pages, ownerId, title, author, posts, listedPosts: listed };
};

// Passive images accept safe HTTPS CDN URLs independently of executable/cookie destinations.
type ReadingImage = Omit<Extract<ReadingBlock, { kind: 'image' }>, 'blockId' | 'kind'>;
const readingImageUrl = (src: string): string | null => {
  const normalized = src.startsWith('//') ? `https:${src}` : src.replace(/^http:\/\/bbs\.yamibo\.com\//, `${ORIGIN}/`);
  const media = /^(https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?)(\/.*)$/i.exec(entity(normalized));
  const path = media?.[2] ?? sameOriginPath(normalized);
  if (media && !/^https:\/\/(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)*[a-z\d](?:[a-z\d-]*[a-z\d])?\.?(?::\d+)?$/i.test(media[1]!)) return null;
  if (!path || /[\\\s\u0000-\u001f\u007f-\u009f#"<>^`{|}]|%(?![\da-f]{2})|%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)|^[^?]*[\[\]]/i.test(path)) return null;
  return `${media?.[1]?.replace(/^https:\/\//i, 'https://') ?? ORIGIN}${path}`;
};
const readingImageSource = (attributes: string): string | null => attr(attributes, 'zoomfile') ?? attr(attributes, 'file') ?? attr(attributes, 'data-original') ?? attr(attributes, 'src');
const imageDimension = (value: string | null): number | null =>
  value && /^\s*-?\d+\s*$/.test(value) ? Number(value) : null;
const validDimensions = (width: number | null, height: number | null, minimum: number): boolean =>
  (width === null || width >= minimum && width <= 100_000) && (height === null || height >= minimum && height <= 100_000) &&
  (width === null || height === null || width * height <= 50_000_000);
const readingImage = (attributes: string): ReadingImage | null => {
  const src = readingImageSource(attributes);
  if (!src || attr(attributes, 'smilieid') !== null || /smiley\/|avatar|noavatar|static\/image\/common\/|discuz|community/i.test(src)) return null;
  const width = imageDimension(attr(attributes, 'width')), height = imageDimension(attr(attributes, 'height'));
  if (!validDimensions(width, height, 65)) return null;
  const url = readingImageUrl(src); if (url === null || url.length > 4096) return null;
  const altText = attr(attributes, 'alt')?.trim() || null;
  if (altText !== null && tooLong(altText, 4096)) return null;
  return { url, altText, width, height };
};
const safeAttachmentSegments = (path: string): boolean => path.split('/').every((segment) => {
  let decoded: string; try { decoded = decodeURIComponent(segment); } catch (error) { if (error instanceof URIError) return false; throw error; }
  return decoded !== '.' && decoded !== '..' && !/[\\/\s\u0000-\u001f\u007f?#:]/.test(decoded);
});
// A rejected image consumes its marker, unlike an unresolved non-image attachment.
type ReadingAttachments = Map<string, ReadingImage | null>;
const readingAttachments = (value: unknown, pid: string, tid: string, order?: string[]): ReadingAttachments | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const object = record(value);
  if (!order?.length) return undefined; if (order.length > 5000) projectionError('capped');
  const images: ReadingAttachments = new Map();
  for (const aid of order) {
    const entry = object[aid];
    if (!/^[1-9]\d{0,19}$/.test(aid) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const attachment = record(entry);
    if (scalar(attachment.isimage) !== '1') continue;
    if ([['aid', aid], ['pid', pid], ['tid', tid]].some(([name, expected]) => {
      const supplied = attachment[name!];
      return supplied !== undefined && supplied !== null && supplied !== '' && scalar(supplied) !== expected;
    })) continue;
    images.set(aid, null);
    // A public static image must not bypass a paid or read-permission attachment.
    if (['price', 'readperm'].some((name) => attachment[name] !== undefined && attachment[name] !== null && attachment[name] !== '' && scalar(attachment[name]) !== '0')) continue;
    const sourceBase = scalar(attachment.url); const base = readingImageUrl(sourceBase); const path = entity(scalar(attachment.attachment));
    if (!sourceBase || !base || !base.endsWith('/') || base.includes('?') || !safeAttachmentSegments(base.slice(base.indexOf('/', 'https://'.length))) || !path || path.startsWith('/') || !safeAttachmentSegments(path)) continue;
    const width = imageDimension(scalar(attachment.width)), height = imageDimension(scalar(attachment.height));
    if (!validDimensions(width, height, 1)) continue;
    const url = readingImageUrl(`${base}${path}`); if (url === null || url.length > 4096) continue;
    images.set(aid, { url, altText: null, width, height });
  }
  return images;
};
// Consume comments and quoted attributes whole, including an unterminated tail.
const commentPattern = /<!--[\s\S]*?(?:-->|$)/.source;
const tagPattern = /<\/?([a-z][a-z0-9:_-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'"<>])*)(?:>|"[^"]*$|'[^']*$)/.source;
const markupPattern = new RegExp(`${commentPattern}|${tagPattern}`, 'gi');
const markupTokens = () => new RegExp(markupPattern);
const referencePattern = new RegExp(`${tagPattern}|\\[(attach(?:img)?)\\]([1-9]\\d{0,19})\\[\\/\\3\\]`, 'gi');
const bodyPattern = new RegExp(`${commentPattern}|${referencePattern.source}`, 'gi');
const rawTextTags = ['script', 'style', 'noscript', 'textarea', 'title', 'iframe', 'xmp'];
const elementEnd = (html: string, tag: string, start: number): { innerEnd: number; end: number } => {
  const target = tag.toLowerCase();
  if (/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(target)) return { innerEnd: start, end: start };
  // Raw-text contents are not HTML: a literal comment opener cannot hide their end tag.
  if (rawTextTags.includes(target)) {
    const close = new RegExp(`</${target}\\s*>`, 'gi'); close.lastIndex = start;
    const match = close.exec(html); if (!match) return malformed();
    return { innerEnd: match.index, end: close.lastIndex };
  }
  const pattern = markupTokens(); pattern.lastIndex = start; let depth = 1;
  for (let m = pattern.exec(html); m; m = pattern.exec(html)) {
    const name = m[1]?.toLowerCase(); if (!name) continue;
    if (name !== target) {
      if (!m[0].startsWith('</') && rawTextTags.includes(name)) pattern.lastIndex = elementEnd(html, name, pattern.lastIndex).end;
      continue;
    }
    // A new anchor implicitly ends an unfinished anchor, but does not belong to it.
    if (target === 'a' && !m[0].startsWith('</')) return { innerEnd: m.index, end: m.index };
    if (m[0].startsWith('</')) depth--; else depth++;
    if (depth === 0) return { innerEnd: m.index, end: pattern.lastIndex };
  }
  if (target === 'a') return { innerEnd: html.length, end: html.length };
  return malformed();
};
const quoteNames = ['quote', 'blockquote', 'reply_wrap', 'reply_content'];
const signatureNames = ['signature', 'signatures', 'sign'];
const postUiNames = ['pstatus', 'attach_info'];
type PostMarkup = { tid: string; signature?: { html: string; attachments: ReadingAttachments | undefined }; reply?: string | null; rejectedImage?: boolean };
const readingBody = (html: string, pid: string, mode: 'body' | 'cover' | 'signature', attachments?: ReadingAttachments, markup?: PostMarkup): ReadingBlock[] => {
  const cover = mode === 'cover';
  const blocks: ReadingBlock[] = []; let index = 0; const seenImages = new Set<string>();
  const appendImage = (image: ReadingImage): void => {
    seenImages.add(image.url); blocks.push({ blockId: `post-${pid}-body-${++index}`, kind: 'image', ...image });
  };
  // References inside excluded quotes/signatures must not reappear as loose attachments.
  const referenced = new Set<string>(); const excludedImages = new Set<string>();
  const excludeReferences = (fragment: string): void => {
    if (!attachments?.size) return;
    // Inspect inert references only to prevent their resurrection as loose images.
    for (const ref of fragment.matchAll(referencePattern)) {
      if (ref[3]) {
        referenced.add(ref[4]!); const image = attachments.get(ref[4]!);
        if (image) excludedImages.add(image.url);
      } else if (ref[1]?.toLowerCase() === 'img' && !ref[0].startsWith('</')) {
        const src = readingImageSource(ref[2] ?? ''); const url = src ? readingImageUrl(src) : null;
        if (url) excludedImages.add(url);
      }
    }
  };
  const append = (fragment: string, quoted: boolean) => {
    for (const line of cover ? fragment.split(/\r\n?|\n|&#(?:0*(?:10|13)|x0*[ad]);/i) : [fragment]) {
      const value = text(line); if (value) blocks.push({ blockId: `post-${pid}-body-${++index}`, kind: quoted ? 'quote' : 'paragraph', text: value });
    }
  };
  const visit = (fragment: string, quoted: boolean, depth: number): void => {
    if (depth > 16) malformed();
    const tags = new RegExp(bodyPattern); let pending = ''; let offset = 0;
    for (let m = tags.exec(fragment); m; m = tags.exec(fragment)) {
      pending += fragment.slice(offset, m.index);
      if (m[0].startsWith('<!--')) { excludeReferences(m[0].slice(4)); offset = tags.lastIndex; continue; }
      if (m[3]) {
        referenced.add(m[4]!); const image = attachments?.get(m[4]!);
        if (image === undefined) pending += m[0];
        else if (image === null && markup) markup.rejectedImage = true;
        else if (image && !seenImages.has(image.url)) { append(pending, quoted); pending = ''; appendImage(image); }
        offset = tags.lastIndex; continue;
      }
      const tag = m[1]!.toLowerCase(); const attributes = m[2] ?? ''; const closing = m[0].startsWith('</');
      const classes = (attr(attributes, 'class') ?? '').split(/\s+/); const id = attr(attributes, 'id') ?? '';
      const isQuote = tag === 'blockquote' || quoteNames.some((name) => id === name || classes.includes(name)) || /quote/i.test(id);
      const isSignature = signatureNames.some((name) => id === name || classes.includes(name));
      const excluded = rawTextTags.includes(tag) || ['template', 'object'].includes(tag) || isSignature || /signature/i.test(id) ||
        postUiNames.some((name) => classes.includes(name));
      if (!closing && !excluded && tag === 'a' && (quoted || isQuote) && markup) {
        const href = attr(attributes, 'href'); const target = href && explicitPostLink(href, markup.tid);
        if (target) markup.reply = markup.reply === undefined || markup.reply === target.pid ? target.pid : null;
      }
      if (!closing && tag === 'img') {
        if (excluded || (isQuote && cover)) excludeReferences(m[0]);
        else {
          const image = readingImage(attributes);
          if (image && !seenImages.has(image.url)) { append(pending, quoted); pending = ''; appendImage(image); }
        }
      } else if (!closing && (excluded || isQuote)) {
        append(pending, quoted); pending = ''; const end = elementEnd(fragment, tag, tags.lastIndex);
        if (!excluded && !cover) visit(fragment.slice(tags.lastIndex, end.innerEnd), true, depth + 1);
        else {
          const inner = fragment.slice(tags.lastIndex, end.innerEnd);
          excludeReferences(inner);
          if (markup && !quoted && isSignature) markup.signature ??= { html: inner, attachments };
        }
        tags.lastIndex = end.end;
      } else if (['p', 'div', 'li', 'br', 'hr', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
        append(pending, quoted); pending = '';
      }
      offset = tags.lastIndex;
    }
    append(pending + fragment.slice(offset), quoted);
  };
  visit(html, false, 0);
  if (mode !== 'signature' && attachments) for (const [aid, image] of attachments) {
    if (!image || referenced.has(aid)) continue;
    if (!excludedImages.has(image.url) && !seenImages.has(image.url)) appendImage(image);
  }
  return blocks;
};
const postBody = (post: ReturnType<typeof readThread>['posts'][number], tid: string, cover = false, markup?: PostMarkup): ReadingBlock[] =>
  readingBody(post.message, post.pid, cover ? 'cover' : 'body', readingAttachments(post.raw.attachments, post.pid, tid, post.attachmentOrder), markup);
const originalPost = (data: ReturnType<typeof readThread>) => {
  const first = data.posts[0];
  return data.page === 1 && first?.authorId === data.ownerId && (first.floor === null || first.floor === 1) ? first : undefined;
};
const coverFrom = (data: ReturnType<typeof readThread>, originalBlocks?: ReadingBlock[]): { url: string; postId: string } | null => {
  // Independent 300X behavior: original post's first substantive image; later
  // owner images need nearby cover/illustration context, never reader replies.
  const original = originalPost(data);
  for (const post of data.posts) {
    if (post.authorId !== data.ownerId || !post.attachmentOrder && !/<img\b/i.test(post.message)) continue;
    const blocks = originalBlocks && post === original ? originalBlocks : postBody(post, scalar(data.thread.tid), true);
    for (let i = 0; i < blocks.length; i++) {
      const image = blocks[i]!; if (image.kind !== 'image') continue;
      if (post.pid === original?.pid) return { url: image.url, postId: post.pid };
      const before = blocks[i - 1], after = blocks[i + 1];
      const context = [image.altText ?? '', before && before.kind !== 'image' ? before.text.slice(-160) : '', after && after.kind !== 'image' ? after.text.slice(0, 160) : ''].join(' ');
      if (/封面|书影|書影|封绘|封繪|彩插|插图|插圖|cover|illustration/i.test(context) && !/图文无关|圖文無關|表情|截图|截圖|晒图|曬圖|闲聊|閒聊|梗图|梗圖|聊天|吐槽|感想/.test(context)) return { url: image.url, postId: post.pid };
    }
  }
  return null;
};
export const parseDetail = (response: string, remoteBookId: string) => {
  const data = readThread(response, remoteBookId, 1);
  const original = originalPost(data);
  const originalBlocks = original ? postBody(original, remoteBookId, true) : [];
  const metadata = articleTitle(data.title); const tags = new Set(metadata.tags);
  let intro = '', remaining = 240;
  for (const block of originalBlocks) {
    if (block.kind !== 'paragraph') continue;
    if (intro && remaining) { intro += ' '; remaining--; }
    for (let i = 0; remaining && i < block.text.length; remaining--) {
      const point = block.text.codePointAt(i)!;
      intro += String.fromCodePoint(point); i += point > 0xffff ? 2 : 1;
    }
    for (const tag of declaredTags(block.text) ?? []) if (tags.size < 128) tags.add(tag);
  }
  const updated = timestamp(data.thread.lastpost);
  return { summary: { sourceId: SOURCE_ID, remoteBookId, title: metadata.title, author: data.author,
    authorReference: { sourceId: SOURCE_ID, id: data.ownerId, name: data.author }, coverUrl: coverFrom(data, originalBlocks)?.url ?? null, canonicalUrl: `${ORIGIN}/thread-${remoteBookId}-1-1.html` },
    description: intro ? intro : null, tags: [...tags], status: null,
    lastUpdatedDate: updated?.slice(0, 10) ?? null, directoryAvailable: true };
};
export const buildDirectoryRequest = buildDetailRequest;
export const parseDirectory = (response: string, remoteBookId: string, projection?: 'forumCatalogue') => {
  const data = readThread(response, remoteBookId, 1);
  if (projection === 'forumCatalogue') {
    const { candidates, catalogueSource } = discoverForumCatalogue(data);
    if (catalogueSource !== null && candidates.length) return { sourceId: SOURCE_ID, remoteBookId,
      chapters: candidates.map((candidate) => ({ chapterId: candidate.entryId, title: candidate.label,
        url: `${ORIGIN}/forum.php?mod=redirect&goto=findpost&ptid=${remoteBookId}&pid=${candidate.startPid}`, volumeTitle: null })) };
  }
  // Legacy/nonforum consumers and absent author evidence retain physical pages.
  const chapters = Array.from({ length: data.pages }, (_, i) => ({ chapterId: `thread-${remoteBookId}-page-${i + 1}`, title: `第 ${i + 1} 页`,
    url: `${ORIGIN}/api/mobile/index.php?module=viewthread&version=1&tid=${remoteBookId}&page=${i + 1}`, volumeTitle: null }));
  return { sourceId: SOURCE_ID, remoteBookId, chapters };
};
const chapterPage = (remoteBookId: string, chapterId: string): number => {
  if (!/^\d{1,20}$/.test(remoteBookId)) fail('INVALID_BOOK_ID');
  const m = /^thread-(\d{1,20})-page-([1-9]\d{0,4})$/.exec(chapterId);
  if (!m) fail('INVALID_CHAPTER_ID'); if (m![1] !== remoteBookId) fail('CHAPTER_IDENTITY_MISMATCH'); return Number(m![2]);
};
export const buildChapterRequest = (url: string, remoteBookId: string, chapterId: string): NetworkRequest => {
  const page = chapterPage(remoteBookId, chapterId);
  if (!url.startsWith(`${ORIGIN}/`)) fail('ORIGIN_NOT_GRANTED');
  if (url !== `${ORIGIN}/api/mobile/index.php?module=viewthread&version=1&tid=${remoteBookId}&page=${page}`) fail('CHAPTER_IDENTITY_MISMATCH');
  return threadRequest(remoteBookId, page);
};
const readChapter = (response: string, remoteBookId: string, chapterId: string, maximum: number, mobile?: MobileData) => {
  const data = readThread(response, remoteBookId, chapterPage(remoteBookId, chapterId), mobile);
  const blocks = data.posts.flatMap((post) => {
    const markup: PostMarkup = { tid: remoteBookId };
    const content = postBody(post, remoteBookId, false, markup); if (!content.length) return [];
    if (content.some((block) => block.kind !== 'image' && tooLong(block.text, maximum))) projectionError('capped');
    return [{ blockId: `post-${post.pid}`, kind: 'post', postId: post.pid, authorId: post.authorId, authorName: post.authorName,
      floor: post.floor, createdAt: post.createdAt, replyToPostId: markup.reply ?? null, blocks: content }];
  });
  if (!blocks.length) fail('EMPTY_SOURCE_RESPONSE');
  // A page snapshot is readable in legacy ReaderDocument, but legacy calls have
  // no THREAD_PAGE provenance/modes/aliases/signature decoration. forum-v1 owns
  // those semantics; this producer does not assert a complete thread or span.
  return { sourceId: SOURCE_ID, remoteBookId, contentId: chapterId, revision: null, title: `${articleTitle(data.title).title} · 第 ${data.page} 页`, blocks };
};
export const parseChapter = (response: string, remoteBookId: string, chapterId: string, _fallbackTitle: string) => readChapter(response, remoteBookId, chapterId, 65536);
const resultScope = (html: string): string | null => body(html, ['threadlist', 'delform', 'slst', 'tl']);
const noMatches = (html: string): boolean => /没有(?:找到|相关|相關)|沒有(?:找到|相關)|无(?:搜索结果|主题)|無(?:搜尋結果|主題)|no (?:results|threads)|暂时没有|暫時沒有/i.test(text(html));
const parseItems = (html: string, r: SearchRequest): Summary[] => {
  const root = resultScope(html); if (root === null) { if (noMatches(html)) return []; malformed(); }
  const items: Summary[] = []; const seen = new Set<string>();
  for (const row of root!.matchAll(/<(li|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const scope = row[2] ?? ''; let identity: { id: string; title: string } | null = null;
    for (const link of scope.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const href = attr(link[1] ?? '', 'href'); const id = href ? tidFromHref(href) : null;
      if (!id) continue; const title = text(link[2] ?? '');
      if (!title || /^(?:\d+|下一[页頁]|查看完整版本|回复|回覆)$/.test(title)) continue;
      identity = { id, title }; break;
    }
    if (!identity) continue; if (seen.has(identity.id)) continue; seen.add(identity.id);
    const author = authorFrom(scope);
    if (r.kind === 'author' && author !== null && author.id !== r.authorId) malformed();
    const resolved = author ?? (r.kind === 'author' ? { id: r.authorId!, name: r.value.trim() } : null);
    items.push({ sourceId: SOURCE_ID, remoteBookId: identity.id, title: articleTitle(identity.title).title, author: resolved?.name ?? null, coverUrl: null, canonicalUrl: `${ORIGIN}/thread-${identity.id}-1-1.html`, ...(resolved ? { authorReference: { sourceId: SOURCE_ID, id: resolved.id, name: resolved.name } } : {}) });
  }
  if (!items.length && !noMatches(root!)) malformed(); return items;
};
const completeSearchResults = (html: string, r: SearchRequest, current: number, items: Summary[]): boolean => {
  if (r.kind === 'author' || r.cursor !== null || current !== 1 || !items.length || items.length > 100) return false;
  // This source-owned heading proves a small complete first page; a missing
  // paginator, a number in the query, or a partly recognized list never does.
  if (html.length > 2 * 1024 * 1024) return false;
  // Follow the bounded raw-source scanner convention used by ESJ's empty-list
  // proof: raw text is not markup, and activity is inherited through ancestors.
  const tag = /<(\/?)([a-z][a-z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/giy;
  const attribute = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  const stack: Array<{ name: string; active: boolean; proof: boolean }> = [];
  let box: { start: number; innerEnd: number; end: number } | null = null; let roots = 0; let boxes = 0;
  for (let at = 0; at < html.length;) {
    at = html.indexOf('<', at); if (at < 0) break;
    if (html.startsWith('<!--', at)) { const end = html.indexOf('-->', at + 4); if (end < 0) return false; at = end + 3; continue; }
    if (html.startsWith('<!', at) || html.startsWith('<?', at)) { const end = html.indexOf('>', at + 2); if (end < 0) return false; at = end + 1; continue; }
    tag.lastIndex = at; const element = tag.exec(html);
    if (!element) { if (/^<\/?[a-z]/i.test(html.slice(at, at + 3))) return false; at++; continue; }
    at = tag.lastIndex; const name = element[2]!.toLowerCase(); const raw = element[3]!;
    if (element[1]) {
      let index = stack.length - 1; while (index >= 0 && stack[index]!.name !== name) index--;
      if (index < 0) { if (box !== null && element.index < box.end) return false; continue; }
      while (stack.length - 1 > index) if (stack.pop()!.proof) return false;
      if (stack.pop()!.proof && raw.trim()) return false;
      continue;
    }
    const attributes: Record<string, string> = Object.create(null);
    for (let offset = 0; offset < raw.length;) {
      while (offset < raw.length && /\s/.test(raw[offset]!)) offset++;
      if (offset === raw.length || /^\/\s*$/.test(raw.slice(offset))) break;
      attribute.lastIndex = offset; const parsed = attribute.exec(raw); if (!parsed) return false;
      const key = parsed[1]!.toLowerCase(); const duplicate = Object.prototype.hasOwnProperty.call(attributes, key);
      if (duplicate && ['id', 'class', 'hidden', 'inert', 'style', 'aria-hidden', 'disabled', 'popover'].includes(key)) return false;
      if (!duplicate) attributes[key] = entity(parsed[2] ?? parsed[3] ?? parsed[4] ?? '');
      offset = attribute.lastIndex; if (offset < raw.length && !/\s/.test(raw[offset]!) && !/^\/\s*$/.test(raw.slice(offset))) return false;
    }
    const classes = (attributes.class ?? '').split(/\s+/);
    const voidElement = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name);
    const active = stack[stack.length - 1]?.active !== false && (voidElement || !/\/\s*$/.test(raw)) &&
      !/^(?:template|noscript|object|details|dialog)$/.test(name) &&
      !['hidden', 'inert', 'style', 'aria-hidden', 'disabled', 'popover'].some((key) => attributes[key] !== undefined) &&
      !classes.some((value) => /^(?:hidden(?:-.+)?|hide|d(?:-(?:sm|md|lg|xl|xxl))?-none|invisible|sr-only|visually-hidden|collapse)$/.test(value));
    if (['threadlist', 'delform', 'slst', 'tl'].some((value) => attributes.id === value || classes.includes(value))) roots++;
    if (classes.includes('threadlist_box')) {
      if (++boxes !== 1 || name !== 'div' || !active || !stack.some((node) => node.name === 'body') || !/^\s+class\s*=\s*(?:"threadlist_box"|'threadlist_box')\s*$/i.test(raw)) return false;
      box = { start: at, ...elementEnd(html, 'div', at) };
      for (const node of stack) node.proof = true;
    }
    const proof = box !== null && element.index < box.end;
    if (proof && !active) return false;
    if (name === 'plaintext') return false;
    if (/^(?:script|style|textarea|title|iframe|xmp|noembed|noframes)$/.test(name)) {
      if (proof) return false;
      const close = new RegExp(`</${name}\\b[^>]*>`, 'gi'); close.lastIndex = at;
      if (!close.exec(html)) return false; at = close.lastIndex; continue;
    }
    if (!voidElement) {
      if (stack.length >= 128) return false;
      stack.push({ name, active, proof });
    }
  }
  if (boxes !== 1 || roots !== 1 || box === null || stack.some((node) => node.proof)) return false;
  const scope = html.slice(box.start, box.innerEnd);
  const content = /^\s*<h2>\s*(?:结果|結果):\s*<em>\s*找到\s*“<span\s+class\s*=\s*(?:"emfont"|'emfont')\s*>[^<]*<\/span>”\s*相关内容\s+([1-9]\d{0,2})\s+个\s*<\/em>\s*<\/h2>\s*<div\s+class\s*=\s*(?:"threadlist\s+cl"|'threadlist\s+cl')\s*>([\s\S]*)<\/div>\s*$/i.exec(scope);
  // The site may rewrite query punctuation in this display-only span. Neither
  // its text nor numbers within it establish query identity or exhaustion.
  if (!content || Number(content[1]) !== items.length || resultScope(html) !== content[2]) return false;
  const root = content[2]!;
  if (/<(?:script|style|template|noscript)\b|<!--/i.test(root)) return false;
  const list = /^\s*<ul\s*>/i.exec(root); if (!list) return false;
  const listEnd = elementEnd(root, 'ul', list[0].length);
  if (root.slice(listEnd.end).trim()) return false;
  const rows = root.slice(list[0].length, listEnd.innerEnd); let offset = 0; let count = 0;
  while (rows.slice(offset).trim()) {
    const row = /^\s*<li\b([^>]*)>/i.exec(rows.slice(offset));
    if (!row || !/^\s+class\s*=\s*(?:"list"|'list')\s*$/i.test(row[1] ?? '')) return false;
    const rowStart = offset + row[0].length; const rowEnd = elementEnd(rows, 'li', rowStart);
    const item = items[count]; if (!item) return false;
    let identified = false;
    for (const link of rows.slice(rowStart, rowEnd.innerEnd).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const href = attr(link[1] ?? '', 'href'); const id = href ? tidFromHref(href) : null;
      if (!id) continue;
      if (id !== item.remoteBookId) return false;
      if (articleTitle(text(link[2] ?? '')).title === item.title) identified = true;
    }
    if (!identified) return false;
    count++; offset = rowEnd.end;
  }
  return count === items.length;
};
const pagination = (html: string, r: SearchRequest, current: number, searchId: string | null, items: Summary[]): number | null => {
  const pager = body(html, ['pg', 'page', 'pages']);
  if (pager === null) { if (!items.length && noMatches(html) || completeSearchResults(html, r, current, items)) return null; malformed(); }
  const later: number[] = []; let proof = false;
  for (const link of pager!.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(link[1] ?? '', 'href'); const p = href ? sameOriginPath(href) : null;
    const isNext = /下一[页頁]|next/i.test(text(link[2] ?? '')) || attr(link[1] ?? '', 'rel') === 'next';
    const matches = p !== null && (r.kind === 'author'
      ? /^\/home\.php\?/.test(p) && queryValue(p, 'uid') === r.authorId && queryValue(p, 'do') === 'thread'
      : /^\/search\.php\?/.test(p) && queryValue(p, 'searchid') === searchId);
    if (!matches) { if (isNext) malformed(); continue; }
    const n = queryValue(p!, 'page') ?? '1'; if (!/^\d{1,5}$/.test(n)) malformed(); const page = Number(n);
    if (page === current) proof = true; if (page > current) later.push(page);
    if (isNext && page !== current + 1) malformed();
  }
  if (later.length) return current + 1;
  if (!proof && !new RegExp(`(?:>|\\s)${current}(?:<|\\s|$)`).test(pager!)) malformed();
  return null;
};
const searchIdFrom = (html: string, finalUrl: string): string | null => {
  const ids = new Set<string>(); const final = queryValue(finalUrl, 'searchid'); if (final !== null) ids.add(final);
  for (const m of html.matchAll(/<a\b([^>]*)>/gi)) {
    const href = attr(m[1] ?? '', 'href'); const p = href ? sameOriginPath(href) : null;
    if (p && /^\/search\.php\?/.test(p)) { const id = queryValue(p, 'searchid'); if (id !== null) ids.add(id); }
  }
  if (ids.size > 1 || [...ids].some((id) => !/^\d{1,20}$/.test(id))) malformed();
  return [...ids][0] ?? null;
};
const searchMarkup = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
const searchForm = (markup: string): string | null => {
  const forms = [...markup.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].filter((form) => {
    const action = attr(form[1]!, 'action');
    return (action === null ? attr(form[1]!, 'id') === 'searchform' : sameOriginPath(action)?.split('?')[0] === '/search.php') &&
      /<input\b[^>]*\bname\s*=\s*["']srchtxt["']/i.test(form[2]!);
  });
  const named = forms.filter((form) => attr(form[1]!, 'id') === 'searchform');
  const candidates = named.length ? named : forms;
  return candidates.length === 1 ? candidates[0]![2]! : null;
};
const parseSearchStepCoreV1 = (html: string, finalUrl: string, r: SearchRequest, step: number) => domain(() => {
  validate(r); const path = sameOriginPath(finalUrl); if (!path) malformed();
  const id = directId(r);
  if (id) {
    if (step !== 0 || finalUrl !== `${ORIGIN}/api/mobile/index.php?module=viewthread&version=1&tid=${id}&page=1`) malformed();
    return pageResult(r, [parseDetail(html, id).summary], null);
  }
  const markup = searchMarkup(html);
  const matchingRoute = finalUrl.startsWith(`${ORIGIN}/`) && (r.kind === 'author'
    ? /^\/home\.php\?/.test(path!) && queryValue(path!, 'mod') === 'space' && queryValue(path!, 'uid') === r.authorId && queryValue(path!, 'do') === 'thread'
    : /^\/search\.php\?/.test(path!) && queryValue(path!, 'mod') === 'forum');
  ensure(html, r.cursor !== null, matchingRoute && closed(html) && (resultScope(markup) !== null || searchForm(markup) !== null));
  if (!matchingRoute) malformed();
  html = markup;
  const c = readCursor(r);
  if (r.kind === 'author') {
    authorGet(r, c.page); if (step !== 0 || Number(queryValue(path!, 'page') ?? '1') !== c.page) malformed();
    const items = parseItems(html, r); const next = pagination(html, r, c.page, null, items);
    return pageResult(r, items, next === null ? null : cursor(r, next));
  }
  if (r.cursor === null && step === 0) {
    if (path !== '/search.php?mod=forum') malformed();
    return { kind: 'request' as const, request: formQuery(html, r) };
  }
  if (step !== (r.cursor === null ? 1 : 0)) malformed();
  const searchId = searchIdFrom(html, finalUrl); if (searchId === null || c.searchId !== null && searchId !== c.searchId) expired();
  if (Number(queryValue(finalUrl, 'page') ?? '1') !== c.page) malformed();
  const items = parseItems(html, r); const next = pagination(html, r, c.page, searchId, items);
  return pageResult(r, items, next === null ? null : cursor(r, next, searchId));
});
export const classifyPage = (html: string, finalUrl?: string, operation = 'generic', remoteBookId?: string, chapterId?: string): string => {
  const search = ['search-v1', 'search', 'generic'].includes(operation);
  if (html.trimStart().startsWith('{')) {
    if (!finalUrl?.startsWith(`${ORIGIN}/api/mobile/index.php?`)) return 'malformed';
    const listModule = queryValue(finalUrl, 'module');
    try {
      if (operation === 'home' && listModule === 'forumdisplay') {
        const board = queryValue(finalUrl, 'fid') ?? ''; const type = queryValue(finalUrl, 'typeid') ?? 'all';
        const page = positive(queryValue(finalUrl, 'page'));
        const parsed = parseHomeV2Core(html, finalUrl, { schemaVersion: 2, sourceId: SOURCE_ID, requestId: 'classify',
          selectedFilters: { board, type }, cursor: page === 1 ? null : projectionCursor('home', `${board}/${type}`, page) });
        return 'kind' in parsed ? mobileClassification(parsed.code) : 'ok';
      }
      if (operation === 'account' && finalUrl === `${ORIGIN}/api/mobile/index.php?module=profile&version=1`) {
        const account = mobileAccount(mobileResponse(html, finalUrl, 'profile').variables);
        return account.state === 'anonymous' ? 'session-required' : account.account.id === null ? 'malformed' : 'ok';
      }
      if (operation === 'favorites' && listModule === 'myfavthread') {
        const page = favoritePage(mobileResponse(html, finalUrl, 'myfavthread').variables, finalUrl, positive(queryValue(finalUrl, 'page')));
        return page.membershipComplete || page.items.length > 0 || page.page < page.pages ? 'ok' : 'malformed';
      }
      const thread = /^\/api\/mobile\/index\.php\?module=viewthread&version=1&tid=([1-9]\d{0,19})&page=([1-9]\d{0,4})$/.exec(finalUrl.slice(ORIGIN.length));
      if (!thread || !search && !['detail', 'directory', 'chapter'].includes(operation)) return 'malformed';
      const tid = thread[1]!; const page = Number(thread[2]);
      if (remoteBookId != null ? tid !== remoteBookId : !search) return 'malformed';
      if (operation === 'chapter' ? !chapterId || chapterPage(tid, chapterId) !== page : page !== 1) return 'malformed';
      const mobile = mobileResponse(html, finalUrl, 'viewthread', 4194304);
      if (operation === 'chapter') readChapter(html, tid, chapterId!, 200000, mobile);
      else readThread(html, tid, page, mobile);
      return 'ok';
    } catch (error) { return readClassification(error); }
  }
  const path = finalUrl?.startsWith(`${ORIGIN}/`) && !/[\\\s\u0000-\u001f\u007f#]/.test(finalUrl) ? finalUrl.slice(ORIGIN.length) : '';
  const authorId = search && path.startsWith('/home.php?') && queryValue(path, 'mod') === 'space' && queryValue(path, 'do') === 'thread' ? queryValue(path, 'uid') : null;
  const forumSearch = search && path.startsWith('/search.php?') && queryValue(path, 'mod') === 'forum';
  const markup = searchMarkup(html);
  const c = remediation(html, closed(html) && (forumSearch || authorId !== null) && (resultScope(markup) !== null || searchForm(markup) !== null));
  if (c) return c;
  if (!closed(html) || !forumSearch && !/^[1-9]\d{0,19}$/.test(authorId ?? '')) return 'malformed';
  try {
    const page = positive(queryValue(path, 'page') ?? '1');
    const r: SearchRequest = { schemaVersion: 1, sourceId: SOURCE_ID, requestId: 'classify', kind: forumSearch ? 'keyword' : 'author',
      value: authorId ?? 'search', authorId, filters: {}, cursor: null };
    if (forumSearch && path === '/search.php?mod=forum') { formQuery(markup, r); return 'ok'; }
    const searchId = forumSearch ? searchIdFrom(markup, finalUrl!) : null;
    const items = parseItems(markup, r);
    if (forumSearch && searchId === null) return 'expired-cursor';
    pagination(markup, r, page, searchId, items);
    return 'ok';
  } catch (error) { return readClassification(error); }
};

const mobileClassification = (code: string): string => {
  if (code === 'login-required' || code === 'session-expired') return 'session-required';
  if (code === 'cursor-expired') return 'expired-cursor';
  if (code === 'unsupported') return 'access-denied';
  return ['verification-required', 'rate-limited', 'access-denied', 'method-rejected', 'server-unavailable', 'maintenance'].includes(code) ? code : 'malformed';
};
const readClassification = (error: unknown): string => {
  if (!(error instanceof SourceFailure)) throw error;
  if (error.message.startsWith('TSUYOMI_PROJECTION:')) return mobileClassification(error.message.slice(19));
  switch (error.message) {
    case 'EMPTY_SOURCE_RESPONSE': return 'empty-content';
    case 'SESSION_REQUIRED': return 'session-required';
    case 'VERIFICATION_REQUIRED': return 'verification-required';
    case 'ACCESS_DENIED': return 'access-denied';
    case 'TSUYOMI_SEARCH_RATE_LIMITED': return 'rate-limited';
    case 'TSUYOMI_SEARCH_CURSOR_EXPIRED': return 'expired-cursor';
    default: return 'malformed';
  }
};
// Host API 1.4 projections. Endpoint/field grammar is independently expressed
// from Hikari 928d16789ad12908a8a583ae7dc634570d8f49d7 yamibo_api/parser.
// Raw API fields are not authority: the host still admits origins, leases and
// account/book identity, verifies catalogue candidates and owns all writes.
type ProjectionRequest = { schemaVersion: number; sourceId: string; requestId: string };
type HomeRequestV2 = ProjectionRequest & { selectedFilters: Record<string, string>; cursor: string | null };
type PagingRequestV1 = ProjectionRequest & { cursor: string | null };
type FavoriteStateRequestV1 = ProjectionRequest & { bookId: string; accountId: string };
type ForumRequestV1 = ProjectionRequest & { remoteBookId: string; threadId: string; resolvedPhysicalPage: number | null; target: { kind: 'physicalPage'; page: number } | { kind: 'post'; pid: string } };
type ForumBoundaryRequestV1 = ProjectionRequest & { remoteBookId: string; threadId: string; ownerId: string; ownerPage: number };
const projectionError: (code: string) => never = (code) => fail(`TSUYOMI_PROJECTION:${code}`);
const projection = <T,>(r: ProjectionRequest, operation: () => T) => {
  try { return operation(); } catch (error) {
    if (!(error instanceof SourceFailure)) throw error;
    const legacyCodes: Record<string, string> = { MALFORMED_SOURCE_RESPONSE: 'malformed', CHAPTER_IDENTITY_MISMATCH: 'malformed', EMPTY_SOURCE_RESPONSE: 'empty-content',
      ORIGIN_NOT_GRANTED: 'access-denied', SESSION_REQUIRED: 'login-required', VERIFICATION_REQUIRED: 'verification-required' };
    const code = error.message.startsWith('TSUYOMI_PROJECTION:') ? error.message.slice(19) : legacyCodes[error.message];
    if (!code) throw error;
    return { kind: 'error' as const, sourceId: SOURCE_ID, requestId: r.requestId, code };
  }
};
const metadataResult = <T,>(result: T): T => { if (utf8Bytes(JSON.stringify(result)) > 262144) projectionError('capped'); return result; };
const exactKeys = (value: object, names: string[]): void => {
  const keys = Object.keys(value); if (keys.length !== names.length || keys.some((key) => !names.includes(key))) projectionError('invalid-input');
};
const projectionRequest = (r: ProjectionRequest, version: number, extra: string[] = []): void => {
  if (!r || typeof r !== 'object' || Array.isArray(r)) projectionError('invalid-input');
  exactKeys(r, ['schemaVersion', 'sourceId', 'requestId', ...extra]);
  if (r.schemaVersion !== version || r.sourceId !== SOURCE_ID || typeof r.requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(r.requestId)) projectionError('invalid-input');
};
const projectionText = (value: unknown, maximum: number): string => {
  if (typeof value !== 'string') malformed(); const result = text(value);
  if (!result || tooLong(result, maximum) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result)) malformed(); return result;
};
const nonnegative = (value: unknown): number => {
  const s = scalar(value); if (!/^\d+$/.test(s) || !Number.isSafeInteger(Number(s))) malformed(); return Number(s);
};
const validUnicode = (value: string): boolean => {
  for (let i = 0; i < value.length; i++) {
    const cp = value.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) { const next = value.charCodeAt(++i); if (!(next >= 0xdc00 && next <= 0xdfff)) return false; }
    else if (cp >= 0xdc00 && cp <= 0xdfff) return false;
  }
  return true;
};
const decodeJson = (raw: string): unknown => {
  try { return JSON.parse(raw); } catch (error) { if (error instanceof SyntaxError) return malformed(); throw error; }
};
// Keep only live object keys and physical attachment order. JSON.parse remains
// the syntax and tree owner; never copy or separately decode a message token.
const mobileEnvelope = (response: string, maximum: number) => {
  if (response.length > maximum || response.length * 3 > maximum && utf8Bytes(response) > maximum) projectionError('capped');
  const orders = new Map<number, string[]>();
  let at = 0;
  const space = () => { while (at < response.length && response.charCodeAt(at) <= 32) at++; };
  const stringEnd = (): boolean => {
    let escaped = false, high = false;
    while (at < response.length) {
      let unit = response.charCodeAt(at++);
      if (unit === 34) { if (high) malformed(); return escaped; }
      if (unit < 32) malformed();
      // A raw supplementary character is already a UTF-16 pair. A raw
      // surrogate must not borrow its other half from a JSON escape.
      if (unit >= 0xd800 && unit <= 0xdfff) {
        const low = response.charCodeAt(at++);
        if (high || unit >= 0xdc00 || !(low >= 0xdc00 && low <= 0xdfff)) malformed();
        continue;
      }
      if (unit === 92) {
        escaped = true;
        const escape = response[at++];
        if (escape === 'u') {
          unit = 0;
          for (let i = 0; i < 4; i++) {
            const c = response.charCodeAt(at++);
            const digit = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : malformed();
            unit = unit * 16 + digit;
          }
        } else if (!escape || !'"\\/bfnrt'.includes(escape)) malformed();
      }
      if (high !== (unit >= 0xdc00 && unit <= 0xdfff)) malformed();
      high = unit >= 0xd800 && unit <= 0xdbff;
    }
    return malformed();
  };
  type Role = 'root' | 'variables' | 'postlist' | 'post' | 'attachments' | null;
  const scan = (depth: number, role: Role, postIndex = -1): void => {
    space();
    const open = response[at++];
    if (open === '"') { stringEnd(); return; }
    if (open !== '{' && open !== '[') {
      if (!open || !'-0123456789tfn'.includes(open)) malformed();
      while (at < response.length && !',]}'.includes(response[at]!)) {
        if ('[{"'.includes(response[at]!)) malformed();
        at++;
      }
      return;
    }
    if (depth > 16) projectionError('capped');
    space();
    if (open === '[') {
      if (response[at] !== ']') {
        let index = 0;
        do {
          scan(depth + 1, role === 'postlist' ? 'post' : null, index++); space();
          if (response[at] !== ',') break;
          at++;
        } while (true);
      }
      if (response[at++] !== ']') malformed();
      return;
    }
    const keys = new Set<string>();
    if (response[at] !== '}') {
      do {
        space(); const start = at;
        if (response[at++] !== '"') malformed();
        const key = stringEnd() ? decodeJson(response.slice(start, at)) as string : response.slice(start + 1, at - 1);
        if (keys.has(key)) malformed(); keys.add(key);
        space(); if (response[at++] !== ':') malformed();
        const child = role === 'root' && key === 'Variables' ? 'variables'
          : role === 'variables' && key === 'postlist' ? 'postlist'
          : role === 'post' && key === 'attachments' ? 'attachments' : null;
        scan(depth + 1, child, postIndex); space();
        if (response[at] !== ',') break;
        at++;
      } while (true);
    }
    if (response[at++] !== '}') malformed();
    if (role === 'attachments' && keys.size) orders.set(postIndex, Array.from(keys));
  };
  scan(1, 'root'); space(); if (at !== response.length) malformed();
  return { envelope: record(decodeJson(response)), orders };
};
const projectionJson = (response: string, maximum: number): MobileData => {
  const { envelope, orders } = mobileEnvelope(response, maximum); const failure = mobileFailure(envelope);
  if (failure) projectionError(failure);
  return { variables: record(envelope.Variables), orders };
};
// Canonical failure codes and the source's fixed decoded mobile-message grammar
// share one classifier across projections and legacy thread consumers.
const MOBILE_FAILURE_CODES = ['login-required', 'session-expired', 'verification-required', 'rate-limited', 'method-rejected', 'maintenance', 'access-denied', 'server-unavailable', 'cursor-expired', 'unsupported'];
const MOBILE_CUSTOM_MISSING_BOARD = /^[A-Za-z]+:查无此区$/;
const mobileFailure = (envelope: JsonRecord): string | null => {
  if (envelope.Message === undefined) return null;
  const message = record(envelope.Message); const value = scalar(message.messageval); const description = scalar(message.messagestr);
  if (MOBILE_FAILURE_CODES.includes(value)) return value;
  if ((value === 'custom' || value.startsWith('custom/')) && MOBILE_CUSTOM_MISSING_BOARD.exec(description)?.[0] === description) {
    return !record(envelope.Variables).auth ? 'login-required' : 'unsupported';
  }
  const evidence = `${value} ${description}`;
  if (/seccode|captcha|verification|验证|驗證/i.test(evidence)) return 'verification-required';
  if (/session.*expired|会话.*过期|會話.*過期/i.test(evidence)) return 'session-expired';
  if (/not_loggedin|login|登录|登入/i.test(evidence)) return 'login-required';
  if (/rate|too.*frequent|频繁|頻繁/i.test(evidence)) return 'rate-limited';
  if (/method|方法/i.test(evidence)) return 'method-rejected';
  if (/maintenance|closed|维护|維護/i.test(evidence)) return 'maintenance';
  if (/permission|nopermission|denied|权限|權限/i.test(evidence)) return 'access-denied';
  if (/server|服务器|伺服器/i.test(evidence)) return 'server-unavailable';
  return malformed();
};
const mobileResponse = (response: string, finalUrl: string, module: string, maximum = 262144, ownerFiltered = false, version: '1' | '4' = '1'): MobileData => {
  if (typeof finalUrl !== 'string' || finalUrl.length > 4096 || !finalUrl.startsWith(`${ORIGIN}/api/mobile/index.php?`) || /[\\\s\u0000-\u001f\u007f#]|%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(finalUrl)) projectionError('access-denied');
  const query = finalUrl.slice(finalUrl.indexOf('?') + 1).split('&'); const names = query.map((item) => item.split('=')[0]);
  const actualModule = queryValue(finalUrl, 'module');
  const allowed = actualModule === 'profile' ? ['module', 'version'] : actualModule === 'forumdisplay' ? ['module', 'version', 'fid', 'page', 'filter', 'typeid'] : actualModule === 'myfavthread' ? ['module', 'version', 'page'] : actualModule === 'viewthread' ? ['module', 'version', 'tid', 'page', ...(ownerFiltered ? ['authorid'] : [])] : [];
  if (!allowed.length || names.some((name) => !allowed.includes(name ?? '')) || new Set(names).size !== names.length || queryValue(finalUrl, 'version') !== version || actualModule !== module) malformed();
  if (actualModule === 'profile' && (version !== '1' || finalUrl !== `${ORIGIN}/api/mobile/index.php?module=profile&version=1`)) malformed();
  if (!response.trimStart().startsWith('{')) {
    const reason = remediation(response); if (reason) projectionError(reason === 'session-required' ? 'login-required' : reason === 'expired-cursor' ? 'cursor-expired' : reason);
    if (/maintenance|维护|維護/i.test(text(response))) projectionError('maintenance');
    malformed();
  }
  return projectionJson(response, maximum);
};
const apiGet = (values: Record<string, string>, version: '1' | '4' = '1'): NetworkRequest => ({ ...get('/api/mobile/index.php', pairs({ ...values, version })), headers: { Accept: 'application/json' } });
const BOARDS: Record<string, string> = { '49': '文学区', '55': '轻小说/译文区', '60': 'TXT小说区' };
// Saved finite board/type selections can build their first request without bootstrap I/O.
const homeSelection = (r: HomeRequestV2): { board: string; type: string } => {
  projectionRequest(r, 2, ['selectedFilters', 'cursor']);
  if (!r.selectedFilters || typeof r.selectedFilters !== 'object' || Array.isArray(r.selectedFilters) || Object.keys(r.selectedFilters).some((key) => !['board', 'type'].includes(key))) projectionError('invalid-input');
  if (Object.values(r.selectedFilters).some((value) => typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(value))) projectionError('invalid-input');
  const board = r.selectedFilters.board ?? '49', type = r.selectedFilters.type ?? 'all';
  if (typeof board !== 'string' || !Object.hasOwn(BOARDS, board) || typeof type !== 'string' || type !== 'all' && !/^[1-9]\d{0,19}$/.test(type)) projectionError('invalid-input');
  return { board, type };
};
const projectionCursor = (operation: string, bindingValue: string, page: number): string => `ym1:${operation}:${encodeURIComponent(bindingValue)}:${page}`;
const projectionPage = (cursorValue: string | null, operation: string, bindingValue: string): number => {
  if (cursorValue === null) return 1;
  if (typeof cursorValue !== 'string' || utf8Bytes(cursorValue) > 1024) projectionError('invalid-input');
  const prefix = `ym1:${operation}:${encodeURIComponent(bindingValue)}:`;
  if (!cursorValue.startsWith(prefix) || !/^[2-9]\d{0,4}$|^1\d{1,4}$/.test(cursorValue.slice(prefix.length))) projectionError('cursor-expired');
  return positive(cursorValue.slice(prefix.length));
};
export const buildHomeRequestV2 = (r: HomeRequestV2) => projection(r, () => {
  const { board, type } = homeSelection(r); const page = projectionPage(r.cursor, 'home', `${board}/${type}`);

  return apiGet({ module: 'forumdisplay', fid: board, page: String(page), ...(type === 'all' ? {} : { filter: 'typeid', typeid: type }) }, '4');
});
const summaryFrom = (item: JsonRecord, bookId: string, titleValue: unknown): Summary => {
  const title = articleTitle(projectionText(titleValue, 1024)).title; const authorValue = scalar(item.author).trim();
  const author = authorValue ? projectionText(authorValue, 256) : null;
  const authorId = item.authorid === undefined || scalar(item.authorid) === '0' || scalar(item.authorid) === '' ? null : numericId(item.authorid);
  return { sourceId: SOURCE_ID, remoteBookId: bookId, title, author, coverUrl: null, canonicalUrl: `${ORIGIN}/thread-${bookId}-1-1.html`,
    ...(author === null ? {} : { authorReference: { sourceId: SOURCE_ID, id: authorId, name: author } }) };
};
const parseHomeV2Core = (response: string, finalUrl: string, r: HomeRequestV2) => projection(r, () => {
  const { board, type } = homeSelection(r); const page = projectionPage(r.cursor, 'home', `${board}/${type}`);
  const { variables: v } = mobileResponse(response, finalUrl, 'forumdisplay', 262144, false, '4'); const forum = record(v.forum);
  if (numericId(forum.fid) !== board || queryValue(finalUrl, 'fid') !== board || positive(queryValue(finalUrl, 'page')) !== page || positive(v.page) !== page) malformed();
  if (type === 'all' ? queryValue(finalUrl, 'typeid') !== null || queryValue(finalUrl, 'filter') !== null : queryValue(finalUrl, 'typeid') !== type || queryValue(finalUrl, 'filter') !== 'typeid') malformed();
  const boardLabel = projectionText(forum.name, 128); const types = v.threadtypes === undefined ? {} : record(record(v.threadtypes).types);
  const typeOptions = Object.entries(types).map(([value, label]) => ({ value: numericId(value), label: projectionText(label, 128) }));
  if (typeOptions.length > 127) projectionError('capped');
  if (type !== 'all' && !typeOptions.some((option) => option.value === type)) projectionError('invalid-input');
  const raw = v.forum_threadlist; if (!Array.isArray(raw)) malformed(); if (raw.length > 100) projectionError('capped');
  const seen = new Set<string>();
  const items = raw.map((value) => {
    const item = record(value); const tid = numericId(item.tid); if (seen.has(tid) || item.fid !== undefined && scalar(item.fid) !== board) malformed(); seen.add(tid);
    const displayOrder = nonnegative(item.displayorder), digest = nonnegative(item.digest);
    const summary = summaryFrom(item, tid, item.subject ?? item.title); const typeId = item.typeid === undefined || scalar(item.typeid) === '0' || scalar(item.typeid) === '' ? null : numericId(item.typeid);
    const typeLabel = typeId === null ? null : typeOptions.find((option) => option.value === typeId)?.label ?? null;
    if (type !== 'all' && typeId !== type) malformed();
    return { summary, thread: { threadId: tid, authorReference: summary.authorReference ?? null, boardId: board, boardLabel,
      typeId, typeLabel, replyCount: item.replies === undefined ? null : nonnegative(item.replies), viewCount: item.views === undefined ? null : nonnegative(item.views),
      lastActivity: timestamp(item.dblastpost), pinned: displayOrder > 0,
      digest: digest > 0 } };
  });
  const perPage = positive(v.tpp, 100); const count = nonnegative(forum.threads); const pages = Math.max(1, Math.ceil(count / perPage));
  if (pages > 99999) projectionError('capped');
  if (page > pages) malformed();
  // Filtered pages use the site's returned window: a short window or the
  // board's final physical page is terminal, without discarding valid items.
  if (type === 'all' && raw.length < Math.min(perPage, Math.max(0, count - (page - 1) * perPage))) projectionError('incomplete');
  const complete = page === pages || type !== 'all' && raw.length < perPage;
  const nextCursor = complete ? null : projectionCursor('home', `${board}/${type}`, page + 1);
  const filters = [{ id: 'board', label: '版块', options: Object.entries(BOARDS).map(([value, label]) => ({ value, label: value === board ? boardLabel : label })), defaultValue: '49', resetFilters: ['type'] },
    { id: 'type', label: '主题分类', options: [{ value: 'all', label: '全部' }, ...typeOptions], defaultValue: 'all' }];

  return metadataResult({ schemaVersion: 2, sourceId: SOURCE_ID, requestId: r.requestId, title: boardLabel, filters, selectedFilters: { ...r.selectedFilters },
    sections: [{ id: `board-${board}`, title: boardLabel, items }], features: [], tagReferences: [], nextCursor, complete });
});
const mobileAccount = (v: JsonRecord) => {
  const member = v.member === undefined ? null : record(v.member);
  if (v.member_uid !== undefined && member?.uid !== undefined && scalar(v.member_uid) !== scalar(member.uid)) malformed();
  const idValue = v.member_uid ?? member?.uid; const nameValue = v.member_username ?? v.member_username_encode ?? v.username ?? member?.username ?? member?.member_username;
  if (scalar(idValue) === '0' && (nameValue === undefined || scalar(nameValue).trim() === '')) return { state: 'anonymous' as const, account: null };
  if (nameValue === undefined || !scalar(nameValue).trim()) projectionError('incomplete');
  const id = idValue === undefined || scalar(idValue) === '' ? null : numericId(idValue);
  return { state: 'authenticated' as const, account: { id, displayName: projectionText(nameValue, 256) } };
};
export const parseAccountV1 = (response: string, finalUrl: string, r: ProjectionRequest) => projection(r, () => {
  projectionRequest(r, 1); const { variables: v } = mobileResponse(response, finalUrl, typeof finalUrl === 'string' && queryValue(finalUrl, 'module') === 'myfavthread' ? 'myfavthread' : 'profile');
  return { schemaVersion: 1, sourceId: SOURCE_ID, requestId: r.requestId, ...mobileAccount(v) };
});
const favoritePage = (v: JsonRecord, finalUrl: string, page: number) => {
  const status = mobileAccount(v);
  if (status.state !== 'authenticated') projectionError('login-required'); if (!status.account!.id) projectionError('incomplete');
  if (positive(queryValue(finalUrl, 'page')) !== page || v.page !== undefined && positive(v.page) !== page) malformed();
  const count = nonnegative(v.count), perPage = positive(v.perpage, 100), pages = Math.max(1, Math.ceil(count / perPage));
  if (pages > 99999) projectionError('capped');
  if (page > pages) malformed(); if (!Array.isArray(v.list)) malformed(); const list = v.list as unknown[];
  if (list.length > 100) projectionError('capped');
  let membershipComplete = list.length === Math.min(perPage, Math.max(0, count - (page - 1) * perPage));
  const seen = new Set<string>(), records = new Set<string>();
  const items = list.flatMap((value) => {
    const item = record(value); const id = scalar(item.id ?? item.tid); const title = item.title ?? item.subject;
    if (!/^[1-9]\d{0,19}$/.test(id) || typeof title !== 'string' || !text(title).trim()) { membershipComplete = false; return []; }
    const tid = numericId(id);
    if (item.id !== undefined && item.tid !== undefined && scalar(item.id) !== scalar(item.tid) || seen.has(tid)) malformed(); seen.add(tid);
    if (item.uid !== undefined && numericId(item.uid) !== status.account!.id) projectionError('access-denied');
    const recordValue = item.favid ?? item.favId; const recordId = recordValue === undefined || scalar(recordValue) === '' ? null : numericId(recordValue);
    if (item.favid !== undefined && item.favId !== undefined && scalar(item.favid) !== scalar(item.favId)) malformed();
    if (recordId !== null) { if (records.has(recordId)) malformed(); records.add(recordId); }
    // The listed last-activity time is the item's own update information; the host compares it.
    const listed = scalar(item.lastpost) || scalar(item.dateline);
    if (listed && !/^\d{1,20}$/.test(listed)) malformed();
    return [{ summary: summaryFrom(item, tid, title), recordId, metadataRevision: listed ? `yamibo1:${listed}` : null }];
  });
  return { accountId: status.account!.id!, items, count, page, pages, membershipComplete };
};
const parseFavoritesPageV1Core = (response: string, finalUrl: string, r: PagingRequestV1) => projection(r, () => {
  projectionRequest(r, 1, ['cursor']);
  // The cursor additionally binds stable account identity to the continuation.
  const { variables: v } = mobileResponse(response, finalUrl, 'myfavthread'); const status = mobileAccount(v);
  if (status.state !== 'authenticated') projectionError('login-required'); if (!status.account!.id) projectionError('incomplete');
  const page = projectionPage(r.cursor, 'favorites', status.account!.id!); const data = favoritePage(v, finalUrl, page);
  const complete = page === data.pages;
  return metadataResult({ schemaVersion: 1, sourceId: SOURCE_ID, requestId: r.requestId, accountId: data.accountId, topology: 'flat' as const, items: data.items,
    nextCursor: complete ? null : projectionCursor('favorites', data.accountId, page + 1), complete, membershipComplete: data.membershipComplete });
});
export const parseFavoriteStateV1 = (response: string, finalUrl: string, r: FavoriteStateRequestV1) => projection(r, () => {
  projectionRequest(r, 1, ['bookId', 'accountId']);
  if (typeof r.bookId !== 'string' || !/^[1-9]\d{0,19}$/.test(r.bookId) || typeof r.accountId !== 'string' || !/^[1-9]\d{0,19}$/.test(r.accountId)) projectionError('invalid-input');
  const { variables: v } = mobileResponse(response, finalUrl, 'myfavthread'); const page = positive(queryValue(finalUrl, 'page')); const data = favoritePage(v, finalUrl, page);
  if (data.accountId !== r.accountId) projectionError('access-denied');
  const base = { sourceId: SOURCE_ID, requestId: r.requestId, bookId: r.bookId, accountId: r.accountId };
  const match = data.items.find((item) => item.summary.remoteBookId === r.bookId);
  // Missing record identity cannot authorize an account/book-bound mutation.
  if (match && match.recordId === null) return { ...base, observedPresent: null, recordId: null, complete: false };
  if (!match && !data.membershipComplete) projectionError('incomplete');
  if (!match && (page !== 1 || data.pages !== 1)) return { ...base, observedPresent: null, recordId: null, complete: false };
  return { ...base, observedPresent: !!match, recordId: match?.recordId ?? null, complete: true };
});
const forumRequest = (r: ForumRequestV1): void => {
  projectionRequest(r, 1, ['remoteBookId', 'threadId', 'target', 'resolvedPhysicalPage']);
  if (typeof r.remoteBookId !== 'string' || !/^[1-9]\d{0,19}$/.test(r.remoteBookId) || r.threadId !== r.remoteBookId || !r.target || typeof r.target !== 'object' || Array.isArray(r.target)) projectionError('invalid-input');
  if (r.resolvedPhysicalPage !== null && (!Number.isSafeInteger(r.resolvedPhysicalPage) || r.resolvedPhysicalPage < 1 || r.resolvedPhysicalPage > 1000000000)) projectionError('invalid-input');
  if (r.target.kind === 'physicalPage') {
    exactKeys(r.target, ['kind', 'page']);
    if (r.resolvedPhysicalPage !== null || !Number.isSafeInteger(r.target.page) || r.target.page < 1 || r.target.page > 1000000000) projectionError('invalid-input');
  } else if (r.target.kind === 'post') {
    exactKeys(r.target, ['kind', 'pid']); if (typeof r.target.pid !== 'string' || !/^[1-9]\d{0,19}$/.test(r.target.pid)) projectionError('invalid-input');
  } else projectionError('invalid-input');
};
export const buildForumPageRequestV1 = (r: ForumRequestV1) => projection(r, () => {
  forumRequest(r);
  if (r.target.kind === 'post' && r.resolvedPhysicalPage === null) return get('/forum.php', pairs({ mod: 'redirect', goto: 'findpost', ptid: r.threadId, pid: r.target.pid }));
  const page = r.target.kind === 'physicalPage' ? r.target.page : r.resolvedPhysicalPage;
  if (page === null) projectionError('invalid-input'); if (page > 99999) projectionError('capped');
  return threadRequest(r.threadId, page);
});
const canonicalBlocks = (blocks: ReadingBlock[], decoration = false): JsonRecord[] => blocks.map((block) => {
  const id = decoration ? block.blockId.replace('-body-', '-signature-') : block.blockId;
  if (block.kind !== 'image') { if (tooLong(block.text, 200000)) projectionError('capped'); return { id, kind: block.kind, text: block.text }; }
  return { id, kind: 'image', resource: publicMedia(block.url), ...(block.altText === null ? {} : { altText: block.altText }), ...(block.width === null ? {} : { width: block.width }), ...(block.height === null ? {} : { height: block.height }) };
});
// Small synchronous SHA-256 implementation: QuickJS has no WebCrypto/imports.
// Digest normalized canonical Post blocks, never a fake all-zero placeholder.
const SHA256_ROUND_CONSTANTS = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
const digest256 = (value: string): string => {
  const hash = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]; const words = new Array<number>(64);
  const rotate = (n: number, b: number): number => n >>> b | n << 32 - b;
  const compress = () => {
    for (let i = 16; i < 64; i++) { const a = words[i - 15]!, b = words[i - 2]!; words[i] = ((rotate(a, 7) ^ rotate(a, 18) ^ a >>> 3) + words[i - 16]! + (rotate(b, 17) ^ rotate(b, 19) ^ b >>> 10) + words[i - 7]!) | 0; }
    let [a,b,c,d,e,f,g,h] = hash as [number,number,number,number,number,number,number,number];
    for (let i = 0; i < 64; i++) { const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + (e & f ^ ~e & g) + SHA256_ROUND_CONSTANTS[i]! + words[i]!) | 0;
      const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + (a & b ^ a & c ^ b & c)) | 0; h=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0; }
    hash[0] = hash[0]! + a | 0; hash[1] = hash[1]! + b | 0;
    hash[2] = hash[2]! + c | 0; hash[3] = hash[3]! + d | 0;
    hash[4] = hash[4]! + e | 0; hash[5] = hash[5]! + f | 0;
    hash[6] = hash[6]! + g | 0; hash[7] = hash[7]! + h | 0;
  };
  // Feed UTF-8 directly into the first 16 big-endian schedule words.
  let length = 0, word = 0;
  const put = (byte: number) => {
    word = word << 8 | byte;
    if ((++length & 3) !== 0) return;
    words[((length - 1) & 63) >> 2] = word;
    if ((length & 63) === 0) compress();
  };
  for (let i = 0; i < value.length; i++) {
    const cp = value.codePointAt(i)!;
    if (cp < 128) { put(cp); continue; }
    if (cp < 2048) put(192 | cp >> 6);
    else {
      if (cp < 65536) put(224 | cp >> 12);
      else { i++; put(240 | cp >> 18); put(128 | cp >> 12 & 63); }
      put(128 | cp >> 6 & 63);
    }
    put(128 | cp & 63);
  }
  const bitLength = length * 8; put(128); while ((length & 63) !== 56) put(0);
  for (let i = 7; i >= 0; i--) put(Math.floor(bitLength / 2 ** (i * 8)) & 255);
  return hash.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
};
const discoveryMarkers = [...quoteNames, ...signatureNames, ...postUiNames];
const discoveryMarker = (attributes: string): boolean => {
  const classes = (attr(attributes, 'class') ?? '').toLowerCase(); const id = (attr(attributes, 'id') ?? '').toLowerCase();
  return /quote|signature|avatar|pstatus|post-actions|post_action|postaction/.test(`${id} ${classes}`) ||
    discoveryMarkers.includes(id) || classes.split(/\s+/).some((name) => discoveryMarkers.includes(name));
};
const discoveryBody = (html: string, inlineStory = false): string => {
  // Quotes, signatures and source UI cannot nominate owner catalogue starts.
  const tags = markupTokens(); let result = '', offset = 0;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    if (m[0].startsWith('</')) continue;
    const tag = m[1]?.toLowerCase();
    if (tag) {
      // Let discoveryLinks see even inert anchor boundaries so they cancel an unfinished predecessor.
      if (tag === 'a' && !inlineStory) continue;
      const excluded = rawTextTags.includes(tag) || ['template', 'object', 'blockquote'].includes(tag) ||
        inlineStory && ['a', 'nav', 'header', 'label'].includes(tag) || discoveryMarker(m[2]!);
      if (!excluded) continue;
      tags.lastIndex = elementEnd(html, tag, tags.lastIndex).end;
    }
    // A comment cannot nominate links, but its gap is not proof of a contiguous grid.
    result += html.slice(offset, m.index) + '<!---->'; offset = tags.lastIndex;
  }
  return result + html.slice(offset);
};
const discoveryText = (html: string): string => entity(html.replace(markupTokens(), (_, tag: string | undefined) => tag ? ' ' : '')).replace(/\s+/g, ' ').trim();
function* discoveryLinks(html: string) {
  // Match only real anchor tokens. A new opening anchor supersedes an unclosed one.
  const tags = markupTokens(); let open: RegExpExecArray | null = null;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    if (m[1]?.toLowerCase() !== 'a') continue;
    if (!m[0].startsWith('</')) { open = discoveryMarker(m[2]!) ? null : m; continue; }
    if (!open) continue;
    yield { start: open.index, end: tags.lastIndex, href: attr(open[2]!, 'href'),
      label: discoveryText(html.slice(open.index + open[0].length, m.index)) };
    open = null;
  }
}
const explicitPostLink = (href: string, threadId: string): { pid: string; page: number | null } | null => {
  const fragmentOnly = /^#pid([1-9]\d{0,19})$/.exec(href); if (fragmentOnly) return { pid: fragmentOnly[1]!, page: null };
  const path = sameOriginPath(href); if (!path || /[\\\s\u0000-\u001f\u007f]/.test(path)) return null;
  const parts = /^([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(path); if (!parts) return null;
  const pathMatch = /^\/thread-([1-9]\d{0,19})-([1-9]\d{0,9})-1\.html$/.exec(parts[1]!);
  if (pathMatch ? parts[2] !== undefined : parts[1] !== '/forum.php') return null;
  const query: Record<string, string> = Object.create(null);
  if (parts[2] !== undefined) for (const item of parts[2].split('&')) {
    const separator = item.indexOf('='); const name = separator < 0 ? item : item.slice(0, separator);
    if (name === 'authorid' || Object.hasOwn(query, name)) return null;
    try { query[name] = separator < 0 ? '' : decodeURIComponent(item.slice(separator + 1).replace(/\+/g, ' ')); }
    catch (error) { if (error instanceof URIError) return null; throw error; }
  }
  if (!pathMatch && query.mod !== 'viewthread' && !(query.mod === 'redirect' && query.goto === 'findpost')) return null;
  const tids = [pathMatch?.[1], query.tid, query.ptid].filter((value): value is string => value !== undefined);
  if (!tids.length || tids.some((value) => value !== threadId)) return null;
  const anchorPid = parts[3]?.match(/^pid([1-9]\d{0,19})$/)?.[1];
  const pids = [query.pid, anchorPid].filter((value): value is string => value !== undefined);
  if (!pids.length || pids.some((value) => value !== pids[0] || !/^[1-9]\d{0,19}$/.test(value))) return null;
  const pages = [pathMatch?.[2], query.page].filter((value): value is string => value !== undefined);
  if (pages.some((value) => !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 1000000000 || value !== pages[0])) return null;
  return { pid: pids[0]!, page: pages.length ? Number(pages[0]) : null };
};
type ForumCatalogueEntry = { entryId: string; label: string; contentId: string; physicalPage: number; order: number; selectionRole: 'canonical' | 'alias'; postId?: string };
type ForumCandidate = { entryId: string; label: string; startPid: string; provenancePostId: string; displayOrder: number };
const catalogueOrdinal = (label: string): { number: number; unit: string } | null => {
  const match = /^(?:第\s*)?([1-9][0-9]{0,8}|十[一二三四五六七八九]?|[一二三四五六七八九])\s*(章|话|話|回)/.exec(label);
  if (!match) return null;
  const numeral = match[1]!; const digit = (value: string): number => '一二三四五六七八九'.indexOf(value) + 1;
  const number = /^[0-9]/.test(numeral) ? Number(numeral) : numeral[0] === '十' ? 10 + (numeral.length === 2 ? digit(numeral[1]!) : 0) : digit(numeral);
  return { number, unit: match[2]!.replace('話', '话') };
};
const orderCatalogueTables = (html: string, candidates: ForumCandidate[], positions: number[]): void => {
  // Interpret only a rectangular, nonnested table with one numbered candidate
  // per occupied cell. Empty padding cells are allowed; ambiguous layouts stay authored.
  const tokens = markupTokens();
  let depth = 0, valid = true, cellStart = 0, candidateIndex = 0, cellCount = 0;
  let stack: string[] = [], rows: Array<Array<number | null>> = [], row: Array<number | null> = [];
  const finish = (): void => {
    if (!valid || stack.length || rows.length < 2 || rows[0]!.length < 2 || rows.some((cells) => cells.length !== rows[0]!.length)) return;
    const slots = rows.flat().filter((index): index is number => index !== null);
    const ordinals = slots.map((index) => catalogueOrdinal(candidates[index]!.label));
    if (ordinals.some((ordinal) => ordinal === null || ordinal.unit !== ordinals[0]!.unit) || new Set(ordinals.map((ordinal) => ordinal!.number)).size !== slots.length) return;
    const numbers = new Map(slots.map((index, offset) => [index, ordinals[offset]!.number]));
    const ascending = (indices: number[]): boolean => indices.every((index, offset) => offset === 0 || numbers.get(indices[offset - 1]!)! < numbers.get(index)!);
    if (ascending(slots)) return;
    const columns: number[] = [];
    for (let column = 0; column < rows[0]!.length; column++) for (const cells of rows) if (cells[column] !== null) columns.push(cells[column]!);
    if (!ascending(columns)) return;
    const ordered = columns.map((index) => candidates[index]!);
    for (const [offset, index] of slots.entries()) candidates[index] = ordered[offset]!;
  };
  for (const token of html.matchAll(tokens)) {
    const name = token[1]?.toLowerCase(); if (!name) continue;
    const closing = token[0].startsWith('</');
    if (name === 'table') {
      if (!closing) {
        if (depth++ === 0) { valid = true; stack = ['table']; rows = []; row = []; cellCount = 0; } else valid = false;
      } else if (depth > 0 && --depth === 0) {
        if (stack.pop() !== 'table') valid = false;
        finish();
      }
      continue;
    }
    if (depth !== 1 || !valid) continue;
    const parent = stack[stack.length - 1];
    if (!['thead', 'tbody', 'tfoot', 'tr', 'td', 'th'].includes(name)) {
      if (parent !== 'td' && parent !== 'th') valid = false;
      continue;
    }
    if (closing) {
      if (stack.pop() !== name) { valid = false; continue; }
      if (name === 'td' || name === 'th') {
        while (candidateIndex < positions.length && positions[candidateIndex]! < cellStart) candidateIndex++;
        const first = candidateIndex;
        while (candidateIndex < positions.length && positions[candidateIndex]! < token.index!) candidateIndex++;
        const content = html.slice(cellStart, token.index);
        if (candidateIndex - first > 1 || candidateIndex === first && (discoveryText(content) || /<(?:a|img)\b/i.test(content)) ||
            candidateIndex > first && discoveryText(content) !== candidates[first]!.label) { valid = false; continue; }
        row.push(candidateIndex === first ? null : first);
      } else if (name === 'tr') { rows.push(row); row = []; }
    } else {
      const section = ['thead', 'tbody', 'tfoot'].includes(name);
      if (/\/\s*$/.test(token[2]!) || section && parent !== 'table' || name === 'tr' && !['table', 'thead', 'tbody', 'tfoot'].includes(parent!) ||
          (name === 'td' || name === 'th') && (parent !== 'tr' || /(?:^|\s)(?:rowspan|colspan)\b/i.test(token[2]!) || ++cellCount > 4096)) { valid = false; continue; }
      stack.push(name);
      if (name === 'td' || name === 'th') cellStart = token.index! + token[0].length;
    }
  }
  for (const [index, candidate] of candidates.entries()) candidate.displayOrder = index;
};
const orderCatalogueLineBoxes = (html: string, candidates: ForumCandidate[], positions: number[], ends: number[]): void => {
  // Mobile API bodies can flatten a presentation grid into div/br line boxes.
  // Only the complete candidate block, with otherwise empty gaps, proves rows.
  const rows: number[][] = [[0]];
  for (let index = 1; index < candidates.length; index++) {
    let boundary = false;
    const gap = html.slice(ends[index - 1]!, positions[index]!).replace(/<\/?div(?=[\s/>])(?:(?:"[^"]*"|'[^']*'|[^'">])*)>|<br(?=[\s/>])(?:(?:"[^"]*"|'[^']*'|[^'">])*)>/gi, () => { boundary = true; return ''; });
    if (entity(gap).trim()) return;
    if (boundary) rows.push([]);
    rows[rows.length - 1]!.push(index);
  }
  const width = rows[0]!.length;
  if (rows.length < 2 || width < 2 || rows.some((row, index) => row.length > width || index < rows.length - 1 && row.length !== width)) return;
  const ordinals = candidates.map((candidate) => catalogueOrdinal(candidate.label));
  if (ordinals.some((ordinal) => ordinal === null || ordinal.unit !== ordinals[0]!.unit) || new Set(ordinals.map((ordinal) => ordinal!.number)).size !== candidates.length) return;
  if (ordinals.every((ordinal, index) => index === 0 || ordinals[index - 1]!.number < ordinal!.number)) return;
  const columns: number[] = [];
  for (let column = 0; column < width; column++) for (const row of rows) if (row[column] !== undefined) columns.push(row[column]!);
  if (!columns.every((index, offset) => offset === 0 || ordinals[index]!.number === ordinals[columns[offset - 1]!]!.number + 1)) return;
  const ordered = columns.map((index) => candidates[index]!);
  for (const [index, candidate] of ordered.entries()) { candidates[index] = candidate; candidate.displayOrder = index; }
};
const discoverForumCatalogue = (data: ReturnType<typeof readThread>, catalogueEntries: ForumCatalogueEntry[] = []) => {
  const page = data.page, threadId = scalar(data.thread.tid), contentId = `thread-${threadId}-page-${page}`;
  type Candidate = ForumCandidate;
  type CatalogueSource = { kind: 'first' | 'listedSecond' | 'declaredFloorTwo'; postId: string; authorId: string; listedIndex: number; floor: number | null };
  let preferred: { candidates: Candidate[]; aliases: typeof catalogueEntries; catalogueSource: CatalogueSource } | null = null;
  // Scope is the raw public list, before displaced pinned replies are excluded
  // from physical content. Only scalar selected-source evidence leaves this parse.
  const discoveryPosts: Array<{ kind: CatalogueSource['kind']; post: typeof data.posts[number]; listedIndex: number }> = [];
  if (page === 1) {
    // Reference source-role selection uses number ?? floor; agreeing position
    // aliases remain independently enforced by readThread's stronger floor guard.
    const referenceFloor = (post: typeof data.posts[number]): string => scalar(post.raw.number ?? post.raw.floor).trim();
    const first = data.listedPosts[0]!;
    const qualifiedFirst = first.authorId === data.ownerId && (![first.raw.number, first.raw.floor].some((value) => scalar(value).trim() !== '') || referenceFloor(first) === '1');
    if (qualifiedFirst) discoveryPosts.push({ kind: 'first', post: first, listedIndex: 0 });
    const second = data.listedPosts[1];
    if (qualifiedFirst && second?.authorId === data.ownerId && referenceFloor(second) !== '2') discoveryPosts.push({ kind: 'listedSecond', post: second, listedIndex: 1 });
    const floorTwo = data.listedPosts.filter((post) => post.authorId === data.ownerId && referenceFloor(post) === '2');
    if (floorTwo.length === 1) discoveryPosts.push({ kind: 'declaredFloorTwo', post: floorTwo[0]!, listedIndex: data.listedPosts.indexOf(floorTwo[0]!) });
  }
  for (const { kind, post, listedIndex } of discoveryPosts) {
    const declaredFloor = scalar(post.raw.number ?? post.raw.floor).trim();
    const source = { candidates: [] as Candidate[], aliases: [] as typeof catalogueEntries,
      catalogueSource: { kind, postId: post.pid, authorId: post.authorId, listedIndex, floor: declaredFloor === '' ? null : Number(declaredFloor) } };
    const nominated = new Set<string>(); const html = discoveryBody(post.message);
    const positions: number[] = [], ends: number[] = []; let lastElevatorEnd = 0;
    for (const { start, end, href, label: rawLabel } of discoveryLinks(html)) {
      if (!href) continue; const target = explicitPostLink(href, threadId); if (!target) continue;
      lastElevatorEnd = end;
      if (nominated.has(target.pid) || !rawLabel) continue;
      const label = tooLong(rawLabel, 512) ? `${rawLabel.slice(0, pointEnd(rawLabel, 511)).trimEnd()}…` : rawLabel;
      const normalizedLabel = label.toLowerCase().replace(/[\s\[\]【】()（）:：_\-—]+/g, '');
      if (['更新说明', '更新說明', '更新通知', '更新公告', '补图', '補圖', '补图通知', '補圖通知', '闲聊', '閒聊', '聊天'].includes(normalizedLabel) || /^(?:正文(?:已)?(?:完结|完結|结束|結束)|全文完|全篇完)$/.test(label)) continue;
      if (target.page !== null && target.page > data.pages) continue;
      nominated.add(target.pid);
      if (source.candidates.length === 4096) projectionError('capped');
      source.candidates.push({ entryId: `candidate-${target.pid}`, label, startPid: target.pid, provenancePostId: post.pid, displayOrder: source.candidates.length });
      positions.push(start); ends.push(end);
      // A link alone cannot establish a physical alias: only an admitted PID
      // on THIS page, with an agreeing explicit page, proves the association.
      if (target.page === page && data.posts.some((observed) => observed.pid === target.pid)) source.aliases.push({ entryId: `pid-${target.pid}`, label, contentId, physicalPage: page,
        order: catalogueEntries.length + source.aliases.length, selectionRole: 'alias', ...{ postId: target.pid } });
    }
    if (source.candidates.length) {
      if (/<\/?table\b/i.test(html)) orderCatalogueTables(html, source.candidates, positions);
      else orderCatalogueLineBoxes(html, source.candidates, positions, ends);
      const firstOrdinal = kind === 'first' && !nominated.has(post.pid) && source.candidates.length < 4096
        ? catalogueOrdinal(source.candidates[0]!.label)
        : null;
      if (firstOrdinal?.number === 2) {
        // Only prose after the final elevator anchor can establish the inline
        // chapter. Introductions and directory notices before it are not story evidence.
        const paragraphs = readingBody(discoveryBody(html.slice(lastElevatorEnd), true), post.pid, 'cover')
          .flatMap((block) => block.kind === 'paragraph' ? [block.text.trim()] : [])
          .filter(Boolean);
        const headingIndex = paragraphs.findIndex((line) => {
          const ordinal = catalogueOrdinal(line);
          return ordinal !== null && ordinal.number === 1 && ordinal.unit === firstOrdinal.unit && !tooLong(line, 128);
        });
        const storyProse = headingIndex < 0 ? undefined : paragraphs[headingIndex + 1];
        if (storyProse !== undefined && catalogueOrdinal(storyProse) === null) {
          const label = paragraphs[headingIndex]!;
          source.candidates.unshift({
            entryId: `candidate-${post.pid}`,
            label,
            startPid: post.pid,
            provenancePostId: post.pid,
            displayOrder: 0,
          });
          source.candidates.forEach((candidate, index) => { candidate.displayOrder = index; });
          if (page === 1 && data.posts.some((observed) => observed.pid === post.pid)) {
            source.aliases.unshift({
              entryId: `pid-${post.pid}`,
              label,
              contentId,
              physicalPage: page,
              order: catalogueEntries.length,
              selectionRole: 'alias',
              postId: post.pid,
            });
            source.aliases.forEach((alias, index) => { alias.order = catalogueEntries.length + index; });
          }
        }
      }
    }
    if (source.candidates.length) { preferred = source; break; }
  }
  const sourceCandidates = preferred?.candidates ?? [];
  // Discuz chronology is source-owned interpretation, not independent physical proof.
  // Preserve authored display order and compare full decimal PIDs without Number loss.
  const chronologicalStarts = sourceCandidates.map(({ startPid }) => startPid).sort(compareDecimalIds);
  const nextStarts = new Map<string, string | null>();
  for (const [index, pid] of chronologicalStarts.entries()) nextStarts.set(pid, chronologicalStarts[index + 1] ?? null);
  const candidates = sourceCandidates.map((candidate) => ({ ...candidate, nextStartPid: nextStarts.get(candidate.startPid) ?? null }));
  const catalogueSource = candidates.length ? preferred!.catalogueSource : null;
  catalogueEntries.push(...preferred?.aliases ?? []);
  return { candidates, catalogueSource };
};
const forumBoundaryRequest = (r: ForumBoundaryRequestV1): void => {
  projectionRequest(r, 1, ['remoteBookId', 'threadId', 'ownerId', 'ownerPage']);
  if (!/^[1-9]\d{0,19}$/.test(r.remoteBookId) || r.threadId !== r.remoteBookId || !/^[1-9]\d{0,19}$/.test(r.ownerId) || !Number.isSafeInteger(r.ownerPage) || r.ownerPage < 1 || r.ownerPage > 99999) projectionError('invalid-input');
};
export const buildForumBoundaryRequestV1 = (r: ForumBoundaryRequestV1) => projection(r, () => {
  forumBoundaryRequest(r);
  return apiGet({ module: 'viewthread', tid: r.threadId, page: String(r.ownerPage), authorid: r.ownerId });
});
export const parseForumBoundaryV1 = (response: string, finalUrl: string, r: ForumBoundaryRequestV1) => projection(r, () => {
  forumBoundaryRequest(r);
  const { variables: v } = mobileResponse(response, finalUrl, 'viewthread', 4194304, true);
  const thread = record(v.thread);
  if (numericId(thread.tid) !== r.threadId || numericId(thread.authorid) !== r.ownerId) malformed();
  // An overall thread reply count cannot prove the filtered result's end. Yamibo's
  // owner-filtered response omits page/totalpage and instead rewrites its own
  // thread.replies to the filtered post count minus one; the derived total must
  // then match this page's actual post count, so the terminal page proves it.
  const totals = ['totalpage', 'totalPage', 'total_page', 'maxpage'].flatMap((key) => v[key] === undefined ? [] : [positive(v[key])]);
  const responsePage = v.page === undefined && (r.ownerPage === 1 || !totals.length) ? r.ownerPage : positive(v.page);
  if (queryValue(finalUrl, 'tid') !== r.threadId || queryValue(finalUrl, 'authorid') !== r.ownerId || positive(queryValue(finalUrl, 'page')) !== r.ownerPage || responsePage !== r.ownerPage) malformed();
  if (totals.some((total) => total !== totals[0]) || totals.length && r.ownerPage > totals[0]!) malformed();
  if (!Array.isArray(v.postlist) || !v.postlist.length) projectionError('incomplete');
  if (v.postlist.length > 2000) projectionError('capped');
  const posts = v.postlist.map((value) => record(value)); const pids = new Set<string>();
  let lastFloor = 0, maxFloor = 0; let lastFloorPid = '', reordered = false, allFloorsKnown = true;
  let originalFloor: number | null = null; const floors = new Set<number>();
  for (const post of posts) {
    agreeingAliases(post.pid, post.id);
    const pid = numericId(post.pid ?? post.id);
    // Out-of-contract numeric pin labels are not chronological floors. Retain
    // owner/PID evidence and select later-page ends in physical list order.
    agreeingAliases(post.number, post.position, post.floor);
    const label = scalar(post.number ?? post.position ?? post.floor);
    const pinnedFloor = /^\d+$/.test(label) && Number(label) > 1000000000;
    const floor = pinnedFloor ? null : postFloor(post);
    if (numericId(post.authorid) !== r.ownerId || post.tid !== undefined && numericId(post.tid) !== r.threadId || pids.has(pid) || floor !== null && (floors.has(floor) || floor === 1 && pids.size > 0)) malformed();
    // Owner post k has thread floor at least k; unknown/earlier floors cannot prove a later owner page.
    if (r.ownerPage > 1 && !pinnedFloor && (floor === null || floor <= (r.ownerPage - 1) * positive(v.ppp, 2000))) projectionError('incomplete');
    if (pids.size === 0) originalFloor = floor;
    pids.add(pid);
    if (floor === null) { if (!pinnedFloor) allFloorsKnown = false; }
    else {
      if (floor < lastFloor) reordered = true;
      floors.add(floor); lastFloor = floor;
      if (floor > maxFloor) { maxFloor = floor; lastFloorPid = pid; }
    }
  }
  if (reordered) {
    // Filtered owner floors are sparse, and pinned rows can reorder every
    // filtered page. Page identity and filtered membership counts remain proof.
    const filteredPosts = nonnegative(thread.replies) + 1, perPage = positive(v.ppp, 2000);
    const expectedPosts = Math.min(perPage, filteredPosts - (r.ownerPage - 1) * perPage);
    if (r.ownerPage === 1 && originalFloor !== 1 || !allFloorsKnown || posts.length !== expectedPosts ||
      totals.length && totals[0] !== Math.ceil(filteredPosts / perPage)) malformed();
  }
  let explicitPid: string | null = null;
  if (r.ownerPage === 1) {
    const original = posts[0]!;
    if (originalFloor !== null && originalFloor !== 1 || typeof original.message !== 'string') projectionError('incomplete');
    for (const { href, label } of discoveryLinks(discoveryBody(original.message))) {
      if (!/^(?:正文(?:已)?(?:完结|完結|结束|結束)|全文完|全篇完)$/.test(label)) continue;
      const target = href === null ? null : explicitPostLink(href, r.threadId);
      if (!target) projectionError('incomplete');
      if (explicitPid !== null && explicitPid !== target.pid) projectionError('incomplete');
      explicitPid = target.pid;
    }
  }
  let ownerPages = totals[0] ?? null;
  if (explicitPid === null && ownerPages === null) {
    const filteredPosts = nonnegative(thread.replies) + 1; const perPage = positive(v.ppp, 2000);
    ownerPages = Math.ceil(filteredPosts / perPage);
    if (ownerPages > 99999 || r.ownerPage > ownerPages) malformed();
    if (posts.length !== (r.ownerPage < ownerPages ? perPage : filteredPosts - (ownerPages - 1) * perPage)) projectionError('incomplete');
  }
  return { schemaVersion: 1, sourceId: SOURCE_ID, requestId: r.requestId, remoteBookId: r.remoteBookId, threadId: r.threadId, ownerId: r.ownerId,
    ownerPage: r.ownerPage, ownerPages, lastPid: explicitPid ?? (reordered && r.ownerPage === 1 ? lastFloorPid : numericId(posts[posts.length - 1]!.pid ?? posts[posts.length - 1]!.id)), kind: explicitPid === null ? 'lastOwner' : 'explicitEnd' };
});

// One resolution parse, no navigation/request recursion. The host validates
// this proof then issues a second request ID carrying resolvedPhysicalPage.
// `redirectLocation` is the host-observed, never-followed findpost HTTP Location.
export const parseForumPostResolutionV1 = (html: string, finalUrl: string, r: ForumRequestV1, redirectLocation?: string) => projection(r, () => {
  forumRequest(r); const target = r.target;
  if (target.kind !== 'post' || r.resolvedPhysicalPage !== null) projectionError('invalid-input');
  if (utf8Bytes(html) > 262144) projectionError('capped'); if (!validUnicode(html)) malformed();
  const safeUrl = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096 && value.startsWith(`${ORIGIN}/`) &&
    !/[\\\s\u0000-\u001f\u007f]|%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(value);
  // Parse raw HTTP URLs without HTML decoding, and never read query values from the fragment.
  const locationParts = (value: string) => {
    if (!safeUrl(value)) projectionError('access-denied');
    const parts = /^([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(value.slice(ORIGIN.length)); if (!parts) return malformed();
    const query: Record<string, string> = Object.create(null);
    if (parts[2] !== undefined) for (const item of parts[2].split('&')) {
      const pair = /^([a-z]+)=([^=]*)$/.exec(item); if (!pair || Object.hasOwn(query, pair[1]!)) return malformed();
      try { query[pair[1]!] = decodeURIComponent(pair[2]!.replace(/\+/g, ' ')); } catch (error) { if (error instanceof URIError) return malformed(); throw error; }
    }
    return { path: parts[1]!, query, fragment: parts[3] ?? null };
  };
  const final = locationParts(finalUrl); const locations: Array<ReturnType<typeof locationParts>> = [];
  if (redirectLocation !== undefined) locations.push(locationParts(redirectLocation));
  const reason = remediation(html); if (reason) projectionError(reason === 'session-required' ? 'login-required' : reason === 'expired-cursor' ? 'cursor-expired' : reason);
  if (redirectLocation === undefined && !closed(html)) malformed();
  if (final.query.mod === 'redirect') {
    const names = Object.keys(final.query);
    if (final.path !== '/forum.php' || final.fragment !== null || names.length !== 4 || names.some((name) => !['mod', 'goto', 'ptid', 'pid'].includes(name)) ||
      final.query.goto !== 'findpost' || final.query.ptid !== r.threadId || final.query.pid !== target.pid) malformed();
  } else if (redirectLocation !== undefined) malformed();
  else locations.push(final);
  // Only active HTML and executable inline script bodies can declare navigation.
  const markup = html.replace(/<!--[\s\S]*?(?:-->|$)/g, ''); const scripts: string[] = [];
  const containers = /<(script|style|template|noscript)\b([^>]*)>/gi; let active = '', offset = 0;
  for (let m = containers.exec(markup); m; m = containers.exec(markup)) {
    const end = elementEnd(markup, m[1]!, containers.lastIndex);
    if (m[1]!.toLowerCase() === 'script' && attr(m[2]!, 'src') === null &&
      ['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript'].includes((attr(m[2]!, 'type') ?? '').trim().toLowerCase())) scripts.push(markup.slice(containers.lastIndex, end.innerEnd));
    active += markup.slice(offset, m.index); offset = end.end; containers.lastIndex = end.end;
  }
  active += markup.slice(offset);
  const htmlLocation = (value: string): void => {
    const absolute = value.startsWith(`${ORIGIN}/`) || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(value) ? value : `${ORIGIN}${value.startsWith('/') ? '' : '/'}${value}`;
    locations.push(locationParts(absolute));
  };
  for (const m of active.matchAll(/<meta\b([^>]*)>/gi)) {
    if (attr(m[1]!, 'http-equiv')?.toLowerCase() !== 'refresh') continue;
    const content = attr(m[1]!, 'content') ?? ''; const location = /(?:^|;)\s*url\s*=\s*['"]?([^'"]+)/i.exec(content)?.[1];
    if (location) htmlLocation(location.trim());
  }
  for (const script of scripts) {
    // Preserve quoted URL literals while removing JS comments, including the // in https:// strings.
    const statements = script.replace(/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (token) => token.startsWith('/') ? ' ' : token);
    const assignment = /\s*(?:(?:window\.)?location(?:\.href)?\s*=\s*(['"])(.*?)\1|(?:window\.)?location\.(?:replace|assign)\(\s*(['"])(.*?)\3\s*\))\s*(?:;|$)/gy;
    const declared: string[] = []; let consumed = 0;
    for (let m = assignment.exec(statements); m; m = assignment.exec(statements)) { declared.push((m[2] ?? m[4]!).replace(/\\\//g, '/').replace(/\\x26/gi, '&')); consumed = assignment.lastIndex; }
    if (!statements.slice(consumed).trim()) for (const value of declared) htmlLocation(value);
  }
  let physicalPage: number | null = null;
  for (const location of locations) {
    const { path, query, fragment } = location; const names = Object.keys(query);
    const threadPath = /^\/thread-([1-9]\d{0,19})-([1-9]\d{0,9})-1\.html$/.exec(path);
    if (threadPath ? names.length !== 0 || threadPath[1] !== r.threadId : path !== '/forum.php' || query.mod !== 'viewthread' || query.tid !== r.threadId || names.some((name) => !['mod', 'tid', 'page', 'pid', 'extra', 'mobile'].includes(name))) malformed();
    // Like direct book URLs, mobile selects presentation only; it never changes the native follow-up GET.
    if (query.mobile !== undefined && !/^[12]$/.test(query.mobile)) malformed();
    const page = threadPath?.[2] ?? query.page; const fragmentPid = fragment === null ? null : /^pid([1-9]\d{0,19})$/.exec(fragment)?.[1];
    if (fragment !== null && !fragmentPid || query.pid !== undefined && query.pid !== target.pid || (fragmentPid ?? query.pid) !== target.pid ||
      !page || !/^[1-9]\d{0,9}$/.test(page) || Number(page) > 1000000000) malformed();
    if (physicalPage !== null && physicalPage !== Number(page)) malformed(); physicalPage = Number(page);
  }
  if (physicalPage === null) projectionError('incomplete');
  return { schemaVersion: 1, sourceId: SOURCE_ID, requestId: r.requestId, threadId: r.threadId, pid: target.pid, physicalPage };
});
const parseForumPage = (response: string, finalUrl: string, r: ForumRequestV1, pageVersion: 2 | 3) => projection(r, () => {
  forumRequest(r); const mobile = mobileResponse(response, finalUrl, 'viewthread', 4194304);
  if (queryValue(finalUrl, 'tid') !== r.threadId) malformed();
  const page = positive(queryValue(finalUrl, 'page'));
  const target = r.target;
  if (target.kind === 'physicalPage' ? page !== target.page : r.resolvedPhysicalPage === null || page !== r.resolvedPhysicalPage) malformed();
  if (queryValue(finalUrl, 'pid') !== null) malformed();
  const data = readThread(response, r.threadId, page, mobile); const v = data.variables;
  const perPage = positive(v.ppp, 2000); const totalPosts = nonnegative(data.thread.replies) + 1;
  if (Math.ceil(totalPosts / perPage) !== data.pages) malformed(); if (data.listedPosts.length > 2000) projectionError('capped');
  // replies + 1 bounds nominal position capacity, not source-visible row cardinality.
  const capacity = Math.min(perPage, totalPosts - (page - 1) * perPage);
  const wholeThreadWindow = page === 1 && data.pages === 1 && totalPosts <= perPage;
  if (data.posts.length > capacity) malformed();
  const original = data.posts[0]!;
  // The pinned API's unfiltered first physical list identifies its original
  // post even when floor metadata is absent. Never manufacture floor 1.
  if (page === 1 && (original.authorId !== data.ownerId || original.floor !== null && original.floor !== 1)) malformed();
  const windowStart = (page - 1) * perPage + 1, windowEnd = page * perPage;
  // Explicit page identity plus an ascending ordinary floor window independently
  // admits sparse pinned rows; their high floors are not ordinary chronology.
  const sparsePinnedWindow = !wholeThreadWindow && page === 1 && data.posts.length < capacity && v.page !== undefined &&
    original.floor === 1 && data.posts.some((post) => post.floor !== null && post.floor > windowEnd) &&
    data.posts.some((post) => post.floor !== null && post.floor >= windowStart && post.floor <= windowEnd) &&
    data.posts.every((post) => post.floor !== null && post.floor >= windowStart);
  if (!wholeThreadWindow && !sparsePinnedWindow && data.posts.length < capacity && data.posts.some((post) => post.floor !== null &&
    (post.floor < windowStart || post.floor > windowEnd))) malformed();
  const knownFloors = new Set<number>();
  let lastFloor = 0; let completeFirstWindow: boolean | undefined;
  for (const [index, post] of data.posts.entries()) {
    // An unproved floorless insertion prefix cannot become physical content merely
    // because omitted ordinary rows leave enough nominal capacity for its copies.
    if (post.floor !== null) {
      if (knownFloors.has(post.floor)) malformed();
      knownFloors.add(post.floor);
      if (sparsePinnedWindow && post.floor > windowEnd) continue;
      if (post.floor <= lastFloor) {
        // A full, uniquely known first floor window proves membership, not
        // ascending chronology. Keep every admitted row in its source order.
        if (completeFirstWindow === undefined) {
          completeFirstWindow = page === 1 && data.posts.length === capacity;
          if (completeFirstWindow) {
            const floors = new Set<number>();
            for (const candidate of data.posts) {
              if (candidate.floor === null || candidate.floor > capacity || floors.has(candidate.floor)) { completeFirstWindow = false; break; }
              floors.add(candidate.floor);
            }
          }
        }
        if (!completeFirstWindow && !wholeThreadWindow) malformed();
      }
      if (!wholeThreadWindow && !sparsePinnedWindow && page === 1 && data.posts.length < capacity && post.floor < index + 1) malformed();
      lastFloor = post.floor;
    }
  }
  if (data.posts.length < capacity && v.page === undefined && !(page === 1 && totalPosts <= perPage) &&
    data.posts.some((post) => post.floor === null || post.floor <= (page - 1) * perPage || post.floor > page * perPage)) malformed();
  // Every admitted canonical visible row is mapped below. Sparse rows need
  // independent window proof; full-occupancy reads retain their existing identity
  // rules. Neither path infers the contents of an omitted nominal position.
  const pageComplete = true;
  if (target.kind === 'post' && !data.posts.some((post) => post.pid === target.pid)) malformed();
  let hasBody = false;
  const postPresentation: Array<{ postId: string; avatar: MediaReference | null; signature: JsonRecord[] | null }> = [];
  const blocks = data.posts.flatMap((post) => {
    const markup: PostMarkup = { tid: r.threadId };
    const bodyBlocks = canonicalBlocks(postBody(post, r.threadId, false, markup));
    if (bodyBlocks.length) hasBody = true;
    else if (markup.rejectedImage) {
      // An explicit attachment marker previously kept this PID as an exclusive delimiter.
      bodyBlocks.push({ id: `post-${post.pid}-body-1`, kind: 'divider' });
    } else if (/<img\b|\[attach(?:img)?\]/i.test(post.message) || post.raw.attachments !== undefined) return [];
    else projectionError('empty-content');
    if (bodyBlocks.length > 5000) projectionError('capped');
    const reply = markup.reply ?? null;
    const signatureBlocks = markup.signature?.html ? canonicalBlocks(readingBody(markup.signature.html, post.pid, 'signature', markup.signature.attachments), true) : null;
    const signature = signatureBlocks?.length ? signatureBlocks : null;
    if (signature !== null && signature.length > 96) projectionError('capped');
    const raw = post.raw; const avatar = raw.avatar ?? raw.avatar_middle ?? raw.avatar_small ?? raw.authoravatar;
    let avatarUrl: string | null = null;
    if (avatar !== undefined && avatar !== null && scalar(avatar) !== '' && scalar(avatar) !== 'null') {
      if (typeof avatar !== 'string') malformed(); const normalizedAvatar = entity(avatar).replace(/^http:\/\/bbs\.yamibo\.com\//, `${ORIGIN}/`).replace(/^\/\/bbs\.yamibo\.com\//, `${ORIGIN}/`);
      avatarUrl = readingImageUrl(normalizedAvatar);
      if (avatarUrl !== null && avatarUrl.length > 4096) avatarUrl = null;
    }
    if (signature !== null || avatarUrl !== null) postPresentation.push({ postId: post.pid, avatar: avatarUrl === null ? null : publicMedia(avatarUrl), signature });
    return [{ id: `post-${post.pid}`, kind: 'post', postId: post.pid, authorId: post.authorId,
      ...(post.authorName === null ? {} : { authorName: post.authorName }), ...(post.floor === null ? {} : { floor: post.floor }),
      ...(post.createdAt === null ? {} : { createdAt: post.createdAt }), ...(reply === null ? {} : { replyToPostId: reply }), blocks: bodyBlocks }];
  });
  if (!hasBody || target.kind === 'post' && !blocks.some((post) => post.postId === target.pid)) projectionError('empty-content');
  // Chapter chronology is independent source evidence, not a reorder of the
  // physical document. Include every admitted author so exclusive delimiters survive.
  const postOrder = pageVersion === 3 ? blocks.map((post) => post.postId).sort(compareDecimalIds) : undefined;
  const contentId = `thread-${r.threadId}-page-${page}`; const digest = digest256(JSON.stringify(blocks)); const revision = `sha256:${digest}`;
  // A navigation lease covers the thread's physical topology, not one page's body.
  // Page bodies and page-local aliases remain independently fingerprinted by the host.
  const navigationRevision = `sha256:${digest256(JSON.stringify(['forum-navigation-v1', SOURCE_ID, r.remoteBookId, r.threadId, data.ownerId, data.pages, perPage]))}`;
  const document = { version: 2, kind: 'threadPage', identity: { sourceId: SOURCE_ID, remoteBookId: r.remoteBookId, contentId },
    title: `${articleTitle(data.title).title} · 第 ${page} 页`, revision, contentDigest: digest, blocks, anchors: blocks.map((post) => ({ id: `pid${post.postId}`, blockId: post.id, codePointOffset: 0 })) };
  if (tooLong(document.title, 4096)) projectionError('capped');
  const catalogueEntries: ForumCatalogueEntry[] =
    Array.from({ length: data.pages }, (_, index) => ({ entryId: `page-${index + 1}`, label: `第 ${index + 1} 页`, contentId: `thread-${r.threadId}-page-${index + 1}`,
      physicalPage: index + 1, order: index, selectionRole: 'canonical' }));
  const { candidates, catalogueSource } = discoverForumCatalogue(data, catalogueEntries);
  // Discovery exhausts the available raw first-page source roles, not nominal
  // positions that have no source-visible row. Missing rows cannot invent a source.
  const discoveryComplete = page === 1 && pageComplete;
  let coverEvidence: { state: 'present'; resource: MediaReference; postId: string } | { state: 'absent' | 'unresolved' } = { state: 'unresolved' };
  if (page === 1 && pageComplete) {
    const cover = coverFrom(data);
    coverEvidence = cover === null ? { state: 'absent' } : { state: 'present', resource: publicMedia(cover.url), postId: cover.postId };
  }
  const result = { schemaVersion: pageVersion, sourceId: SOURCE_ID, requestId: r.requestId, remoteBookId: r.remoteBookId, threadId: r.threadId, physicalPage: page, ownerId: data.ownerId,
    pageComplete, nextPhysicalPage: pageComplete && page < data.pages ? page + 1 : null, threadEnd: pageComplete && page === data.pages, document,
    navigation: { kind: 'forumThreadNavigation', identity: { sourceId: SOURCE_ID, remoteBookId: r.remoteBookId, threadId: r.threadId }, revision: navigationRevision, catalogueEntries },
    ...(postOrder === undefined ? {} : { postOrder }), postPresentation, candidates, catalogueSource, candidatesComplete: discoveryComplete, coverEvidence };
  const normalized = JSON.stringify(result); if (utf8Bytes(normalized) > 4194304) projectionError('capped');
  const aggregateBlocks = blocks.reduce((sum, post) => sum + 1 + post.blocks.length, 0) + postPresentation.reduce((sum, post) => sum + (post.signature?.length ?? 0), 0);
  if (aggregateBlocks > 50000) projectionError('capped'); return result;
});
// Negotiated V3 adds chronology evidence; immutable V2 retains its closed output shape.
export const parseForumPageV2 = (response: string, finalUrl: string, r: ForumRequestV1) => parseForumPage(response, finalUrl, r, 2);
export const parseForumPageV3 = (response: string, finalUrl: string, r: ForumRequestV1) => parseForumPage(response, finalUrl, r, 3);
type MediaReference = { url: string; purpose: 'public' | 'source-authenticated' };
const publicMedia = (url: string): MediaReference => ({ url, purpose: 'public' });
const mediaSummary = <T extends { coverUrl: string | null },>(summary: T) => {
  const { coverUrl, ...rest } = summary; return { ...rest, cover: coverUrl === null ? null : publicMedia(coverUrl) };
};
const mediaSummaries = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(mediaSummaries);
  if (!value || typeof value !== 'object') return value;
  const object = value as Record<string, unknown>;
  if ('sourceId' in object && 'remoteBookId' in object && 'canonicalUrl' in object && 'coverUrl' in object)
    return mediaSummary(object as { coverUrl: string | null });
  return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, mediaSummaries(item)]));
};
const LEGACY_COVER_ORIGINS = [ORIGIN, 'https://t.tutu.to'];
export const parseSearchStepV1 = (...args: Parameters<typeof parseSearchStepCoreV1>) => {
  const result = parseSearchStepCoreV1(...args);
  if (result.kind !== 'page') return result;
  return { ...result, page: { ...result.page, items: result.page.items.map((item) => ({ ...item,
    coverUrl: item.coverUrl !== null && LEGACY_COVER_ORIGINS.some((origin) => item.coverUrl!.startsWith(`${origin}/`)) ? item.coverUrl : null })) } };
};
// V2 is explicitly negotiated; v1 request/page shapes are never widened.
type SearchRequestV2 = Omit<SearchRequest, 'schemaVersion'> & { schemaVersion: 2 };
const searchInputV2 = (request: SearchRequestV2): SearchRequest => {
  if (request.schemaVersion !== 2) throw new Error('TSUYOMI_SEARCH_INVALID_INPUT');
  return { ...request, schemaVersion: 1 };
};
export const getSearchDescriptorV2 = () => ({ ...getSearchDescriptorV1(), schemaVersion: 2, automaticReadRecovery: true });
export const buildSearchRequestV2 = (request: SearchRequestV2) => {
  const result = buildSearchRequestV1(searchInputV2(request));
  return 'kind' in result ? result : { request: result, semantics: 'read-only', automaticReadRecovery: true };
};
export const parseSearchStepV2 = (html: string, finalUrl: string, request: SearchRequestV2, step: number) => {
  const result = parseSearchStepCoreV1(html, finalUrl, searchInputV2(request), step);
  if (result.kind === 'page') return { ...result, page: { ...result.page, schemaVersion: 2, items: result.page.items.map(mediaSummary) } };
  if (result.kind === 'request') return { kind: 'request', request: { request: result.request, semantics: 'read-only', automaticReadRecovery: true } };
  return result;
};
export const parseDetailV2 = (html: string, remoteBookId: string) => {
  const result = parseDetail(html, remoteBookId); return { ...result, summary: mediaSummary(result.summary) };
};
export const parseChapterV2 = (...args: Parameters<typeof parseChapter>) => {
  const document = readChapter(args[0], args[1], args[2], 200000);
  const normalizeBlocks = (values: unknown[]): Record<string, unknown>[] => values.map((value) => {
    const block = value as Record<string, unknown>; const { blockId, url, ...rest } = block;
    return { id: blockId, ...Object.fromEntries(Object.entries(rest).filter(([, item]) => item !== null)),
      ...(Array.isArray(block.blocks) ? { blocks: normalizeBlocks(block.blocks) } : {}),
      ...(block.kind === 'image' ? { resource: publicMedia(url as string) } : {}) };
  });
  const blocks = normalizeBlocks(document.blocks); const digest = digest256(JSON.stringify(blocks));
  return { version: 2, kind: 'chapter', identity: { sourceId: SOURCE_ID, remoteBookId: document.remoteBookId, contentId: document.contentId },
    title: document.title, revision: `sha256:${digest}`, contentDigest: digest, blocks, anchors: [] };
};

export const parseHomeV2 = (...args: Parameters<typeof parseHomeV2Core>) => mediaSummaries(parseHomeV2Core(...args));
export const parseFavoritesPageV1 = (...args: Parameters<typeof parseFavoritesPageV1Core>) => mediaSummaries(parseFavoritesPageV1Core(...args));
type FavoriteMutationRequest = ProjectionRequest & {
  bookId: string; accountId: string | null; action: 'add' | 'remove'; recordId: string | null;
  current: { observedPresent: boolean; recordId: string | null; complete: true };
};
export const buildFavoriteMutationV1 = (body: string, finalUrl: string, r: FavoriteMutationRequest) => projection(r, () => {
  projectionRequest(r, 1, ['bookId', 'accountId', 'action', 'recordId', 'current']);
  if (!/^[1-9]\d{0,19}$/.test(r.bookId) || !['add', 'remove'].includes(r.action) ||
      typeof r.accountId !== 'string' || !/^[1-9]\d{0,19}$/.test(r.accountId) ||
      !(r.recordId === null || typeof r.recordId === 'string' && /^[1-9]\d{0,19}$/.test(r.recordId)) ||
      !r.current || Object.keys(r.current).sort().join(',') !== 'complete,observedPresent,recordId' ||
      r.current.complete !== true || typeof r.current.observedPresent !== 'boolean' || r.current.recordId !== r.recordId ||
      r.current.observedPresent !== (r.action === 'remove') || r.action === 'remove' && r.recordId === null) projectionError('invalid-input');
  const { variables } = mobileResponse(body, finalUrl, 'myfavthread', 65536);
  if (queryValue(finalUrl, 'page') !== '1' || numericId(variables.member_uid) !== r.accountId) projectionError('malformed');
  const token = variables.formhash;
  if (typeof token !== 'string' || !token || utf8Bytes(token) > 64 || /[\u0000-\u001f\u007f]/.test(token)) projectionError('malformed');
  const query = r.action === 'add' ? `mod=spacecp&ac=favorite&type=thread&id=${r.bookId}` : 'mod=spacecp&ac=favorite&op=delete&type=all&checkall=1';
  const form: Record<string, string> = { formhash: token };
  if (r.action === 'remove') { form.delfavorite = 'true'; form['favorite[]'] = r.recordId!; }
  return { schemaVersion: 1, sourceId: SOURCE_ID, requestId: r.requestId, bookId: r.bookId, accountId: r.accountId, action: r.action,
    request: { url: `${ORIGIN}/home.php?${query}`, method: 'POST', headers: {}, form, decode: 'utf-8', cache: 'network-only' } };
});

const api = { sourceId: SOURCE_ID, buildFavoriteMutationV1, getSearchDescriptorV2, buildSearchRequestV2, parseSearchStepV2, parseDetailV2, parseChapterV2, getSearchDescriptorV1, buildSearchRequestV1, parseSearchStepV1, classifyPage, buildDetailRequest, parseDetail, buildDirectoryRequest, parseDirectory, buildChapterRequest, parseChapter,
  buildHomeRequestV2, parseHomeV2, parseAccountV1, parseFavoritesPageV1, parseFavoriteStateV1, buildForumPageRequestV1, parseForumPostResolutionV1, parseForumPageV2, parseForumPageV3, buildForumBoundaryRequestV1, parseForumBoundaryV1 };
Reflect.set(globalThis, 'tsuyomiExtension', api);
export default api;
