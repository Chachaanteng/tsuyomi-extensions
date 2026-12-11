// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only
// Standalone QuickJS entry: no runtime module imports or browser URL/DOM dependencies.
type SearchRequest = {
  schemaVersion: 1; sourceId: string; requestId: string; kind: string; value: string;
  authorId: string | null; filters: Record<string, string>; cursor: string | null;
};
type Filter = { id: string; label: string; scope: 'common' | 'source'; options: Array<{ value: string; label: string }>; defaultValue: string };
type NetworkRequest = { url: string; method: 'GET'; headers: Record<string, string>; decode: 'auto' | 'gb18030'; cache: 'network-only' | 'default'; query?: Array<{ name: string; value: string }>; queryEncoding?: 'utf-8'; referrerUrl?: string };
type Summary = { sourceId: string; remoteBookId: string; title: string; author: string | null; coverUrl: string | null; canonicalUrl: string; authorReference?: { sourceId: string; id: string | null; name: string } };
const fail = (code: string): never => { throw new Error(code); };
const invalid = (): never => fail('TSUYOMI_SEARCH_INVALID_INPUT');
const expired = (): never => fail('TSUYOMI_SEARCH_CURSOR_EXPIRED');
const malformed = (): never => fail('MALFORMED_SOURCE_RESPONSE');
const entity = (s: string): string => s.replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n: string) => {
  const cp = n[0]?.toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n);
  return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
}).replace(/&nbsp;/gi, ' ').replace(/&quot;/gi, '"').replace(/&apos;|&#39;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');
const text = (s: string): string => entity(s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const attrPatterns = new Map<string, RegExp>();
const attr = (s: string, name: string): string | null => {
  let pattern = attrPatterns.get(name);
  if (!pattern) {
    pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
    attrPatterns.set(name, pattern);
  }
  const m = pattern.exec(s);
  return m ? entity(m[1] ?? m[2] ?? m[3] ?? '') : null;
};
const first = (s: string, patterns: RegExp[]): string | null => {
  for (const p of patterns) { const m = p.exec(s); const t = m ? text(m[1] ?? '') : ''; if (t) return t; }
  return null;
};
const body = (html: string, identities: string[], role?: string, accepts?: (inner: string) => boolean): string | null => {
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const attrs = m[2] ?? '';
    if (!attrs) continue;
    if (!attrs.includes('&') && !identities.some((id) => attrs.includes(id)) && (role === undefined || !attrs.includes(role))) continue;
    const names = [attr(attrs, 'id'), ...(attr(attrs, 'class') ?? '').split(/\s+/)];
    if (!identities.some((id) => names.includes(id)) && (role === undefined || attr(attrs, 'role') !== role)) continue;
    const tag = m[1] ?? ''; const start = (m.index ?? 0) + m[0].length;
    const p = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'); p.lastIndex = start; let depth = 1;
    for (let t = p.exec(html); t; t = p.exec(html)) {
      if (t[0].startsWith('</')) depth--; else if (!/\/\s*>$/.test(t[0])) depth++;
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
const validate = (r: SearchRequest): void => {
  if (!r || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).sort().join(',') !== 'authorId,cursor,filters,kind,requestId,schemaVersion,sourceId,value' ||
      r.schemaVersion !== 1 || r.sourceId !== SOURCE_ID || typeof r.requestId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(r.requestId) ||
      !KINDS.includes(r.kind) || typeof r.value !== 'string' || !r.value.trim() || [...r.value].length > 512 || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(r.value) ||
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
const date = (value: string | null): string | null => {
  const m = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(value ?? ''); if (!m) return null;
  const y = Number(m[1]), month = Number(m[2]), d = Number(m[3]); const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const max = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return d >= 1 && d <= max ? `${m[1]}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};
const DENIAL_TEXT = /(?:(?:HTTP\s+)?403\s*[-:]?\s*)?(?:access denied|permission denied|forbidden)|禁止[访訪][问問]|[访訪][问問]被拒[绝絕]|拒[绝絕](?:存取|[访訪][问問])|[权權]限不足|(?:您|你)?(?:[没沒]有[权權]限|[无無][权權])(?:[访訪][问問](?:(?:此|[该該]|本)?(?:[页頁]面|[内內]容|版[块塊]))?)?/i;
const denialLabel = (value: string): boolean => {
  const label = value.replace(/[.!！。:：]+$/u, '').trimEnd();
  return DENIAL_TEXT.exec(label)?.[0] === label;
};
const denialPage = (html: string, businessPage: boolean): boolean => {
  // Story prose and result titles are not notices, even when they quote these words.
  const markup = html.replace(/<(script|style|iframe|object|textarea|xmp)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const title = first(markup, [/<title\b[^>]*>([\s\S]*?)<\/title>/i]) ?? '';
  if ((!businessPage || /^(?:HTTP\s+)?403\b/i.test(title)) && denialLabel(title)) return true;
  const page = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(markup)?.[1] ?? markup.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, '');
  const message = page.replace(/<(nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  if ((!businessPage || !/<(?:a|img)\b/i.test(message)) && denialLabel(text(message))) return true;
  return body(page, ['alert-danger', 'alert-error', 'error-message'], 'alert',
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
  const title = first(markup, [/<title\b[^>]*>([\s\S]*?)<\/title>/i]) ?? '';
  const primaryTitle = title.split(/\s+(?:-|–|\|)\s+/u, 1)[0] ?? '';
  const fromTitle = noticeLabelRemediation(title) ?? noticeLabelRemediation(primaryTitle);
  if (fromTitle) return fromTitle;
  const page = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(markup)?.[1] ?? markup.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, '');
  let noticeResult: string | null = null;
  body(page, ['alert-danger', 'alert-error', 'alert-warning', 'error-message', 'messagetext'], 'alert', (notice) => {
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
  if (hasActiveChallenge(active)) return 'verification-required';
  // Passive resources and a login entry are not an interstitial on a business page.
  const s = active.replace(/<(script|style|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '').replace(/<(?:img|link|source)\b[^>]*>/gi, '');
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
  const c = readingRemediation(html, businessPage); if (c === 'expired-cursor' || c === 'session-expired' && continuation) expired();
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

const surrounding = (html: string, index: number, identities: string[]): string | null => {
  let result: string | null = null;
  for (const m of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    if ((m.index ?? 0) > index) break;
    const names = [attr(m[2] ?? '', 'id'), ...(attr(m[2] ?? '', 'class') ?? '').split(/\s+/)];
    if (!identities.some((id) => names.includes(id))) continue;
    const start = (m.index ?? 0) + m[0].length; const tag = m[1] ?? '';
    const re = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'); re.lastIndex = start; let depth = 1;
    for (let t = re.exec(html); t; t = re.exec(html)) {
      if (t[0].startsWith('</')) depth--; else if (!/\/\s*>$/.test(t[0])) depth++;
      if (!depth) { if (t.index >= index) result = html.slice(start, t.index); break; }
    }
  }
  return result;
};
type DomainError = { kind: 'error'; code: 'invalid-input' | 'cursor-expired' | 'rate-limited' };
const domain = <T,>(operation: () => T): T | DomainError => {
  try { return operation(); } catch (error) {
    if (!(error instanceof Error)) throw error;
    const codes: Record<string, DomainError['code']> = { TSUYOMI_SEARCH_INVALID_INPUT: 'invalid-input', TSUYOMI_SEARCH_CURSOR_EXPIRED: 'cursor-expired', TSUYOMI_SEARCH_RATE_LIMITED: 'rate-limited' };
    const code = codes[error.message]; if (!code) throw error; return { kind: 'error', code };
  }
};
const neutralOnly = (r: SearchRequest): void => { if (FILTERS.some((f) => selected(r, f.id) !== f.defaultValue)) invalid(); };

const SOURCE_ID = 'org.tsuyomi.esjzone';
const ORIGIN = 'https://www.esjzone.one';
const KINDS = ['keyword', 'tag', 'bookId', 'bookUrl'];
const FILTERS: Filter[] = [
  options('category', '分类', { '0': '全部', '1': '日轻', '2': '原创', '3': '韩轻' }, '2'),
  options('sort', '来源排序', { '1': '最近更新', '2': '最新发布', '3': '评分', '4': '浏览', '5': '文章', '6': '评论', '7': '收藏', '8': '字数' }, '1'),
];
export const getSearchDescriptorV1 = () => ({ schemaVersion: 1, sourceId: SOURCE_ID, queryKinds: [...KINDS], filters: FILTERS.map((f) => ({ ...f, options: f.options.map((o) => ({ ...o })) })), authorRequiresId: false, directoryAvailable: true });
const idFromPath = (path: string): string | null => /^\/detail\/(\d{1,20})\.html$/.exec(path)?.[1] ?? null;
const directId = (r: SearchRequest): string | null => {
  if (!['bookId', 'bookUrl'].includes(r.kind)) return null;
  neutralOnly(r); if (r.cursor !== null) expired();
  const id = r.kind === 'bookId' ? (/^\d{1,20}$/.test(r.value) ? r.value : null) : idFromPath(canonicalInput(r.value));
  if (!id) invalid(); return id;
};
const route = (r: SearchRequest, page: number): string => `/tags-${selected(r, 'category')}${selected(r, 'sort')}/${encodeURIComponent(r.value.trim())}/${page}.html`;
export const buildSearchRequestV1 = (r: SearchRequest) => domain(() => {
  validate(r); if (r.authorId !== null) invalid(); const id = directId(r); if (id) return get(`/detail/${id}.html`);
  const c = readCursor(r); if (c.searchId !== null) expired(); return get(route(r, c.page));
});
const detailTitle = (html: string): string | null => first(html, [/<h2\b[^>]*>([\s\S]*?)<\/h2>/i, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i, /<[^>]*class=["'][^"']*\bcard-title\b[^"']*["'][^>]*>([\s\S]*?)<\//i, /<title\b[^>]*>([\s\S]*?)(?:\s*[-|]\s*ESJZone\s*)?<\/title>/i]);
const field = (html: string, labels: string): string | null => {
  for (const m of html.matchAll(/<(?:li|p|div)\b[^>]*>([\s\S]*?)<\/(?:li|p|div)>/gi)) {
    const markup = m[1] ?? ''; const s = text(markup); const f = new RegExp(`^(?:${labels})\\s*[：:]\\s*(.+)$`, 'i').exec(s); if (f) return f[1]!.trim();
    const label = /<label\b[^>]*>([\s\S]*?)<\/label>/i.exec(markup);
    if (label && new RegExp(`^(?:${labels})\\s*[：:]?$`, 'i').test(text(label[1] ?? ''))) { const value = text(markup.replace(label[0], '')); if (value) return value; }
  }
  const m = new RegExp(`(?:${labels})\\s*[：:]\\s*([^<\\n]+)`, 'i').exec(html); return m ? text(m[1] ?? '') || null : null;
};
const requireBook = (id: string): void => { if (typeof id !== 'string' || !/^\d{1,20}$/.test(id)) fail('INVALID_BOOK_ID'); };
const WENKU_HOSTS = ['www.wenku8.net', 'wenku8.net', 'www.wenku8.cc', 'wenku8.cc'];
const MEDIA_ORIGINS = [
  ORIGIN, 'https://picui.ogmua.cn', 'https://img.wenku8.com', 'https://pic.wenku8.com', 'https://pic.777743.xyz', 'https://img.kookapp.cn',
  'https://p.sda1.dev', 'https://i.see.you', 'https://images.novelpia.com', 'https://m.media-amazon.com', 'https://sn.mangafunb.fun',
  'https://i.imgur.com', 'https://cdn-public.comici.jp', 'https://files.catbox.moe', 'https://tse3.mm.bing.net', 'https://pic1.imgdb.cn',
  'https://s41.ax1x.com', 'https://i.ibb.co', 'https://tupian.li', 'https://i.ebayimg.com', 'https://t6.picb.cc', 'https://s1.imagehub.cc', 'https://i.postimg.cc',
  'https://vicious-teal-u14pcsso.edgeone.dev', 'https://telegra.ph', 'https://i0.hdslb.com', 'https://beeimg.us.ci', 'https://i.pinimg.com',
  'https://i.loli.net', 'https://i.meee.com.tw', 'https://img.czbooks.net', 'https://img.ketiv.net', 'https://i0.wp.com', 'https://imgur.la', 'https://hi.imhi.me',
];
const safeUrl = (value: string, base: string): string | null => {
  const trimmed = value.trim();
  if (!trimmed || /[\s\\\u0000-\u001f\u007f#]/.test(trimmed) || /%(?:00|0[ad]|2f|5c)/i.test(trimmed)) return null;
  const origin = /^https:\/\/([a-z0-9.-]+)(\/[^#]*)$/.exec(base)?.[1]; if (!origin) return null;
  const absolute = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed.startsWith('/') ? `https://${origin}${trimmed}` : /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `${base.slice(0, base.lastIndexOf('/') + 1)}${trimmed}`;
  if (!/^https:\/\/[a-z0-9.-]+\/[^#]*$/.test(absolute) || /(?:\/|%2e)(?:\.|%2e)(?:\/|\?|$)/i.test(absolute) || /\/(?:\.|\.\.)(?:\/|\?|$)/.test(absolute)) return null;
  return absolute;
};
const nativeChapterUrl = (value: string, base = `${ORIGIN}/`): string | null => {
  // Only these historical own-host forum routes are aliases; no request is
  // ever sent to a legacy/HTTP origin and the actual transport parent survives.
  const href = entity(value).trim().split('#', 1)[0]!.replace(/\?$/, '');
  const url = /^(?:https?:)?\/\//i.test(href) ? href.replace(/^\/\//, 'https://') : safeUrl(href, base);
  const native = url ? /^https?:\/\/(?:www\.)?esjzone\.(?:one|cc|me)\/forum\/(\d{1,20})\/(\d{1,20})\.html$/i.exec(url) : null;
  return native ? `${ORIGIN}/forum/${native[1]}/${native[2]}.html` : null;
};
const externalChapterUrl = (value: string): string | null => {
  const upgraded = entity(value).trim().replace(/^http:\/\/((?:www\.)?wenku8\.(?:net|cc))\//i, 'https://$1/');
  const url = safeUrl(upgraded, `${ORIGIN}/`); if (!url) return null;
  const staticRoute = /^https:\/\/([^/]+)\/novel\/(\d{1,6})\/(\d{1,20})\/(\d{1,20})\.htm$/.exec(url);
  if (staticRoute && WENKU_HOSTS.includes(staticRoute[1]!)) return url;
  const dynamicRoute = /^https:\/\/([^/]+)\/modules\/article\/reader\.php\?(?:aid=(\d{1,20})&cid=(\d{1,20})|cid=(\d{1,20})&aid=(\d{1,20}))$/.exec(url);
  return dynamicRoute && WENKU_HOSTS.includes(dynamicRoute[1]!)
    ? `https://${dynamicRoute[1]}/modules/article/reader.php?aid=${dynamicRoute[2] ?? dynamicRoute[5]}&cid=${dynamicRoute[3] ?? dynamicRoute[4]}` : null;
};
// Looser than transport admission: a rejected chapter-shaped URL is evidence
// of an omitted member, not a route to repair or fetch.
const looksLikeChapterPath = (value: string): boolean => {
  const path = value.split(/[?#]/, 1)[0]!.replace(/%([\da-f]{2})/gi, (_, byte: string) => String.fromCharCode(parseInt(byte, 16)))
    .replace(/\\/g, '/').split(/[?#]/, 1)[0]!.trim();
  return /(?:^|\/)forum\/\d+(?:\/\.{1,2}(?:\/\d+)?)*\/\d+(?:\.html(?:\/|$)|$)|(?:^|\/)novel\/\d+\/\d+\/\d+\.htm(?:\/|$)|(?:^|\/)modules\/article\/reader\.php$/i.test(path);
};
// External occurrences remain observable without pretending their HTML is an
// imported chapter or widening the signed native-reading transport policy.
const nonImportedChapterUrl = (value: string): boolean => {
  const href = entity(value).trim();
  if (/[\s\\\u0000-\u001f\u007f]/.test(href)) return false;
  const match = /^(?:https?:)?\/\/([a-z0-9.-]+)(?::[0-9]{1,5})?(?:[/?#][^\s]*)?$/i.exec(href);
  return match !== null && !/^(?:www\.)?esjzone\.(?:cc|one|me)$/i.test(match[1]!) && externalChapterUrl(href) === null;
};
const readingRemediation = (html: string, businessPage = false): string | null =>
  remediation(html, businessPage) ?? (loginRedirectFragment(html) || !businessPage && (loginForm(html) ||
    /<(?:div|form)\b[^>]*\bid=["'](?:login|loginModal|login-modal)["']/i.test(html)) ? 'session-required' : null);

const readClassification = (error: unknown): string => {
  if (!(error instanceof Error)) return 'malformed';
  switch (error.message) {
    case 'CONTENT_UNSUPPORTED': return 'unsupported';
    case 'ACCESS_DENIED': return 'access-denied';
    case 'SESSION_REQUIRED': return 'session-required';
    case 'VERIFICATION_REQUIRED': return 'verification-required';
    case 'TSUYOMI_SEARCH_RATE_LIMITED': return 'rate-limited';
    case 'TSUYOMI_SEARCH_CURSOR_EXPIRED': return 'expired-cursor';
    default: return 'malformed';
  }
};
const chapterRoute = (remoteBookId: string, chapterId: string, chapterUrl: string): { url: string; external: boolean } => {
  requireBook(remoteBookId);
  if (typeof chapterId !== 'string') fail('INVALID_CHAPTER_ID');
  if (/^\d{1,20}$/.test(chapterId)) {
    const native = typeof chapterUrl === 'string' ? /^https:\/\/www\.esjzone\.one\/forum\/(\d{1,20})\/(\d{1,20})\.html$/.exec(chapterUrl) : null;
    if (!native || native[2] !== chapterId) fail('CHAPTER_IDENTITY_MISMATCH');
    return { url: chapterUrl, external: false };
  }
  if (chapterId.startsWith('wenku8:') && chapterId.length <= 256) {
    let decoded = ''; try { decoded = decodeURIComponent(chapterId.slice(7)); } catch { fail('INVALID_CHAPTER_ID'); }
    const url = externalChapterUrl(decoded);
    if (url && chapterId === `wenku8:${encodeURIComponent(url)}`) return { url, external: true };
  }
  return fail('INVALID_CHAPTER_ID');
};
const readingMarkup = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|form|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
// Expected page URLs are operation-bound. Compare encoded path bytes before
// general URL normalization, which deliberately refuses encoded separators.
const matchesPageUrl = (value: string, expectedUrl: string, base = expectedUrl): boolean =>
  value === expectedUrl || value === expectedUrl.slice(expectedUrl.indexOf('/', 8)) || safeUrl(value, base) === expectedUrl ||
  nativeChapterUrl(value, base) === expectedUrl || externalChapterUrl(value) === expectedUrl;
// Transport classification binds absent page self-identification; explicit self-links may never contradict it.
const requirePageIdentity = (html: string, expectedUrl: string): void => {
  for (const m of readingMarkup(html).matchAll(/<(?:link|meta)\b([^>]*)>/gi)) {
    const a = m[1] ?? '';
    const value = (attr(a, 'rel') ?? '').toLowerCase().split(/\s+/).includes('canonical') ? attr(a, 'href') : attr(a, 'property') === 'og:url' ? attr(a, 'content') : null;
    if (value !== null && !matchesPageUrl(value, expectedUrl)) fail('CHAPTER_IDENTITY_MISMATCH');
  }
};
const imageSource = (attributes: string): string | undefined => ['data-src', 'data-lazy-src', 'data-original', 'data-url', 'src'].map((name) => attr(attributes, name)).find((value) => value?.trim()) ?? undefined;
const admittedMedia = (raw: string, base: string): string | null => {
  const value = entity(raw).trim();
  const url = /^https:\/\//i.test(value) ? value : value.startsWith('//') ? `https:${value}` : safeUrl(value, base);
  return url !== null && url.length <= 4096 && /^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/[^#]*$/i.test(url) && !/[\\\s\u0000-\u001f\u007f#]/.test(url) ? url.replace(/^https:\/\//i, 'https://') : null;
};
// An invalid individual media reference cannot suppress otherwise usable chapter content.
const imageUrl = (attributes: string, base: string): string | null => {
  const raw = imageSource(attributes);
  if (!raw || raw.startsWith('data:')) return null;
  const url = admittedMedia(raw, base);
  return url;
};
// Covers are user-hosted on arbitrary hosts. One that cannot be admitted is a
// truthful no-cover state for that card; it is never fetched or rewritten.
const coverUrl = (attributes: string, base: string): string | null => {
  const raw = imageSource(attributes);
  if (!raw || raw.startsWith('data:')) return null;
  const url = admittedMedia(raw, base);
  return url === `${ORIGIN}/assets/img/empty.jpg` ? null : url;
};
const cardCoverUrl = (markup: string): string | null => {
  let imageAttributes = /<img\b([^>]*)>/i.exec(markup)?.[1] ?? null;
  if (imageAttributes === null) {
    const mainImage = body(markup, ['main-img']);
    for (const div of (mainImage ?? '').matchAll(/<div\b([^>]*)>/gi)) {
      const attributes = div[1] ?? '';
      if ((attr(attributes, 'class') ?? '').split(/\s+/).includes('lazyload') && attr(attributes, 'data-src') !== null) { imageAttributes = attributes; break; }
    }
  }
  return imageAttributes === null ? null : coverUrl(imageAttributes, `${ORIGIN}/`);
};
type ElementSlice = { tag: string; attributes: string; inner: string };
const children = (html: string, strict = true): ElementSlice[] => {
  const result: ElementSlice[] = []; const openings = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;
  for (let m = openings.exec(html); m; m = openings.exec(html)) {
    const tag = m[1]!.toLowerCase(); const start = openings.lastIndex;
    if (/^(?:br|hr|img|input|meta|link|source|wbr)$/.test(tag) || /\/\s*$/.test(m[2]!)) { result.push({ tag, attributes: m[2]!, inner: '' }); continue; }
    const ends = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'); ends.lastIndex = start; let depth = 1; let end: RegExpExecArray | null = null;
    for (let t = ends.exec(html); t; t = ends.exec(html)) {
      if (t[0].startsWith('</')) depth--; else if (!/\/\s*>$/.test(t[0])) depth++;
      if (!depth) { end = t; break; }
    }
    if (!end) { if (strict) malformed(); break; }
    result.push({ tag, attributes: m[2]!, inner: html.slice(start, end!.index) }); openings.lastIndex = ends.lastIndex;
  }
  return result;
};
type ChapterList = { attributes: string; inner: string };
const chapterListRoot = (markup: string, requireId = false): ChapterList | null => {
  const openings = [...markup.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)];
  const ids = openings.filter((m) => attr(m[2] ?? '', 'id')?.trim() === 'chapterList');
  const roots = ids.length ? ids : requireId ? [] : openings.filter((m) => (attr(m[2] ?? '', 'class') ?? '').split(/\s+/).includes('chapterList'));
  if (roots.length !== 1) return null;
  const root = roots[0]!; const start = root.index! + root[0].length;
  const ends = new RegExp(`<\\/?${root[1]}\\b[^>]*>`, 'gi'); ends.lastIndex = start; let depth = 1;
  for (let end = ends.exec(markup); end; end = ends.exec(markup)) {
    if (end[0].startsWith('</')) depth--; else if (!/\/\s*>$/.test(end[0])) depth++;
    if (!depth) return { attributes: root[2] ?? '', inner: markup.slice(start, end.index) };
  }
  return null;
};
const directoryContinues = (markup: string, root: ChapterList, remoteBookId: string): boolean => {
  const path = `/detail/${remoteBookId}.html`;
  const bookPage = `${ORIGIN}${path}`;
  const chapterTarget = (href: string): string | null => nativeChapterUrl(href, bookPage) ?? externalChapterUrl(href);
  const continuationUrl = (value: string): boolean => {
    const href = value.trim().split('#', 1)[0]!;
    const query = href.indexOf('?');
    if (query < 0 || !/(?:^|&)(?:page|p|offset|cursor)=[^&]+/i.test(href.slice(query + 1))) return false;
    const target = href.slice(0, query);
    return !target || target === `${remoteBookId}.html` || sameOriginPath(target) === path;
  };
  for (const m of markup.matchAll(/<(a|link)\b([^>]*)>/gi)) {
    const attributes = m[2]!;
    if ((attr(attributes, 'rel') ?? '').toLowerCase().split(/\s+/).includes('next') ||
        (m[1]!.toLowerCase() === 'a' && continuationUrl(attr(attributes, 'href') ?? ''))) return true;
  }
  const deferred = (attributes: string, tag?: string): boolean => {
    if (!/\sdata-(?:href|url|src)\s*=/i.test(attributes)) return false;
    for (const name of ['data-href', 'data-url', 'data-src']) {
      const target = attr(attributes, name)?.trim();
      if (!target) continue;
      if (continuationUrl(target)) return true;
      if (!looksLikeChapterPath(target)) continue;
      const url = chapterTarget(target);
      const href = tag === 'a' ? attr(attributes, 'href') : null;
      if (!url || !href || chapterTarget(href) !== url) return true;
    }
    return false;
  };
  // A URL naming an omitted chapter or continuation matters; a thumbnail or
  // tracking handler on the same element does not. Never execute handlers.
  if (deferred(root.attributes)) return true;
  for (const m of root.inner.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const tag = m[1]!.toLowerCase(); const attributes = m[2]!;
    if (tag !== 'img' && tag !== 'source' && deferred(attributes, tag)) return true;
  }
  const moreLabel = /^(?:下一[頁页]|下[頁页]|載入更多|加载更多|加載更多|顯示更多|显示更多|load\s+more|next(?:\s+page)?)$/i;
  for (const m of root.inner.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const attributes = m[2]!;
    if (!moreLabel.test(attr(attributes, 'aria-label')?.trim() ?? '') && !moreLabel.test(text(m[3]!))) continue;
    const href = m[1]!.toLowerCase() === 'a' ? attr(attributes, 'href') : null;
    if (!href || (!chapterTarget(href) && !looksLikeChapterPath(href))) return true;
  }
  return false;
};
export const buildDirectoryRequest = (remoteBookId: string): NetworkRequest => buildDetailRequest(remoteBookId);
const directoryMarkup = (html: string, remoteBookId: string): string => {
  requireBook(remoteBookId); const markup = readingMarkup(html);
  ensure(html, false, closed(html) && chapterListRoot(markup) !== null);
  requirePageIdentity(markup, `${ORIGIN}/detail/${remoteBookId}.html`);
  return markup;
};
const chapterNumber = (label: string): number | null => {
  const normalized = label.replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10));
  const match = /^(?:第\s*(\d{1,10})\s*[章話话回]|(\d{1,10})(?:[.．](?!\d)|、|\s+|$))/.exec(normalized);
  if (!match) return null;
  // Bare number labels can also be decimals, group ranges or volume headings.
  if (match[2] && /^(?:[.．\-/–—~～]\s*\d|第\s*[\d一二三四五六七八九十百千万零〇兩两]+\s*[卷冊册部]$|(?:[卷冊册部]|vol(?:ume)?\.?)(?=$|[\s:：\d]))/i.test(normalized.slice(match[0].length).trimStart())) return null;
  const number = Number(match[1] ?? match[2]);
  return number > 0 && number <= 2_147_483_647 ? number : null;
};
const unavailableChapterNumber = (row: ElementSlice): number | null => {
  if (row.tag !== 'p' || !/^\s/.test(row.attributes)) return null;
  // Only actual HTML attributes count, never strings that merely mention class or a link.
  const attributes = (markup: string) => markup.matchAll(/(?:^|\s)([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g);
  const action = /^(?:(?:data-)?href|data-(?:url|src)|on\w+|hidden|inert)$/i;
  let classes: string[] | undefined;
  for (const [, name, doubleQuoted, singleQuoted, unquoted] of attributes(row.attributes)) {
    if (action.test(name!)) return null;
    if (!classes && name!.toLowerCase() === 'class') classes = entity(doubleQuoted ?? singleQuoted ?? unquoted ?? '').split(/\s+/);
  }
  if (!classes?.includes('non') || classes.some((name) => /volume/i.test(name))) return null;
  for (const [, tag] of row.inner.matchAll(/<([^>]*)>/g)) {
    if (!/^\/?(?:span|b|strong|em|i|small)(?:\s|$)/i.test(tag!)) return null;
    for (const [, name] of attributes(tag!)) if (action.test(name!)) return null;
  }
  return chapterNumber(entity(row.inner.replace(/<[^>]*>/g, '')).trim());
};
const readDirectoryRows = (list: string, remoteBookId: string, continues: boolean, includeUnavailable = false) => {
  const chapters: Array<{ chapterId: string; title: string; url: string; volumeTitle: string | null }> = [];
  const seen = new Map<string, { title: string; url: string; index: number }>(); let volumeTitle: string | null = null;
  let skippedUnsupportedExternal = false;
  let complete = !continues;
  const rows = children(list);
  const unavailable = includeUnavailable ? new Set<number>() : null;
  if (unavailable) {
    const noteUnavailable = (row: ElementSlice): void => {
      const number = unavailableChapterNumber(row);
      if (number !== null) unavailable.add(number);
    };
    for (const row of rows) {
      // ESJ publishes these rows directly in the list or in a disclosure group.
      if (row.tag === 'details' && /<p\b[^>]*\bnon\b/i.test(row.inner)) children(row.inner, false).forEach(noteUnavailable);
      else noteUnavailable(row);
    }
  }
  const addLinks = (markup: string): void => {
    // Do not let a missing close consume the next chapter's anchor.
    for (const m of markup.matchAll(/<a\b([^>]*)>([\s\S]*?)(<\/a>|(?=<a\b|$))/gi)) {
      const href = attr(m[1] ?? '', 'href')?.trim(); if (!href) continue;
      const url = nativeChapterUrl(href, `${ORIGIN}/detail/${remoteBookId}.html`);
      const native = url ? /\/forum\/(\d{1,20})\/(\d{1,20})\.html$/.exec(url) : null;
      const external = externalChapterUrl(href);
      if (!m[3] || (!native && !external)) {
        if (nonImportedChapterUrl(href)) { skippedUnsupportedExternal = true; complete = false; }
        else if (native || external || looksLikeChapterPath(href)) complete = false;
        continue;
      }
      const chapterId = native ? native[2]! : `wenku8:${encodeURIComponent(external!)}`;
      if (chapterId.length > 256) fail('INVALID_CHAPTER_ID');
      const dataTitle = attr(m[1] ?? '', 'data-title')?.trim();
      const label = !dataTitle || unavailable?.size ? text(m[2] ?? '') : '';
      if (unavailable?.size) for (const value of [dataTitle ?? '', label]) {
        const number = chapterNumber(value);
        if (number !== null) unavailable.delete(number);
      }
      const title = dataTitle || label;
      const transport = native ? url! : external!;
      const previous = seen.get(chapterId);
      if (previous !== undefined) {
        if (previous.url !== transport) malformed();
        if (!previous.title && title) { previous.title = title; chapters[previous.index]!.title = title; }
        continue;
      }
      seen.set(chapterId, { title, url: transport, index: chapters.length });
      chapters.push({ chapterId, title: title || '未命名章节', url: transport, volumeTitle });
    }
  };
  // Preserve site order and grouping. Reversal belongs to the host's directory presentation, not this producer.
  for (const node of rows) {
    if (node.tag === 'details') { volumeTitle = first(node.inner, [/<summary\b[^>]*>([\s\S]*?)<\/summary>/i]); addLinks(node.inner); }
    else if (!/<a\b/i.test(node.inner) && (/^h[1-6]$/.test(node.tag) || /volume/i.test(attr(node.attributes, 'class') ?? ''))) volumeTitle = text(node.inner) || null;
    else addLinks(node.tag === 'a' ? `<a ${node.attributes}>${node.inner}</a>` : node.inner);
  }
  if (!chapters.length && !unavailable?.size) fail(skippedUnsupportedExternal ? 'CONTENT_UNSUPPORTED' : 'EMPTY_SOURCE_RESPONSE');
  if (!unavailable?.size) return { sourceId: SOURCE_ID, remoteBookId, chapters, complete };
  const unavailableChapterRanges: Array<{ start: number; end: number }> = [];
  for (const number of [...unavailable].sort((a, b) => a - b)) {
    const last = unavailableChapterRanges[unavailableChapterRanges.length - 1];
    if (last && last.end + 1 === number) last.end = number;
    else unavailableChapterRanges.push({ start: number, end: number });
  }
  return { sourceId: SOURCE_ID, remoteBookId, chapters, complete, unavailableChapterRanges };
};
export const parseDirectory = (html: string, remoteBookId: string) => {
  const markup = directoryMarkup(html, remoteBookId);
  const root = chapterListRoot(markup) ?? malformed();
  return readDirectoryRows(root.inner, remoteBookId, directoryContinues(markup, root, remoteBookId), true);
};
// Update checks use the same host-captured native directory GET, never a card
// timestamp, a synthetic endpoint or an ordinary-transport fallback.
export const buildUpdateCheckV2Request = (remoteBookId: string): NetworkRequest => buildDirectoryRequest(remoteBookId);
const requireClosedUpdateDirectory = (markup: string): ChapterList => {
  const incomplete = (): never => fail('INCOMPLETE_UPDATE_DIRECTORY');
  const document = children(markup);
  if (document.length !== 1 || document[0]!.tag !== 'html' ||
      [...markup.matchAll(/<\/?html\b/gi)].length !== 2 || [...markup.matchAll(/<\/?body\b/gi)].length !== 2) incomplete();
  const pageBody = children(document[0]!.inner).find((node) => node.tag === 'body');
  if (!pageBody || /\/\s*$/.test(pageBody.attributes) ||
      body(markup, ['book-detail']) === null || detailTitle(markup) === null) incomplete();
  const root = chapterListRoot(markup, true) ?? incomplete();
  const list = root.inner;
  // Ordinary reading tolerates duplicate display links. A complete update must
  // additionally prove a fully closed catalogue, with no unfinished inner group.
  const stack: string[] = [];
  for (const token of list.matchAll(/<[^>]*>/g)) {
    const m = /^<(\/)?([a-z][a-z0-9]*)\b([^>]*)>$/i.exec(token[0]); if (!m) incomplete();
    const tag = m![2]!.toLowerCase();
    if (/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag)) {
      if (m![1]) incomplete();
    } else if (m![1]) { if (stack.pop() !== tag) incomplete(); }
    else { if (/\/\s*$/.test(m![3]!)) incomplete(); stack.push(tag); }
  }
  if (stack.length || /</.test(list.replace(/<[^>]*>/g, ''))) incomplete();
  return root;
};
export const parseUpdateCheckV2 = (html: string, remoteBookId: string) => {
  const markup = directoryMarkup(html, remoteBookId);
  const root = requireClosedUpdateDirectory(markup);
  if (directoryContinues(markup, root, remoteBookId)) fail('INCOMPLETE_UPDATE_DIRECTORY');
  const directory = readDirectoryRows(root.inner, remoteBookId, false);
  return { sourceId: directory.sourceId, remoteBookId: directory.remoteBookId, complete: directory.complete, order: 'source',
    chapters: directory.chapters.map(({ chapterId, title }) => ({ chapterId, title })),
    lastUpdatedDate: date(field(body(markup, ['book-detail'])!, '更新日期|最近更新|更新|Update')) };
};
export const buildChapterRequest = (url: string, remoteBookId: string, chapterId: string): NetworkRequest => {
  const route = chapterRoute(remoteBookId, chapterId, url);
  if (typeof url !== 'string' || safeUrl(url, route.url) !== route.url) fail('CHAPTER_IDENTITY_MISMATCH');
  return { url: route.url, method: 'GET', headers: { Accept: 'text/html,application/xhtml+xml' }, decode: route.external ? 'gb18030' : 'auto', cache: 'network-only', referrerUrl: route.external ? route.url.slice(0, route.url.lastIndexOf('/') + 1) + 'index.htm' : `${ORIGIN}/detail/${remoteBookId}.html` };
};
const chapterBody = (markup: string, external: boolean): string => {
  const content = body(markup, external ? ['content', 'contentmain', 'chapter-content'] : ['forum-content']); if (content === null) malformed();
  return content!.replace(/<ul\b[^>]*(?:id|class)=["'][^"']*contentdp[^"']*["'][^>]*>[\s\S]*?<\/ul>/gi, '');
};
const chapterTitle = (markup: string, external: boolean): string | null => {
  let title: string | null;
  if (external) title = first(markup, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i, /<h2\b[^>]*>([\s\S]*?)<\/h2>/i, /<div\b[^>]*id=["']title["'][^>]*>([\s\S]*?)<\/div>/i]);
  else {
    const column = body(markup, ['col-xl-9']);
    const heading = column === null ? undefined : children(column).find((node) => node.tag === 'h2');
    title = heading ? text(heading.inner) || null : null;
  }
  return title;
};
const chapterBlocks = (markup: string, external: boolean, url: string, title: string | null) => {
  const cleaned = chapterBody(markup, external);
  const blocks: Array<Record<string, string | number | null>> = []; let pending = ''; let heading: number | null = null; let quoteDepth = 0; let paragraphIndex = 0; let imageIndex = 0;
  const flush = (): void => {
    const value = pending.replace(/\s+/g, ' ').trim(); pending = ''; if (!value || heading !== null && value === title) return;
    paragraphIndex++; blocks.push({ kind: heading !== null ? 'heading' : quoteDepth ? 'quote' : 'paragraph', blockId: `p-${String(paragraphIndex).padStart(4, '0')}`, text: value, ...(heading === null ? {} : { level: heading }) });
  };
  for (const token of cleaned.matchAll(/<[^>]*>|[^<]+/g)) {
    const raw = token[0]; if (!raw.startsWith('<')) { pending += entity(raw); continue; }
    const m = /^<(\/)?([a-z][a-z0-9]*)\b([^>]*)>/i.exec(raw); if (!m) malformed();
    const tag = m![2]!.toLowerCase(); const end = Boolean(m![1]);
    if (tag === 'img' && !end) {
      flush(); const urlValue = imageUrl(m![3] ?? '', url); if (!urlValue) continue;
      const dimension = (name: string): number | null => { const value = attr(m![3] ?? '', name); return value && /^\d{1,6}$/.test(value) && Number(value) > 0 && Number(value) <= 100000 ? Number(value) : null; };
      let width = dimension('width'); let height = dimension('height'); if (width !== null && height !== null && width * height > 100000000) { width = null; height = null; }
      imageIndex++; blocks.push({ kind: 'image', blockId: `i-${String(imageIndex).padStart(4, '0')}`, url: urlValue, altText: attr(m![3] ?? '', 'alt')?.trim() || null, width, height });
    } else if (/^h[1-6]$/.test(tag)) { flush(); heading = end ? null : Number(tag.slice(1)); }
    else if (tag === 'blockquote') { flush(); quoteDepth += end ? -1 : 1; if (quoteDepth < 0) malformed(); }
    else if (tag === 'hr' && !end) { flush(); paragraphIndex++; blocks.push({ kind: 'divider', blockId: `p-${String(paragraphIndex).padStart(4, '0')}` }); }
    else if (/^(?:p|div|li|pre|section|article|tr|br)$/.test(tag)) flush();
  }
  flush(); if (quoteDepth !== 0) malformed();
  // Headings and dividers alone cannot prove substantive chapter content,
  // including when classification has no admitted directory fallback title.
  if (!blocks.some((block) => block.kind !== 'divider' && block.kind !== 'heading')) fail('EMPTY_SOURCE_RESPONSE');
  return blocks;
};
const readChapter = (html: string, remoteBookId: string, chapterId: string, url: string, fallbackTitle = '') => {
  const route = chapterRoute(remoteBookId, chapterId, url); if (url !== route.url) fail('CHAPTER_IDENTITY_MISMATCH');
  const markup = readingMarkup(html);
  const content = body(markup, route.external ? ['content', 'contentmain', 'chapter-content'] : ['forum-content']);
  ensure(html, false, closed(html) && Boolean(content?.trim()));
  requirePageIdentity(markup, route.url);
  const title = chapterTitle(markup, route.external) || fallbackTitle;
  const blocks = chapterBlocks(markup, route.external, route.url, title);
  const message = blocks.length === 1 ? blocks[0]?.text : null;
  if (typeof message === 'string' && denialLabel(message)) fail('ACCESS_DENIED');
  return { title, blocks };
};
export const parseChapter = (html: string, remoteBookId: string, chapterId: string, fallbackTitle: string, url: string) => {
  const { title, blocks } = readChapter(html, remoteBookId, chapterId, url, typeof fallbackTitle === 'string' ? fallbackTitle.trim() : '');
  if (!title) malformed();
  return { sourceId: SOURCE_ID, remoteBookId, contentId: chapterId, revision: null, title, blocks };
};

export const buildDetailRequest = (remoteBookId: string): NetworkRequest => {
  requireBook(remoteBookId); return get(`/detail/${remoteBookId}.html`);
};
export const parseDetail = (html: string, remoteBookId: string) => {
  requireBook(remoteBookId); const markup = readingMarkup(html);
  const root = body(markup, ['book-detail']); const title = detailTitle(markup);
  ensure(html, false, closed(html) && Boolean(root?.trim() && title));
  requirePageIdentity(markup, `${ORIGIN}/detail/${remoteBookId}.html`); html = markup;
  if (!root?.trim() || !title) malformed();
  const author = field(root!, '作者|Author'); const status = field(root!, '狀態|状态|Status');
  const gallery = body(html, ['product-gallery']); const images = [...(gallery ?? '').matchAll(/<img\b([^>]*)>/gi)];
  const image = images.find((m) => (attr(m[1] ?? '', 'class') ?? '').split(/\s+/).includes('lazyload')) ?? images[0];
  const coverUrlValue = image ? coverUrl(image[1] ?? '', `${ORIGIN}/detail/${remoteBookId}.html`) : null;
  const intro = body(html, ['description', 'book-intro', 'card-text']);
  const tagBody = body(html, ['widget-tags']); const tags = tagBody === null ? [] : [...tagBody.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => text(m[1] ?? '').replace(/^[#＃+：:，,\s]+/, '')).filter(Boolean);
  const update = field(root!, '更新日期|最近更新|更新|Update'); const completionEvidence = [status, update].filter(Boolean).join(' ');
  if (!/未完|連載|连载|進行中|进行中/.test(completionEvidence) && /完[結结本]/.test(completionEvidence)) tags.push('已完结');
  const summary: Summary = { sourceId: SOURCE_ID, remoteBookId, title: title!, author, coverUrl: coverUrlValue, canonicalUrl: `${ORIGIN}/detail/${remoteBookId}.html` };
  return { summary, description: intro === null ? null : text(intro) || null, tags: [...new Set(tags)], status, lastUpdatedDate: date(update), directoryAvailable: true };
};
const parseItems = (html: string): Summary[] => {
  const scope = body(html, ['offcanvas-wrapper']); if (scope === null) malformed();
  const items: Summary[] = []; const seen = new Set<string>();
  for (const m of scope!.matchAll(/<([a-z][a-z0-9]*)\b([^>]*\bclass\s*=\s*["'][^"']*\bcard-title\b[^"']*["'][^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const nested = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(m[3] ?? '');
    const href = (m[1] ?? '').toLowerCase() === 'a' ? attr(m[2] ?? '', 'href') : nested ? attr(nested[1] ?? '', 'href') : null;
    const path = href ? sameOriginPath(href) : null; const id = path ? idFromPath(path) : null; const title = text(m[3] ?? '');
    if (!id || !title) malformed(); if (seen.has(id!)) continue; seen.add(id!);
    const card = surrounding(scope!, m.index ?? 0, ['card', 'product-card']) ?? '';
    items.push({ sourceId: SOURCE_ID, remoteBookId: id!, title, author: null, coverUrl: cardCoverUrl(card), canonicalUrl: `${ORIGIN}/detail/${id}.html` });
  }
  return items;
};
const searchEmptyText = (html: string): boolean => /沒有(?:搜尋|搜索|符合)|没有(?:搜索|符合)|找不到|查無|no (?:results|books)|0\s*(?:筆|笔|本)/i.test(text(body(html, ['offcanvas-wrapper']) ?? ''));
const nextPage = (html: string, r: SearchRequest, current: number, empty: boolean): number | null => {
  try {
    const routeAt = (page: number): string => route(r, page);
    // V1 permits an explicitly empty search page to carry continuation.
    const staticNext = homeStaticNextPage(html, current, routeAt);
    if (!declaredEmpty(empty ? 0 : 1, staticNext) && empty && !searchEmptyText(html)) malformed();
    const pager = body(html, ['pagination']);
    if (pager === null) { if (staticNext !== undefined) return staticNext.next; if (empty) return null; malformed(); }
    const next = projectionNextPage(html, current, routeAt, false, staticNext?.total);
    if (staticNext !== undefined && next !== staticNext.next) malformed();
    return next;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('TSUYOMI_PROJECTION:')) malformed();
    throw error;
  }
};
const parseSearchStepCoreV1 = (html: string, finalUrl: string, r: SearchRequest, step: number) => domain(() => {
  validate(r); if (step !== 0) malformed(); const id = directId(r);
  if (id) {
    if (finalUrl !== `${ORIGIN}/detail/${id}.html`) { ensure(html, r.cursor !== null); malformed(); }
    return pageResult(r, [parseDetail(html, id).summary], null);
  }
  const c = readCursor(r); const matches = finalUrl === `${ORIGIN}${route(r, c.page)}`;
  const markup = readingMarkup(html);
  ensure(html, r.cursor !== null, matches && closed(html) && Boolean(body(markup, ['offcanvas-wrapper'])?.trim()));
  if (!matches) malformed(); requirePageIdentity(html, finalUrl);
  const items = parseItems(markup); const next = nextPage(html, r, c.page, items.length === 0);
  return pageResult(r, items, next === null ? null : cursor(r, next));
});
export const classifyPage = (html: string, finalUrl?: string, operation = 'generic', remoteBookId?: string, chapterId?: string): string => {
  const reading = ['detail', 'directory', 'update-check', 'chapter'].includes(operation);
  if (reading && finalUrl) {
    let bound = finalUrl === `${ORIGIN}/detail/${remoteBookId}.html`;
    if (operation === 'chapter') {
      // A wrong route may still be an actual login redirect; a conflicting
      // identity on the requested route is never a successful chapter.
      try { bound = chapterRoute(remoteBookId!, chapterId!, finalUrl).url === finalUrl; } catch { bound = false; }
    }
    if (bound) {
      try {
        if (operation === 'chapter') readChapter(html, remoteBookId!, chapterId!, finalUrl);
        else if (operation === 'detail') parseDetail(html, remoteBookId!);
        else if (operation === 'directory') parseDirectory(html, remoteBookId!);
        else parseUpdateCheckV2(html, remoteBookId!);
        return 'ok';
      } catch (error) { return readClassification(error); }
    }
  }
  // Public candidates own their remediation checks; protected projections keep
  // strict account/login checks even when a table is present.
  const publicList = operation === 'home' || operation === 'search-v1' || operation === 'search' || operation === 'generic';
  const businessPage = publicList && closed(html) && Boolean(finalUrl?.startsWith(`${ORIGIN}/`)) &&
    Boolean(body(readingMarkup(html), ['offcanvas-wrapper', 'book-detail'])?.trim());
  const c = readingRemediation(html, businessPage);
  if (c) return c === 'session-expired' && reading ? 'session-required' : c;
  if (reading || !closed(html) || !finalUrl) return 'malformed';
  if (['home', 'account', 'history', 'favorites'].includes(operation)) {
    try {
      const path = projectionPath(finalUrl); if (path === null) return 'malformed';
      const request = { schemaVersion: 1, sourceId: SOURCE_ID, requestId: 'classify' };
      if (operation === 'home') {
        const list = /^\/list-([0-3])([1-8])\/([1-9]\d{0,4})\.html$/.exec(path);
        const tagged = /^\/tags-([0-3])([1-8])\/([^/]+)\/([1-9]\d{0,4})\.html$/.exec(path);
        if (!list && !tagged) return 'malformed';
        const match = (list ?? tagged)!;
        const tagIndex = tagged ? TAG_NAMES.findIndex((name) => encodeURIComponent(name) === tagged[3]) : -1;
        if (tagged && tagIndex < 0) return 'malformed';
        const tag = tagged ? `tag-${tagIndex}` : 'all'; const page = Number(match[tagged ? 4 : 3]);
        const selectedFilters = { category: match[1]!, sort: match[2]!, tag };
        const parsed = parseHomeV2Core(html, finalUrl, { ...request, schemaVersion: 2, selectedFilters,
          cursor: page === 1 ? null : `home2:${homeBinding({ ...request, schemaVersion: 2, selectedFilters, cursor: null })}:${page}` });
        return 'kind' in parsed ? projectionClassification(parsed.code) : 'ok';
      }
      if (operation === 'account') {
        if (path !== '/my/view') return 'malformed';
        const parsed = parseAccountV1(html, finalUrl, request);
        if (parsed === undefined) return 'malformed';
        return 'kind' in parsed ? projectionClassification(parsed.code) : parsed.state === 'anonymous' ? 'session-required' : 'ok';
      }
      if (operation === 'history') {
        if (path !== '/my/view') return 'malformed';
        const parsed = parseReadHistoryPageV1Core(html, finalUrl, { ...request, cursor: null });
        return 'kind' in parsed ? projectionClassification(parsed.code) : 'ok';
      }
      const match = /^\/my\/favorite\/udate\/([1-9]\d{0,4})$/.exec(path); if (!match) return 'malformed';
      const parsed = parseFavoritesPageV1Core(html, finalUrl, { ...request,
        cursor: match[1] === '1' ? null : `favorites1:${match[1]}` });
      return 'kind' in parsed ? projectionClassification(parsed.code) :
        parsed.membershipComplete || parsed.items.length || parsed.nextCursor !== null ? 'ok' : 'malformed';
    } catch { return 'malformed'; }
  }
  try {
    const path = finalUrl.startsWith(`${ORIGIN}/`) ? finalUrl.slice(ORIGIN.length) : null; if (path === null) return 'malformed';
    const tagged = /^\/tags-([0-3])([1-8])\/([^/]+)\/([1-9]\d{0,4})\.html$/.exec(path);
    if (tagged) {
      const request: SearchRequest = { schemaVersion: 1, sourceId: SOURCE_ID, requestId: 'classify', kind: 'keyword', value: decodeURIComponent(tagged[3]!), authorId: null,
        filters: { category: tagged[1]!, sort: tagged[2]! }, cursor: null };
      const page = Number(tagged[4]); if (page > 1) request.cursor = cursor(request, page);
      return parseSearchStepV1(html, finalUrl, request, 0).kind === 'page' ? 'ok' : 'malformed';
    }
    const id = idFromPath(path);
    if (id === null) return 'malformed';
    parseDetail(html, id);
    return 'ok';
  } catch (error) { return readClassification(error); }
};
const projectionClassification = (code: string): string => {
  if (code === 'login-required') return 'session-required';
  if (code === 'cursor-expired') return 'expired-cursor';
  return ['session-expired', 'verification-required', 'rate-limited', 'access-denied', 'method-rejected', 'server-unavailable', 'maintenance'].includes(code) ? code : 'malformed';
};
// Host API 1.4 projections. Hikari pins GET/list and protected-page selectors,
// but provides display-name evidence only: a nickname is NEVER a stable account ID.
type ProjectionRequest = { schemaVersion: number; sourceId: string; requestId: string };
type HomeRequest = ProjectionRequest & { selectedFilters: Record<string, string>; cursor: string | null };
type PagingRequest = ProjectionRequest & { cursor: string | null };
type StateRequest = ProjectionRequest & { bookId: string; accountId: string | null };
type AccountEvidence = { id: string | null; displayName: string };
type ProjectionCode = 'invalid-input' | 'cursor-expired' | 'login-required' | 'session-expired' | 'verification-required' | 'rate-limited' | 'access-denied' | 'method-rejected' | 'server-unavailable' | 'maintenance' | 'malformed' | 'empty-content' | 'incomplete' | 'capped';
const projectionFail = (code: ProjectionCode): never => fail(`TSUYOMI_PROJECTION:${code}`);
const projection = <T,>(r: ProjectionRequest, operation: () => T) => {
  try {
    const result = operation();
    if (utf8Bytes(JSON.stringify(result)) > 256 * 1024) projectionFail('capped');
    return result;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const code = error.message.startsWith('TSUYOMI_PROJECTION:') ? error.message.slice(19) :
      ['MALFORMED_SOURCE_RESPONSE', 'CHAPTER_IDENTITY_MISMATCH', 'ORIGIN_NOT_GRANTED'].includes(error.message) ? 'malformed' : null;
    if (!code) throw error;
    return { kind: 'error' as const, sourceId: r.sourceId, requestId: r.requestId, code: code as ProjectionCode };
  }
};
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const plainText = (value: unknown, max: number): value is string => {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(value)) return false;
  let count = 0; for (const _point of value) { if (++count > max) return false; }
  return true;
};
const projectionInput = (r: ProjectionRequest, version: number, fields: string[]): void => {
  if (!record(r) || Object.keys(r).sort().join(',') !== ['schemaVersion', 'sourceId', 'requestId', ...fields].sort().join(',') ||
      r.schemaVersion !== version || r.sourceId !== SOURCE_ID || typeof r.requestId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(r.requestId)) projectionFail('invalid-input');
};
const pagingInput = (r: PagingRequest): void => {
  projectionInput(r, 1, ['cursor']);
  if (!(r.cursor === null || plainText(r.cursor, 1024) && utf8Bytes(r.cursor) <= 1024)) projectionFail('invalid-input');
};
const projectionPath = (url: string): string | null => {
  if (typeof url !== 'string' || url.length > 4096 || /[\u007f-\u009f]/u.test(url) || !url.startsWith(`${ORIGIN}/`) || safeUrl(url, `${ORIGIN}/`) !== url) return null;
  return url.slice(ORIGIN.length);
};
const loginForm = (markup: string): boolean => [...markup.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)].some((form) => {
  const action = attr(form[1]!, 'action');
  return action !== null && safeUrl(action, `${ORIGIN}/`) === `${ORIGIN}/login` && /<input\b[^>]*\bname\s*=\s*["']email["']/i.test(form[2]!) && /<input\b[^>]*\bname\s*=\s*["']password["']/i.test(form[2]!);
});
// Current-site protected reads can return a fragment, not a complete login page.
// Inspect only a closed static grammar; never execute scripts or follow their URLs.
const loginRedirectFragment = (html: string): boolean => {
  if (/<\/?(?:html|head|body)\b/i.test(html)) return false;
  const unit = /\s+|<!--[\s\S]*?-->|<(script|meta)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/giy;
  const attribute = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  let redirects = 0;
  for (let at = 0; at < html.length;) {
    unit.lastIndex = at; const element = unit.exec(html); if (!element) return false;
    at = unit.lastIndex; if (!element[1]) continue;
    const name = element[1].toLowerCase(); const raw = element[2]!; const attributes = new Map<string, string | null>();
    for (let offset = 0; offset < raw.length;) {
      while (offset < raw.length && /\s/.test(raw[offset]!)) offset++;
      if (offset === raw.length || name === 'meta' && /^\/\s*$/.test(raw.slice(offset))) break;
      attribute.lastIndex = offset; const parsed = attribute.exec(raw); if (!parsed) return false;
      const key = parsed[1]!.toLowerCase();
      if (attributes.has(key) || !(name === 'meta' ? ['charset', 'http-equiv', 'content'].includes(key) : ['src', 'type', 'language', 'charset', 'async', 'defer', 'nonce', 'integrity', 'crossorigin', 'referrerpolicy', 'data-cf-beacon'].includes(key))) return false;
      const value = parsed[2] ?? parsed[3] ?? parsed[4];
      attributes.set(key, value === undefined ? null : entity(value)); offset = attribute.lastIndex;
      if (offset < raw.length && !/\s/.test(raw[offset]!) && !(name === 'meta' && /^\/\s*$/.test(raw.slice(offset)))) return false;
    }
    if (name === 'meta') {
      const charset = attributes.size === 1 && /^utf-8$/i.test(attributes.get('charset') ?? '');
      const contentType = attributes.size === 2 && /^content-type$/i.test(attributes.get('http-equiv') ?? '') && /^text\/html;\s*charset=utf-8$/i.test(attributes.get('content') ?? '');
      if (!charset && !contentType) return false;
      continue;
    }
    const close = /<\/script\s*>/gi; close.lastIndex = at; const end = close.exec(html); if (!end) return false;
    const script = html.slice(at, end.index); at = close.lastIndex;
    if (attributes.has('src')) { if (!attributes.get('src')?.trim() || script.trim()) return false; continue; }
    if (attributes.has('data-cf-beacon')) return false;
    const language = attributes.get('language');
    const type = (attributes.get('type') ?? (language ? `text/${language}` : '')).trim();
    if (!/^(?:|module|(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i.test(type)) return false;
    const assignment = /^\s*(?:window\s*\.\s*)?location(?:\s*\.\s*href)?\s*=\s*(["'])([^"'\\\r\n\u2028\u2029]+)\1\s*;?\s*$/.exec(script);
    if (!assignment || ![`${ORIGIN}/my/login`, `${ORIGIN}/login`].includes(safeUrl(assignment[2]!, `${ORIGIN}/`) ?? '') || ++redirects !== 1) return false;
  }
  return redirects === 1;
};
const projectionHtml = (html: string, allowAnonymous = false, businessPage = false): string => {
  if (typeof html !== 'string') projectionFail('malformed');
  const classification = remediation(html, businessPage) ?? (!businessPage && loginForm(html) ? 'session-required' : null);
  if (classification && !(allowAnonymous && classification === 'session-required' && anonymousEvidence(html) && accountEvidence(html) === null)) projectionFail(classification === 'session-required' ? 'login-required' : classification === 'expired-cursor' ? 'cursor-expired' : classification as ProjectionCode);
  if (loginRedirectFragment(html)) projectionFail('login-required');
  const visible = text(html);
  if (/method not allowed|請求方法不允許|请求方法不允许/i.test(visible)) projectionFail('method-rejected');
  if (/maintenance|維護中|维护中/i.test(visible)) projectionFail('maintenance');
  if (/service unavailable|bad gateway|服務不可用|服务不可用/i.test(visible)) projectionFail('server-unavailable');
  if (!html.trim()) projectionFail('empty-content');
  if (!closed(html)) projectionFail('malformed');
  return html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
};
const projectionIdentity = (html: string, url: string): void => { requirePageIdentity(html, url); };
const TAG_NAMES = ['異世界', '轉生', '奇幻', '冒險', '戀愛', '魔法', '日輕', '原創', 'R15', 'R18', '百合', 'TS', '戰鬥', '校園', '喜劇'];
const TAG_LABELS = ['异世界', '转生', '奇幻', '冒险', '恋爱', '魔法', '日轻', '原创', 'R15', 'R18', '百合', 'TS', '战斗', '校园', '喜剧'];
const HOME_FILTERS = [
  ...FILTERS.map(({ scope: _scope, ...filter }) => ({ ...filter, options: filter.options.map((option) => ({ ...option })) })),
  { id: 'tag', label: '标签', defaultValue: 'all', options: [{ value: 'all', label: '全部' }, ...TAG_LABELS.map((label, index) => ({ value: `tag-${index}`, label }))] },
];
const homeFilters = () => HOME_FILTERS.map((filter) => ({ ...filter, options: filter.options.map((option) => ({ ...option })) }));
const homeSelection = (r: HomeRequest, id: string): string => r.selectedFilters[id] ?? HOME_FILTERS.find((f) => f.id === id)!.defaultValue;
const homeInput = (r: HomeRequest): void => {
  projectionInput(r, 2, ['selectedFilters', 'cursor']);
  if (!record(r.selectedFilters) || Object.keys(r.selectedFilters).length > 16 || !(r.cursor === null || plainText(r.cursor, 1024) && utf8Bytes(r.cursor) <= 1024)) projectionFail('invalid-input');
  for (const [id, value] of Object.entries(r.selectedFilters)) {
    if (!HOME_FILTERS.find((filter) => filter.id === id)?.options.some((option) => option.value === value)) projectionFail('invalid-input');
  }
};
const homeBinding = (r: HomeRequest): string => HOME_FILTERS.map((filter) => homeSelection(r, filter.id)).join(':');
const homePage = (r: HomeRequest): number => {
  if (r.cursor === null) return 1;
  const match = /^home2:([0-3]:[1-8]:(?:all|tag-\d{1,2})):(\d{1,5})$/.exec(r.cursor);
  if (!match || match[1] !== homeBinding(r) || Number(match[2]) < 2) projectionFail('cursor-expired');
  return Number(match![2]);
};
const homeRoute = (r: HomeRequest, page: number): string => {
  const categorySort = `${homeSelection(r, 'category')}${homeSelection(r, 'sort')}`;
  const tag = homeSelection(r, 'tag');
  return tag === 'all' ? `/list-${categorySort}/${page}.html` : `/tags-${categorySort}/${encodeURIComponent(TAG_NAMES[Number(tag.slice(4))]!)}/${page}.html`;
};
const bookSummary = (markup: string, linkAttributes: string, titleMarkup: string): Summary | null => {
  const href = attr(linkAttributes, 'href'); const path = href ? safeUrl(href, `${ORIGIN}/`) : null;
  const bookId = path && path.startsWith(`${ORIGIN}/`) ? idFromPath(path.slice(ORIGIN.length)) : null;
  const title = text(titleMarkup);
  if (!bookId || !plainText(title, 512)) return null;
  let coverUrl = cardCoverUrl(markup);
  if (coverUrl && (coverUrl.length > 4096 || /[\u007f-\u009f]/u.test(coverUrl))) coverUrl = null;
  let author = field(markup, '作者|Author');
  if (author !== null && !plainText(author, 256)) author = null;
  return { sourceId: SOURCE_ID, remoteBookId: bookId!, title, author, coverUrl, canonicalUrl: `${ORIGIN}/detail/${bookId}.html` };
};
const cards = (scope: string, skipInvalid = false): Array<{ summary: Summary; card: string }> => {
  const result: Array<{ summary: Summary; card: string }> = []; const seen = new Set<string>();
  for (const match of scope.matchAll(/<([a-z][a-z0-9]*)\b([^>]*\bclass\s*=\s*["'][^"']*\bcard-title\b[^"']*["'][^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const nested = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(match[3] ?? '');
    const attributes = match[1]!.toLowerCase() === 'a' ? match[2]! : nested?.[1];
    if (!attributes) { if (skipInvalid) continue; projectionFail('malformed'); }
    const card = surrounding(scope, match.index ?? 0, ['card', 'product-card']) ?? match[0];
    const summary = bookSummary(card, attributes!, match[3]!);
    if (summary === null) { if (!skipInvalid) projectionFail('malformed'); continue; }
    if (seen.has(summary.remoteBookId)) projectionFail('malformed');
    seen.add(summary.remoteBookId); result.push({ summary, card: card.replace(match[0], '') });
    if (result.length > 100) projectionFail('capped');
  }
  return result;
};
const cardSummaries = (scope: string): Summary[] => cards(scope, true).map(({ summary }) => summary);
const emptyList = (html: string): boolean => /沒有(?:搜尋|搜索|符合|收藏|觀看|閱讀)|没有(?:搜索|符合|收藏|观看|阅读)|尚無(?:收藏|觀看|閱讀)|暂无(?:收藏|观看|阅读)|查無|no (?:results|books|favorites|history)|0\s*(?:筆|笔|本)/i.test(text(html));
// A site pager declaring zero pages is the site's own empty-result evidence; it cannot accompany items.
const declaredEmpty = (items: number, staticNext?: { total: number }): boolean => {
  if (staticNext?.total !== 0) return false;
  if (items) projectionFail('malformed');
  return true;
};
// A disabled next control or explicit last-page link establishes exhaustion.
// Missing pagination on a nonempty list is unknown, not a fabricated last page.
const projectionNextPage = (html: string, current: number, routeAt: (page: number) => string, empty: boolean, total?: number): number | null => {
  const pager = body(html, ['pagination']);
  if (pager === null) { if (empty && emptyList(html)) return null; projectionFail('incomplete'); }
  const future = new Set<number>(); let currentProof = false; let endProof = false;
  for (const control of children(pager!)) {
    const disabled = (attr(control.attributes, 'class') ?? '').split(/\s+/).includes('disabled');
    const active = (attr(control.attributes, 'class') ?? '').split(/\s+/).includes('active') || attr(control.attributes, 'aria-current') === 'page';
    const label = text(control.inner);
    if (active && label === String(current)) currentProof = true;
    if (disabled && /下一[页頁]|next|[›»]/i.test(label)) endProof = true;
    const links = control.tag === 'a' ? [control] : [...control.inner.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((m) => ({ tag: 'a', attributes: m[1]!, inner: m[2]! }));
    for (const link of links) {
      const href = attr(link.attributes, 'href');
      const next = /下一[页頁]|next|[›»]/i.test(text(link.inner)) || attr(link.attributes, 'rel') === 'next';
      if (disabled) continue;
      const match = href ? /\/(\d{1,5})(?:\.html)?$/.exec(href) : null;
      if (!match || !matchesPageUrl(href!, `${ORIGIN}${routeAt(Number(match[1]))}`, `${ORIGIN}/`)) continue;
      const page = Number(match[1]); if (page < 1 || total !== undefined && page > total) continue;
      if (page === current) currentProof = true;
      if (page > current) future.add(page);
      if (next && page !== current + 1) projectionFail('malformed');
      if (/最[後后]一[頁页]|末[頁页]|last/i.test(text(link.inner)) && page === current) endProof = true;
    }
  }
  if (!currentProof || endProof && future.size > 0) projectionFail('malformed');
  if (future.size > 0) {
    if (!future.has(current + 1)) projectionFail('incomplete');
    if (current >= 99999) projectionFail('capped');
    return current + 1;
  }
  if (!endProof) projectionFail('incomplete');
  return null;
};
// Read only the site's literal bootpag metadata; surrounding JavaScript is
// neither interpreted nor required to match an execution-proof grammar.
const homeStaticNextPage = (html: string, current: number, routeAt: (page: number) => string, homeRequest?: HomeRequest): { next: number | null; total: number } | undefined => {
  if (html.length > 2 * 1024 * 1024) projectionFail('capped');
  const markup = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(template|noscript|object|style|textarea|title|iframe|xmp|noembed|noframes)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  let metadata: { next: number | null; total: number } | undefined;
  if (body(readingMarkup(markup), ['page-selection']) !== null) {
    for (const script of markup.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi)) {
      const type = attr(script[1]!, 'type') ?? '';
      if (attr(script[1]!, 'src') !== null || !/^(?:|module|(?:application|text)\/(?:java|ecma)script)$/i.test(type)) continue;
      // String/comment alternatives prevent a quoted example from becoming
      // pager data. Only a literal selector and literal options are consumed.
      const calls = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\$|jQuery)\s*\(\s*(["'])#page-selection\1\s*\)\s*\.\s*bootpag\s*\(\s*\{((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^{}"'])*)\}\s*\)/g;
      for (const call of script[2]!.matchAll(calls)) {
        if (call[2] === undefined) continue;
        const fields = new Map<string, string>();
        for (const field of call[2].matchAll(/(?:^|,)\s*(?:([A-Za-z_$][\w$]*)|"([^"\\]*)"|'([^'\\]*)')\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^,]+)(?=,|$)/g)) {
          const name = field[1] ?? field[2] ?? field[3]!;
          if (!['page', 'total', 'href'].includes(name)) continue;
          if (fields.has(name)) projectionFail('malformed');
          fields.set(name, field[4]!.trim());
        }
        const page = fields.get('page') ?? '', totalValue = fields.get('total') ?? '', href = fields.get('href') ?? '';
        if (page !== String(current) || !/^(?:0|[1-9]\d*)$/.test(totalValue) || !/^(["'])[^\\\r\n]*\1$/.test(href)) projectionFail('malformed');
        if (totalValue.length > 5) projectionFail('capped');
        const total = Number(totalValue), template = href.slice(1, -1);
        if (template.split('{{number}}').length !== 2) projectionFail('malformed');
        const rendered = (number: number): string => encodeURI(template.replace('{{number}}', String(number))).replace(/%25([0-9a-f]{2})/gi, '%$1');
        if (!matchesPageUrl(rendered(current), `${ORIGIN}${routeAt(current)}`, `${ORIGIN}/`) || !matchesPageUrl(rendered(current + 1), `${ORIGIN}${routeAt(current + 1)}`, `${ORIGIN}/`)) {
          // Guest requests for another category can receive the original list's
          // pager without a redirect. Do not relabel that page as the selection.
          if (homeRequest && homeSelection(homeRequest, 'category') !== '2' &&
              matchesPageUrl(rendered(current), `${ORIGIN}/list-21/${current}.html`, `${ORIGIN}/`) &&
              matchesPageUrl(rendered(current + 1), `${ORIGIN}/list-21/${current + 1}.html`, `${ORIGIN}/`)) {
            const pageMarkup = readingMarkup(markup);
            if (accountEvidence(pageMarkup) === null && anonymousEvidence(pageMarkup)) {
              projectionIdentity(pageMarkup, `${ORIGIN}/list-21/${current}.html`);
              projectionFail('login-required');
            }
          }
          projectionFail('malformed');
        }
        if (total < current && !(total === 0 && current === 1)) projectionFail('malformed');
        const next = total <= current ? null : current + 1;
        if (metadata && (metadata.total !== total || metadata.next !== next)) projectionFail('malformed');
        metadata = { total, next };
      }
    }
  }
  return metadata;
};
export const buildHomeRequestV2 = (r: HomeRequest) => projection(r, () => { homeInput(r); return get(homeRoute(r, homePage(r))); });
const parseHomeV2Core = (html: string, finalUrl: string, r: HomeRequest) => projection(r, () => {
  homeInput(r); const page = homePage(r); const expected = homeRoute(r, page);
  const path = projectionPath(finalUrl); if (path === null) projectionFail('malformed');
  const markup = projectionHtml(html, false, path === expected && closed(html) && Boolean(body(readingMarkup(html), ['offcanvas-wrapper'])?.trim()));
  if (path !== expected) projectionFail('malformed');
  const scope = body(markup, ['offcanvas-wrapper']); if (scope === null) projectionFail('malformed');
  const title = first(markup, [/<h1\b[^>]*>([\s\S]*?)<\/h1>/i, /<title\b[^>]*>([\s\S]*?)<\/title>/i]);
  if (!plainText(title, 512)) projectionFail('malformed');
  const items = cardSummaries(scope!);
  const routeAt = (p: number): string => homeRoute(r, p);
  const staticNext = homeStaticNextPage(html, page, routeAt, r);
  projectionIdentity(markup, finalUrl);
  if (!declaredEmpty(items.length, staticNext) && !items.length && !emptyList(scope!)) projectionFail('malformed');
  const rendered = body(markup, ['pagination']) !== null;
  const next = rendered || staticNext === undefined ? projectionNextPage(markup, page, routeAt, items.length === 0, staticNext?.total) : staticNext.next;
  if (rendered && staticNext !== undefined && next !== staticNext.next) projectionFail('malformed');
  return { schemaVersion: 2, sourceId: r.sourceId, requestId: r.requestId, title: title!, filters: homeFilters(), selectedFilters: { ...r.selectedFilters },
    sections: [{ id: 'catalogue', title: '全部', items: items.map((summary) => ({ summary, thread: null })) }],
    features: [],
    tagReferences: TAG_NAMES.map((name, index) => ({ id: `tag-${index}`, name })),
    nextCursor: next === null ? null : `home2:${homeBinding(r)}:${next}`, complete: next === null };
});
const cleanAccountName = (value: string): string => value
  .replace(/([A-Za-z_][A-Za-z0-9_]*?)(\d{4,})(?:\.\d+)?\s*EXP(?:\b|(?=[^A-Za-z]))/gi, (_, name: string, digits: string) => `${name}${digits.length > 4 ? digits.slice(0, -4) : ''}`)
  .replace(/(^|[^A-Za-z0-9_])\d+(?:\.\d+)?\s*EXP(?:\b|(?=[^A-Za-z]))/gi, '$1 ').replace(/\s+/g, ' ').trim();
const accountEvidence = (markup: string): AccountEvidence | null => {
  const navbar = body(markup, ['navbar']); if (navbar === null) return null;
  const candidates: string[] = [];
  for (const link of navbar.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(link[1]!, 'href'); const url = href ? safeUrl(href, `${ORIGIN}/`) : null;
    if (!url || ![`${ORIGIN}/my/view`, `${ORIGIN}/my/profile`].includes(url)) continue;
    const direct = text(link[2]!.replace(/<([a-z][a-z0-9]*)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
    const name = cleanAccountName(direct || text(link[2]!));
    if (!plainText(name, 32) || /登入|登录|收藏|觀看|观看|閱讀|阅读|會員中心|会员中心/.test(name)) continue;
    candidates.push(name);
  }
  const names = [...new Set(candidates)]; if (names.length > 1) projectionFail('malformed');
  return names.length ? { id: null, displayName: names[0]! } : null;
};
const anonymousEvidence = (markup: string): boolean => {
  if (loginForm(markup)) return true;
  const mobileMenu = body(markup, ['mobile-menu']);
  const offcanvas = mobileMenu === null ? null : body(mobileMenu, ['offcanvas-menu']);
  const scopes = [body(markup, ['navbar']), offcanvas === null ? null : body(offcanvas, ['menu'])];
  return scopes.some((scope) => scope !== null && [...scope.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].some((link) => {
    const href = attr(link[1]!, 'href');
    return href !== null && [`${ORIGIN}/my/login`, `${ORIGIN}/login`].includes(safeUrl(href, `${ORIGIN}/`) ?? '') && /^(?:登入|登录|會員登入|会员登录|login|log in)(?:\s*\/\s*(?:註冊|注册|register))?$/i.test(text(link[2]!));
  }));
};
export const parseAccountV1 = (html: string, finalUrl: string, r: ProjectionRequest) => projection(r, () => {
  projectionInput(r, 1, []); const path = projectionPath(finalUrl) ?? projectionFail('malformed');
  const favorites = /^\/my\/favorite\/udate\/[1-9]\d{0,4}$/.test(path);
  if (!favorites && !['/my/profile', '/my/view', '/my/login', '/login'].includes(path)) projectionFail('malformed');
  const markup = projectionHtml(html, true); projectionIdentity(markup, finalUrl);
  const account = favorites ? protectedAccount(markup) : accountEvidence(markup);
  if (account && anonymousEvidence(markup)) projectionFail('malformed');
  if (account && (favorites || ['/my/profile', '/my/view'].includes(path))) return { schemaVersion: 1, sourceId: r.sourceId, requestId: r.requestId, state: 'authenticated' as const, account };
  if (!account && anonymousEvidence(markup)) return { schemaVersion: 1, sourceId: r.sourceId, requestId: r.requestId, state: 'anonymous' as const, account: null };
  projectionFail('malformed');
});
const protectedAccount = (markup: string): AccountEvidence => {
  const account = accountEvidence(markup);
  if (!account) projectionFail(anonymousEvidence(markup) ? 'login-required' : 'malformed');
  if (anonymousEvidence(markup)) projectionFail('malformed');
  return account!;
};
const tableSummary = (row: string): Summary | null => {
  const title = body(row, ['product-title']);
  const links = [...(title ?? row).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].filter((link) => {
    const href = attr(link[1]!, 'href'); const url = href ? safeUrl(href, `${ORIGIN}/`) : null;
    return url !== null && url.startsWith(`${ORIGIN}/detail/`);
  });
  if (links.length !== 1) return null;
  return bookSummary(row, links[0]![1]!, title ?? links[0]![2]!);
};
// Nullable remote IDs remain native-credential isolated, never nicknames or
// portable account identities. Only explicit credential-bound native writes use them.
const completeTable = (scope: string): void => {
  if ((scope.match(/<table\b/gi) ?? []).length !== 1 || (scope.match(/<\/table\s*>/gi) ?? []).length !== 1 ||
      (scope.match(/<tbody\b/gi) ?? []).length !== (scope.match(/<\/tbody\s*>/gi) ?? []).length ||
      (scope.match(/<tr\b/gi) ?? []).length !== (scope.match(/<\/tr\s*>/gi) ?? []).length) projectionFail('malformed');
};
const historyObservation = (markup: string) => {
  const account = protectedAccount(markup); const scope = body(markup, ['table-responsive']);
  if (scope === null) projectionFail('malformed'); completeTable(scope!);
  const items: Array<{ summary: Summary; chapter: { chapterId: string; title: string; canonicalUrl: string }; precision: 'chapter'; remoteReadAt: null }> = [];
  const seen = new Set<string>(); let explicitEmpty = false; let rows = 0;
  for (const row of scope!.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    if (!/<td\b/i.test(row[1]!)) continue;
    rows++;
    if (!/href\s*=/i.test(row[1]!) && emptyList(row[1]!)) { if (items.length || explicitEmpty) projectionFail('malformed'); explicitEmpty = true; continue; }
    if (explicitEmpty) projectionFail('malformed');
    const summary = tableSummary(row[1]!); const chapterScope = body(row[1]!, ['book-ep']);
    if (summary === null) continue;
    const links = [...(chapterScope ?? row[1]!).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].filter((link) => {
      const href = attr(link[1]!, 'href'); const url = href ? safeUrl(href, `${ORIGIN}/`) : null;
      return url !== null && url.startsWith(`${ORIGIN}/forum/`);
    });
    if (links.length !== 1) continue;
    if (seen.has(summary.remoteBookId)) projectionFail('malformed');
    const href = attr(links[0]![1]!, 'href'); const canonicalUrl = href ? safeUrl(href, `${ORIGIN}/`) : null;
    const chapter = canonicalUrl ? /^https:\/\/www\.esjzone\.one\/forum\/(\d{1,20})\/(\d{1,20})\.html$/.exec(canonicalUrl) : null;
    const title = text(attr(links[0]![1]!, 'data-title') ?? links[0]![2]!);
    if (!chapter || !plainText(title, 512)) continue;
    seen.add(summary.remoteBookId); items.push({ summary, chapter: { chapterId: chapter![2]!, title, canonicalUrl: canonicalUrl! }, precision: 'chapter', remoteReadAt: null });
    if (items.length > 100) projectionFail('capped');
  }
  if (!items.length && !emptyList(scope!) && rows === 0) projectionFail('malformed');
  if (body(markup, ['pagination']) !== null) projectionFail('incomplete');
  return { accountId: account.id, items, nextCursor: null, complete: true };
};
const parseReadHistoryPageV1Core = (html: string, finalUrl: string, r: PagingRequest) => projection(r, () => {
  pagingInput(r); if (r.cursor !== null) projectionFail('cursor-expired');
  const path = projectionPath(finalUrl); if (path === null) projectionFail('malformed');
  const markup = projectionHtml(html); if (path !== '/my/view') projectionFail('malformed'); projectionIdentity(markup, finalUrl); const page = historyObservation(markup);
  return { schemaVersion: 1, sourceId: r.sourceId, requestId: r.requestId, ...page };
});
const favoritePageNumber = (r: PagingRequest): number => {
  if (r.cursor === null) return 1;
  const match = /^favorites1:([1-9]\d{0,4})$/.exec(r.cursor);
  if (!match || Number(match[1]) < 2) projectionFail('cursor-expired');
  return Number(match![1]);
};
// The listed card/row text (update date, latest chapter, counts) is the only
// update information on a favorites page. Hashing it gives the host an opaque
// comparable revision; the source never claims that anything changed.
const metadataRevision = (markup: string): string | null => {
  const listed = text(markup); if (!listed) return null;
  let hash = 2166136261;
  for (let i = 0; i < listed.length; i++) hash = Math.imul(hash ^ listed.charCodeAt(i), 16777619);
  return `esj1:${(hash >>> 0).toString(16)}:${listed.length}`;
};
const favoriteRows = (markup: string) => {
  const account = protectedAccount(markup); const table = body(markup, ['table-responsive']);
  const scope = table ?? body(markup, ['offcanvas-wrapper']); if (scope === null) projectionFail('malformed');
  const items: Array<{ summary: Summary; recordId: null; metadataRevision: string | null }> = []; const seen = new Set<string>(); let explicitEmpty = false; let membershipComplete = true;
  let structuralEmpty = false;
  if (table !== null) {
    completeTable(table);
    // An empty wrapper or an unrecognized row is not a closed empty table.
    structuralEmpty = /^\s*<table\b[^>]*>\s*(?:<thead\b[^>]*>[\s\S]*?<\/thead\s*>\s*)?<tbody\b[^>]*>\s*<\/tbody\s*>\s*<\/table\s*>\s*$/i.test(table) &&
      !/<td\b/i.test(table) && (table.match(/<tbody\b/gi) ?? []).length === 1;
    // Skip only proper column headings. A broken body row with no data cell
    // still leaves unknown membership, even if another row is usable.
    const dataRows = table.replace(/<thead\b[^>]*>([\s\S]*?)<\/thead\s*>/gi, (heading: string) => /<td\b/i.test(heading) ? heading : '');
    for (const row of dataRows.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      if (!/<td\b/i.test(row[1]!)) { membershipComplete = false; continue; }
      if (!/href\s*=/i.test(row[1]!) && emptyList(row[1]!)) { if (items.length || explicitEmpty || !membershipComplete) projectionFail('malformed'); explicitEmpty = true; continue; }
      if (explicitEmpty) projectionFail('malformed');
      if (body(row[1]!, ['product-info']) === null) { membershipComplete = false; continue; }
      const summary = tableSummary(row[1]!); if (summary === null) { membershipComplete = false; continue; }
      if (seen.has(summary.remoteBookId)) projectionFail('malformed');
      seen.add(summary.remoteBookId); items.push({ summary, recordId: null, metadataRevision: metadataRevision(row[1]!.replace(body(row[1]!, ['product-title']) ?? '', '')) });
      if (items.length > 100) projectionFail('capped');
    }
  } else {
    const parsed = cards(scope!, true);
    const declared = [...scope!.matchAll(/\bclass\s*=\s*["'][^"']*\bcard-title\b/gi)].length;
    membershipComplete = parsed.length === declared;
    if (parsed.length === 0 && declared === 0 && !/\/detail\/\d+\.html/i.test(scope!) && emptyList(scope!)) {
      explicitEmpty = true;
    }
    for (const { summary, card } of parsed) items.push({ summary, recordId: null, metadataRevision: metadataRevision(card) });
  }
  return { accountId: account.id, items, membershipComplete, structuralEmpty, explicitEmpty };
};
const favoritesObservation = (html: string, markup: string, page: number, rows = favoriteRows(markup)) => {
  const { items, membershipComplete, structuralEmpty, explicitEmpty } = rows;
  const routeAt = (p: number): string => `/my/favorite/udate/${p}`;
  const staticNext = homeStaticNextPage(html, page, routeAt);
  const rendered = body(markup, ['pagination']) !== null;
  if (!rendered && [...markup.matchAll(/<[a-z][a-z0-9]*\b([^>]*)>/gi)].some((tag) =>
    attr(tag[1]!, 'id') === 'pagination' || (attr(tag[1]!, 'class') ?? '').split(/\s+/).includes('pagination'))) projectionFail('malformed');
  if (staticNext?.total === 0 && (items.length || !membershipComplete)) projectionFail('malformed');
  if (!items.length && membershipComplete && !structuralEmpty && !explicitEmpty && staticNext?.total !== 0) projectionFail('malformed');
  if (!rendered && staticNext === undefined) {
    if (!structuralEmpty) projectionFail('incomplete');
    if (page !== 1) projectionFail('malformed');
  }
  const next = rendered ? projectionNextPage(markup, page, routeAt, items.length === 0, staticNext?.total) : staticNext?.next ?? null;
  if (rendered && staticNext !== undefined && next !== staticNext.next) projectionFail('malformed');
  return { accountId: rows.accountId, topology: 'flat' as const, items, nextCursor: next === null ? null : `favorites1:${next}`, complete: next === null, membershipComplete };
};
const parseFavoritesPageV1Core = (html: string, finalUrl: string, r: PagingRequest) => projection(r, () => {
  pagingInput(r); const number = favoritePageNumber(r);
  const path = projectionPath(finalUrl); if (path === null) projectionFail('malformed');
  const markup = projectionHtml(html); if (path !== `/my/favorite/udate/${number}`) projectionFail('malformed'); projectionIdentity(markup, finalUrl);
  const page = favoritesObservation(html, markup, number);
  return { schemaVersion: 1, sourceId: r.sourceId, requestId: r.requestId, ...page };
});
export const parseFavoriteStateV1 = (html: string, finalUrl: string, r: StateRequest) => projection(r, () => {
  projectionInput(r, 1, ['bookId', 'accountId']);
  if (!plainText(r.bookId, 20) || !/^\d{1,20}$/.test(r.bookId) || !(r.accountId === null || plainText(r.accountId, 1024) && utf8Bytes(r.accountId) <= 1024)) projectionFail('invalid-input');
  const path = projectionPath(finalUrl) ?? projectionFail('malformed');
  const markup = projectionHtml(html); const match = /^\/my\/favorite\/udate\/([1-9]\d{0,4})$/.exec(path);
  if (!match) projectionFail('malformed');
  projectionIdentity(markup, finalUrl); const rows = favoriteRows(markup);
  if (rows.accountId !== r.accountId) projectionFail('malformed');
  const proof = { sourceId: r.sourceId, requestId: r.requestId, bookId: r.bookId, accountId: r.accountId };
  const item = rows.items.find((item) => item.summary.remoteBookId === r.bookId);
  if (item) return { ...proof, observedPresent: true, recordId: item.recordId, complete: true };
  // Omitted rows cannot be mistaken for normal partial-page evidence by a
  // native traversal aggregating multiple list pages.
  if (!rows.membershipComplete) projectionFail('incomplete');
  if (Number(match![1]) !== 1) return { ...proof, observedPresent: null, recordId: null, complete: false };
  const page = favoritesObservation(html, markup, Number(match![1]), rows);
  return { ...proof, observedPresent: page.complete ? false : null, recordId: null, complete: page.complete };
});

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
const SHA256_ROUND_CONSTANTS = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
const digest256 = (value: string): string => {
  const bytes: number[] = [];
  for (const character of value) {
    const cp = character.codePointAt(0)!;
    if (cp < 128) bytes.push(cp); else if (cp < 2048) bytes.push(192 | cp >> 6, 128 | cp & 63);
    else if (cp < 65536) bytes.push(224 | cp >> 12, 128 | cp >> 6 & 63, 128 | cp & 63);
    else bytes.push(240 | cp >> 18, 128 | cp >> 12 & 63, 128 | cp >> 6 & 63, 128 | cp & 63);
  }
  const bitLength = bytes.length * 8; bytes.push(128); while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bitLength / 2 ** (i * 8)) & 255);
  const hash = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]; const words = new Array<number>(64);
  const rotate = (n: number, b: number): number => n >>> b | n << 32 - b;
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) words[i] = bytes[offset + i * 4]! << 24 | bytes[offset + i * 4 + 1]! << 16 | bytes[offset + i * 4 + 2]! << 8 | bytes[offset + i * 4 + 3]!;
    for (let i = 16; i < 64; i++) { const a = words[i - 15]!, b = words[i - 2]!; words[i] = ((rotate(a, 7) ^ rotate(a, 18) ^ a >>> 3) + words[i - 16]! + (rotate(b, 17) ^ rotate(b, 19) ^ b >>> 10) + words[i - 7]!) | 0; }
    let [a,b,c,d,e,f,g,h] = hash as [number,number,number,number,number,number,number,number];
    for (let i = 0; i < 64; i++) { const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + (e & f ^ ~e & g) + SHA256_ROUND_CONSTANTS[i]! + words[i]!) | 0;
      const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + (a & b ^ a & c ^ b & c)) | 0; h=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0; }
    for (const [i, n] of [a,b,c,d,e,f,g,h].entries()) hash[i] = (hash[i]! + n) | 0;
  }
  return hash.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
};
export const parseSearchStepV1 = (...args: Parameters<typeof parseSearchStepCoreV1>) => {
  const result = parseSearchStepCoreV1(...args);
  if (result.kind !== 'page') return result;
  return { ...result, page: { ...result.page, items: result.page.items.map((item) => ({ ...item,
    coverUrl: item.coverUrl !== null && MEDIA_ORIGINS.some((origin) => item.coverUrl!.startsWith(`${origin}/`)) ? item.coverUrl : null })) } };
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
  return result;
};
export const parseDetailV2 = (html: string, remoteBookId: string) => {
  const result = parseDetail(html, remoteBookId); return { ...result, summary: mediaSummary(result.summary) };
};
export const parseChapterV2 = (...args: Parameters<typeof parseChapter>) => {
  const document = parseChapter(...args);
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
export const parseReadHistoryPageV1 = (...args: Parameters<typeof parseReadHistoryPageV1Core>) => mediaSummaries(parseReadHistoryPageV1Core(...args));
export const parseFavoritesPageV1 = (...args: Parameters<typeof parseFavoritesPageV1Core>) => mediaSummaries(parseFavoritesPageV1Core(...args));
type FavoriteMutationRequest = ProjectionRequest & {
  bookId: string; accountId: string | null; action: 'add' | 'remove'; recordId: string | null;
  current: { observedPresent: boolean; recordId: string | null; complete: true };
};
export const buildFavoriteMutationV1 = (body: string, finalUrl: string, r: FavoriteMutationRequest) => projection(r, () => {
  projectionInput(r, 1, ['bookId', 'accountId', 'action', 'recordId', 'current']);
  if (!/^[1-9]\d{0,19}$/.test(r.bookId) || !['add', 'remove'].includes(r.action) || r.recordId !== null ||
      !(r.accountId === null || typeof r.accountId === 'string' && r.accountId.trim() && r.accountId.length <= 1024) ||
      !r.current || Object.keys(r.current).sort().join(',') !== 'complete,observedPresent,recordId' ||
      r.current.complete !== true || typeof r.current.observedPresent !== 'boolean' || r.current.recordId !== r.recordId ||
      r.current.observedPresent !== (r.action === 'remove')) projectionFail('invalid-input');
  if (finalUrl !== `${ORIGIN}/detail/${r.bookId}` || typeof body !== 'string' || utf8Bytes(body) > 8192) projectionFail('malformed');
  const tokens = [...body.matchAll(/<JinJing>([\s\S]*?)<\/JinJing>/g)];
  if (tokens.length !== 1) projectionFail('malformed');
  const token = tokens[0]![1]!;
  if (!token || utf8Bytes(token) > 4096 || /[\u0000-\u001f\u007f]/.test(token)) projectionFail('malformed');
  return { schemaVersion: 1, sourceId: SOURCE_ID, requestId: r.requestId, bookId: r.bookId, accountId: r.accountId, action: r.action,
    request: { url: `${ORIGIN}/inc/mem_favorite.php`, method: 'POST', headers: { Authorization: token },
      decode: 'utf-8', cache: 'network-only', referrerUrl: `${ORIGIN}/` } };
});

const api = { sourceId: SOURCE_ID, buildFavoriteMutationV1, getSearchDescriptorV2, buildSearchRequestV2, parseSearchStepV2, parseDetailV2, parseChapterV2, getSearchDescriptorV1, buildSearchRequestV1, parseSearchStepV1, classifyPage, buildDetailRequest, parseDetail, buildDirectoryRequest, parseDirectory, buildUpdateCheckV2Request, parseUpdateCheckV2, buildChapterRequest, parseChapter, buildHomeRequestV2, parseHomeV2, parseAccountV1, parseReadHistoryPageV1, parseFavoritesPageV1, parseFavoriteStateV1 };
Reflect.set(globalThis, 'tsuyomiExtension', api);
export default api;
