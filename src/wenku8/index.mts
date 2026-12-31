// SPDX-FileCopyrightText: 2026 Tsuyomi Contributors
// SPDX-License-Identifier: AGPL-3.0-only

const SOURCE_ID = 'org.tsuyomi.wenku8';
const ORIGIN = 'https://www.wenku8.net';

type NetworkRequest = {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  decode: 'auto' | 'gb18030';
  cache: 'default' | 'validate' | 'network-only';
  semanticCacheKey?: string;
  form?: Record<string, string>;
  query?: Array<{ name: string; value: string }>;
  queryEncoding?: 'utf-8' | 'gb18030';
  referrerUrl?: string;
};

type BookSummary = {
  sourceId: string;
  remoteBookId: string;
  title: string;
  author: string | null;
  coverUrl: string | null;
  canonicalUrl: string;
  remoteTargetId?: string | null;
};
type HomeFilterSelection = Record<string, string>;

const HOME_VIEWS = {
  recommend: '推荐',
  category: '分类',
  ranking: '排行',
  completed: '完结',
} as const;


const HOME_RANKINGS = {
  lastupdate: '最近更新',
  postdate: '最新入库',
  allvisit: '总排行',
  monthvisit: '月排行',
  weekvisit: '周排行',
  dayvisit: '日排行',
  size: '字数排行',
  animated: '动画化',
  notanimated: '未动画化',
} as const;

const HOME_CATEGORY_SORTS = {
  '0': '按更新',
  '1': '按热门',
  '2': '只看完结',
  '3': '只看动画化',
} as const;

const HOME_CATEGORY_TAGS = {
  school: '校园',
  youth: '青春',
  love: '恋爱',
  healing: '治愈',
  group_portrait: '群像',
  sports: '竞技',
  music: '音乐',
  food: '美食',
  travel: '旅行',
  joy: '欢乐向',
  workplace: '职场',
  battle_of_wits: '斗智',
  brain_cavity: '脑洞',
  otaku_culture: '宅文化',
  pass_through: '穿越',
  fantasy: '奇幻',
  magic: '魔法',
  supernatural_ability: '异能',
  fighting: '战斗',
  science_fiction: '科幻',
  machine_warfare: '机战',
  warfare: '战争',
  adventure: '冒险',
  suspense: '悬疑',
  crime: '犯罪',
  revenge: '复仇',
  darkness: '黑暗',
  thrilling: '惊悚',
  apocalypse: '末日',
  game: '游戏',
  harem: '后宫',
  lily: '百合',
} as const;


type Diagnostic = { stage: string; safeCode: string };

const decodeEntities = (value: string): string => !value.includes('&') ? value : value
  .replace(/&#(x[0-9a-f]+|\d+);/gi, (_, numeric: string) => {
    const cp = numeric[0]?.toLowerCase() === 'x' ? Number.parseInt(numeric.slice(1), 16) : Number(numeric);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
  })
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'");

const stripTags = (value: string): string => decodeEntities(
  value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' '),
).replace(/\s+/g, ' ').trim();

const INLINE_MARKUP = '<(?!/?(?:br|td|tr|p|div|li)\\b)[^>]+>';
const UPDATE_DATE_LABEL = ['文章更新时间', '文章更新', '最后更新', '更新时间']
  .map((label) => [...label].join(`(?:\\s|${INLINE_MARKUP})*`))
  .join('|');
const normalizeCalendarDate = (value: string): string | null => {
  const match = /^\s*(\d{4})\s*(?:[-/.年])\s*(\d{1,2})\s*(?:[-/.月])\s*(\d{1,2})\s*(?:日)?(?:$|\D)/.exec(value);
  if (!match) return null;
  const year = Number.parseInt(match[1] ?? '', 10);
  const month = Number.parseInt(match[2] ?? '', 10);
  const day = Number.parseInt(match[3] ?? '', 10);
  const daysInMonth = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = daysInMonth[month - 1] ?? 0;
  return month >= 1 && month <= 12 && day >= 1 && day <= maxDay
    ? `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    : null;
};
const sourceUpdateDate = (html: string): string | null => {
  const inlineGap = `(?:\\s|${INLINE_MARKUP})*`;
  const matches = html.matchAll(new RegExp(
    `(?:${UPDATE_DATE_LABEL})${inlineGap}[：:]${inlineGap}((?:(?!<br\\b|</(?:td|tr|p|div|li)\\b)[\\s\\S]){0,200})`,
    'gi',
  ));
  for (const match of matches) {
    const normalized = normalizeCalendarDate(stripTags(match[1] ?? ''));
    if (normalized) return normalized;
  }
  return null;
};

// A quoted value can contain a literal '>'; keep it intact for attribute() and out of prose.
const TAG_ATTRIBUTES = /[^>"']*(?:(?:"[^"]*"|'[^']*')[^>"']*)*/.source;
const OPENING_TAG = `<([a-z][\\w-]*)(?=[\\s/>])(${TAG_ATTRIBUTES})>`;
const IMAGE_TAG = new RegExp(`<img(?=[\\s/>])(${TAG_ATTRIBUTES})>`, 'i');

const attribute = (attributes: string, name: string): string | null => {
  if (!attributes) return null;
  const fields = /(?:^|\s)([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (let match = fields.exec(attributes); match; match = fields.exec(attributes)) {
    if (match[1]!.toLowerCase() === name.toLowerCase()) return decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return null;
};

const absoluteUrl = (value: string, base = `${ORIGIN}/`): string => {
  const reference = /^(?:([a-z][a-z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(value.trim());
  const parent = /^(https?):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?(?:#.*)?$/i.exec(base);
  if (!reference || !parent) return '';
  const scheme = (reference[1] ?? parent[1]!).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return '';
  const authority = reference[2] ?? (reference[1] ? null : parent[2]);
  if (!authority) return '';
  const ownPath = reference[3] ?? '';
  const inherited = !reference[1] && reference[2] === undefined && ownPath === '';
  const path = inherited ? parent[3] || '/' : ownPath.startsWith('/') ? ownPath
    : reference[2] !== undefined ? `/${ownPath}` : `${parent[3]!.slice(0, parent[3]!.lastIndexOf('/') + 1)}${ownPath}`;
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '..') { if (segments.length > 1) segments.pop(); }
    else if (segment !== '.') segments.push(segment);
  }
  if (/(?:^|\/)\.{1,2}$/.test(path)) segments.push('');
  return `${scheme}://${authority.toLowerCase()}${segments.join('/') || '/'}${reference[4] ?? (inherited ? parent[4] ?? '' : '')}${reference[5] ?? ''}`;
};
const MEDIA_ORIGIN = 'https://img.wenku8.com';
const LEGACY_MEDIA_PATH = /^(?:https?:\/\/pic\.wenku8\.com)?(?:\/files\/article)?(\/image\/.+)$/i;
const absoluteMediaUrl = (value: string, base: string): string => {
  const trimmed = value.trim();
  const legacy = LEGACY_MEDIA_PATH.exec(trimmed);
  if (legacy?.[1]) return `${MEDIA_ORIGIN}${legacy[1]}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^http:\/\//i, 'https://');
  if (trimmed.startsWith('/')) return `${MEDIA_ORIGIN}${trimmed}`;
  return absoluteUrl(trimmed, base);
};


const matchesContainerIdentity = (attributes: string, identity: string): boolean => {
  const elementId = attribute(attributes, 'id')?.trim();
  if (elementId === identity) return true;
  const classes = attribute(attributes, 'class')?.split(/\s+/u).filter(Boolean) ?? [];
  return classes.includes(identity);
};

const balancedElementBody = (html: string, openingEnd: number, tagName: string): string | null => {
  const tags = new RegExp(`<\\/?${tagName}(?=[\\s/>])${TAG_ATTRIBUTES}>`, 'gi');
  tags.lastIndex = openingEnd;
  let depth = 1;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    const token = match[0] ?? '';
    if (/^<\//.test(token)) {
      depth -= 1;
      if (depth === 0) return html.slice(openingEnd, match.index);
    } else if (!/\/\s*>$/.test(token)) {
      depth += 1;
    }
  }
  return null;
};

const findContainer = (html: string, ids: string[]): string | null => {
  for (const id of ids) {
    const pattern = new RegExp(`<([a-z0-9]+)\\b[^>]*(?:id|class)\\s*=\\s*["'][^"']*${id}[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\1>`, 'i');
    const match = pattern.exec(html);
    if (match && match[2] !== undefined) return match[2];
  }
  return null;
};

const findBalancedContainer = (html: string, identities: string[]): string | null => {
  for (const identity of identities) {
    const openings = /<([a-z0-9]+)\b([^>]*)>/gi;
    for (let match = openings.exec(html); match; match = openings.exec(html)) {
      if (!matchesContainerIdentity(match[2] ?? '', identity)) continue;
      const body = balancedElementBody(html, openings.lastIndex, (match[1] ?? '').toLowerCase());
      if (body !== null) return body;
    }
  }
  return null;
};

const findBalancedContainerById = (html: string, id: string): string | null => {
  const openings = /<([a-z0-9]+)\b([^>]*)>/gi;
  for (let match = openings.exec(html); match; match = openings.exec(html)) {
    if (attribute(match[2] ?? '', 'id')?.trim() !== id) continue;
    const body = balancedElementBody(html, openings.lastIndex, (match[1] ?? '').toLowerCase());
    if (body !== null) return body;
  }
  return null;
};

const parseBookcaseQuery = (
  script: 'articleinfo' | 'readbookcase',
  query: string,
): { kind: 'book'; id: string } | { kind: 'chapter' } | { kind: 'invalid' } => {
  const fields = query.split('&').filter((part) => part.length > 0);
  if (script === 'articleinfo') {
    const idFields = fields.filter((field) => /^(?:id|aid|bid)=/i.test(field));
    const id = idFields.length === 1 ? /^(?:id|aid|bid)=(\d{1,12})$/i.exec(idFields[0] ?? '')?.[1] : undefined;
    return id ? { kind: 'book', id } : { kind: 'invalid' };
  }
  let aid: string | null = null;
  let bid: string | null = null;
  let id: string | null = null;
  let cid: string | null = null;
  for (const field of fields) {
    const pair = /^([^=]+)=(.*)$/.exec(field);
    if (!pair) continue;
    const key = pair[1]!.toLowerCase();
    const value = pair[2]!;
    if (key === 'aid') {
      if (aid !== null || !/^\d{1,12}$/.test(value)) return { kind: 'invalid' };
      aid = value;
    } else if (key === 'bid') {
      if (bid !== null || !/^\d{1,12}$/.test(value)) return { kind: 'invalid' };
      bid = value;
    } else if (key === 'id') {
      if (id !== null || !/^\d{1,12}$/.test(value)) return { kind: 'invalid' };
      id = value;
    } else if (key === 'cid') {
      if (cid !== null || !/^\d{1,16}$/.test(value)) return { kind: 'invalid' };
      cid = value;
    }
  }
  const bookId = aid !== null
    ? (id === null ? aid : null)
    : (id !== null && bid !== null ? null : (id ?? bid));
  if (bookId === null) return { kind: 'invalid' };
  if (cid !== null) return { kind: 'chapter' };
  return { kind: 'book', id: bookId };
};

const wenku8ArticleRoute = (href: string): string | null => {
  const decoded = decodeEntities(href).trim();
  // Admit legacy HTTP metadata links by identity only; emitted URLs still use HTTPS.
  const address = /^http:\/\//i.test(decoded) ? decoded : absoluteUrl(decoded, `${ORIGIN}/modules/article/`);
  const path = /^https?:\/\/www\.wenku8\.net(\/[^#]*)$/i.exec(address.split('#', 1)[0] ?? '')?.[1];
  return !path || /[\\\s]/.test(path) ? null : path;
};

const isBookcaseChapterUrl = (href: string): boolean => {
  const path = wenku8ArticleRoute(href);
  const query = path ? /^\/modules\/article\/readbookcase\.php\?(.+)$/i.exec(path)?.[1] : undefined;
  return query !== undefined && parseBookcaseQuery('readbookcase', query).kind === 'chapter';
};

const bookIdentityFromUrl = (href: string): { remoteBookId: string; canonicalUrl: string } | null => {
  const path = wenku8ArticleRoute(href);
  if (!path) return null;
  const staticId = /^\/book\/(\d{1,12})\.htm(?:\?.*)?$/i.exec(path)?.[1];
  if (staticId) return { remoteBookId: staticId, canonicalUrl: `${ORIGIN}/book/${staticId}.htm` };
  const dynamic = /^\/modules\/article\/(articleinfo|readbookcase)\.php\?(.+)$/i.exec(path);
  if (!dynamic) return null;
  const parsed = parseBookcaseQuery(dynamic[1]!.toLowerCase() as 'articleinfo' | 'readbookcase', dynamic[2]!);
  return parsed.kind === 'book' ? { remoteBookId: parsed.id, canonicalUrl: `${ORIGIN}/book/${parsed.id}.htm` } : null;
};

const firstText = (html: string, patterns: RegExp[]): string | null => {
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    const text = match?.[1] ? stripTags(match[1]) : '';
    if (text) return text;
  }
  return null;
};
const detailIntroduction = (html: string): string | null => {
  const labelled = /<span\b[^>]*>\s*(?:内容简介|作品简介|小说简介)\s*[：:]\s*<\/span>\s*(?:<br\s*\/?\s*>\s*)*<span\b[^>]*>([\s\S]*?)<\/span>/i.exec(html)?.[1];
  const exactContainer = findBalancedContainer(html, ['intro', 'introduce', 'description', 'bookintro', 'book-intro']);
  const text = stripTags((labelled ?? exactContainer ?? '').replace(/<\/?(?:strong|b|em|i|u)\b[^>]*>/gi, ''));
  return text || null;
};

const admittedIllustration = (attributes: string, base: string): { url: string; altText: string | null; width: number | null; height: number | null } | null => {
  const src = attribute(attributes, 'src')?.trim();
  if (!src || /[\\\s\u0000-\u001f\u007f]/u.test(src)) return null;
  const url = src.startsWith('//') ? `https:${src}` : absoluteMediaUrl(src, base);
  if (url.length > 4096 || !/^https:\/\/(?:img\.wenku8\.com|pic\.777743\.xyz)\/[^/?#]/i.test(url) ||
      /[#"<>^`{|}\u0080-\u009f]|%(?![\da-f]{2})|^[^?]*[\[\]]/i.test(url)) return null;
  const classNames = attribute(attributes, 'class')?.split(/\s+/u).filter(Boolean) ?? [];
  if (classNames.some((name) => /^(?:logo|icon|avatar|advert|banner)$/i.test(name))) return null;
  const parseDimension = (name: string): number | null => {
    const raw = attribute(attributes, name);
    const value = raw ? Number.parseInt(raw, 10) : Number.NaN;
    return Number.isNaN(value) ? null : value;
  };
  const width = parseDimension('width'), height = parseDimension('height');
  if (width !== null && (width < 1 || width > 100_000) || height !== null && (height < 1 || height > 100_000) ||
      width !== null && height !== null && width * height > 50_000_000) return null;
  const altText = attribute(attributes, 'alt')?.trim() || null;
  if (altText && exceedsPoints(altText, 4096)) return null;
  return { url, altText, width, height };
};

type PageBlock = 'session-required' | 'verification-required' | 'access-denied' | 'session-expired' | 'rate-limited';

const gateLabel = (text: string): string => {
  const trimmed = text.trim();
  let end = trimmed.length;
  while (end && '。.!！:：…'.includes(trimmed[end - 1]!)) end--;
  return trimmed.slice(0, end).trimEnd();
};

const gateNotice = (text: string): PageBlock | null => {
  const label = gateLabel(text);
  if (/^(?:just a moment|cf-chl-[\w-]+|安全验证|人机验证|请输入验证码|请(?:先|手动)?完成人机验证(?:后继续)?)$/iu.test(label)) return 'verification-required';
  if (/^(?:(?:403\s*[-:]?\s*)?(?:access denied|permission denied|forbidden)|访问被拒绝|拒绝访问|禁止访问|权限不足|(?:您)?(?:无权|没有权限)访问(?:此页面|此内容)?)$/iu.test(label)) return 'access-denied';
  if (/^(?:用户登录|会员登录|登录后继续|请(?:您)?先登录(?:后?(?:继续|再试|再搜索))?)$/u.test(label)) return 'session-required';
  if (/^(?:会话(?:已)?过期|session expired)$/iu.test(label)) return 'session-expired';
  if (/^(?:搜索间隔过短|操作太频繁|(?:429\s*[-:]?\s*)?too many requests)(?:[，,。]\s*请稍后再试)?$/iu.test(label)) return 'rate-limited';
  return null;
};

const primaryPageTitle = (title: string): string => title.split(/\s+(?:-|–|\|)\s+/u, 1)[0]?.trim() ?? '';

const documentTitle = (html: string): string | null => {
  const raw = firstText(html, [/<title\b[^>]*>([\s\S]*?)<\/title>/i]);
  if (!raw) return null;
  const title = primaryPageTitle(raw);
  if (!title || /^(?:轻小说文库|文库8|wenku8)$/i.test(title) || gateNotice(title)) return null;
  return title;
};

const hasConcreteDetailDocument = (html: string): boolean => documentTitle(html) !== null &&
  /<title\b[^>]*>\s*[\s\S]+?(?:\s*-\s*[^<]*?文库|\s*\|\s*[^<]*?文库)[\s\S]*?<\/title>/i.test(html);

const hasConcreteBookAnchor = (html: string): boolean => {
  const anchors = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (let match = anchors.exec(html); match; match = anchors.exec(html)) {
    const href = attribute(match[1] ?? '', 'href');
    const title = stripTags(match[2] ?? '') || attribute(match[1] ?? '', 'title')?.trim() || '';
    if (href && title && bookIdentityFromUrl(href) !== null) return true;
  }
  return false;
};

const isCloudflareChallengeParam = (part: string): boolean => /^__cf_chl_[a-z0-9_]+(?:=.*)?$/i.test(part);

const readerIdentityFromUrl = (
  value: string | undefined,
  allowChallengeParams = false,
): { remoteBookId: string; chapterId: string | null; canonicalUrl: string } | null => {
  if (!value) return null;
  const normalized = absoluteUrl(decodeEntities(value)).replace(/^http:\/\/www\.wenku8\.net\//i, `${ORIGIN}/`);
  if (/[\\\s\u0000-\u001f\u007f]/.test(normalized) || !normalized.startsWith(`${ORIGIN}/`)) return null;
  const route = normalized.slice(ORIGIN.length).split('#', 1)[0]!;
  const dynamic = /^\/modules\/article\/reader\.php\?([^#]+)$/.exec(route);
  if (dynamic) {
    const query: Record<string, string> = Object.create(null);
    for (const part of dynamic[1]!.split('&')) {
      if (allowChallengeParams && isCloudflareChallengeParam(part)) continue;
      const item = /^(aid|cid)=(\d+)$/.exec(part);
      if (!item || query[item[1]!] !== undefined) return null;
      query[item[1]!] = item[2]!;
    }
    const aid = query.aid; const cid = query.cid ?? null;
    if (!aid || !/^\d{1,12}$/.test(aid) || cid !== null && !/^\d{1,16}$/.test(cid)) return null;
    return { remoteBookId: aid, chapterId: cid, canonicalUrl: `${ORIGIN}/modules/article/reader.php?aid=${aid}${cid === null ? '' : `&cid=${cid}`}` };
  }
  const fixed = /^(\/novel\/(?:\d+\/)?(\d{1,12})\/(?:index\.htm|(\d{1,16})\.htm))(?:\?([^#]*))?$/i.exec(route);
  if (!fixed) return null;
  const extraQuery = fixed[4];
  if (extraQuery !== undefined) {
    if (!allowChallengeParams) return null;
    const parts = extraQuery.split('&').filter((part) => part.length > 0);
    if (parts.some((part) => !isCloudflareChallengeParam(part))) return null;
  }
  return { remoteBookId: fixed[2]!, chapterId: fixed[3] ?? null, canonicalUrl: `${ORIGIN}${fixed[1]!}` };
};

const isChallengeScript = (source: string): boolean =>
  /^\/cdn-cgi\/challenge-platform\/(?!(?:h\/[\w-]+\/)?scripts\/jsd\/)/i.test(
    source.trim().replace(/^(?:https?:)?\/\/[^/?#]+/i, ''),
  );
const withoutComments = (html: string, separator = ' '): string => html.replace(/<!--[\s\S]*?-->/g, separator);
const visibleMarkup = (html: string, separator = ' '): string => html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, separator);
const CHROME_IDS = new Set(['top', 'left', 'header', 'footer']);
const withoutPageChrome = (html: string, chapter = false): string => {
  let out = '';
  let cursor = 0;
  const openings = new RegExp(OPENING_TAG, 'gi');
  for (let match = openings.exec(html); match; match = openings.exec(html)) {
    const tag = (match[1] ?? '').toLowerCase();
    const attrs = match[2] ?? '';
    if (tag !== 'header' && tag !== 'nav' && tag !== 'footer' &&
        !(CHROME_IDS.has(attribute(attrs, 'id')?.trim().toLowerCase() ?? '') ||
          chapter && attrs.includes('contentdp') && matchesContainerIdentity(attrs, 'contentdp'))) continue;
    const body = balancedElementBody(html, openings.lastIndex, tag);
    if (body === null) continue;
    const closeEnd = html.indexOf('>', openings.lastIndex + body.length) + 1;
    if (closeEnd <= openings.lastIndex) continue;
    out += html.slice(cursor, match.index) + ' ';
    cursor = closeEnd;
    openings.lastIndex = closeEnd;
  }
  return cursor === 0 ? html : out + html.slice(cursor);
};
const loginAction = /^(?:(?:https?:)?\/\/www\.wenku8\.net\/|\/?)(?:login|signin)(?:\.php)?(?:[?#]|$)/i;

const pageBlock = (markup: string, visible: string, primary: string, finalUrl: string | undefined,
  operation: string, noticeScope = primary, alertRegions?: Array<[number, number]>): PageBlock | null => {
  for (const [, tag, attrs = '', script = ''] of markup.matchAll(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
    if (tag?.toLowerCase() !== 'script') continue;
    if (isChallengeScript(attribute(attrs, 'src') ?? '') || /\b_?cf_chl_opt\s*=/i.test(script)) return 'verification-required';
    for (const [, src = ''] of script.matchAll(/\bsrc\s*=\s*['"]([^'"\s]+)/gi)) {
      if (isChallengeScript(src)) return 'verification-required';
    }
  }
  const challengeIdentity = /^(?:cf-chl-[\w-]+|challenge-(?:platform|form|stage|running))$/i;
  for (const [, attrs = ''] of visible.matchAll(/<(?!img\b|link\b|meta\b|source\b)[a-z][\w-]*\b([^>]*)>/gi)) {
    if (!/(?:chl-|challenge-)/i.test(attrs)) continue;
    if (challengeIdentity.test(attribute(attrs, 'id') ?? '') || challengeIdentity.test(attribute(attrs, 'name') ?? '') ||
        attribute(attrs, 'class')?.split(/\s+/u).some((value) => challengeIdentity.test(value))) return 'verification-required';
  }

  const title = firstText(noticeScope, [/<title\b[^>]*>([\s\S]*?)<\/title>/i]) ?? '';
  const body = noticeScope.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, ' ').replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, ' ')
    .replace(/<a\b([^>]*)>[\s\S]*?<\/a>/gi, (link, attrs: string) => loginAction.test(attribute(attrs, 'href') ?? '') ? ' ' : link);
  // Preserve the untyped probe's stale-form exception, not an exception to explicit gate notices.
  const staleGenericLogin = operation === 'generic' && /<form\b/i.test(visible) && (
    (/欢迎您/i.test(visible) && /(?:退出登录|logout(?:\.php)?)/i.test(visible)) || hasConcreteBookAnchor(primary) ||
    (bookIdentityFromUrl(finalUrl ?? '') !== null && documentTitle(primary) !== null) || hasConcreteDetailDocument(primary)
  );
  const bodyNotice = gateNotice(stripTags(body));
  const staleFormLabel = bodyNotice === 'session-required' && staleGenericLogin && !stripTags(body.replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, ' '));
  const notices = [gateNotice(title) ?? gateNotice(primaryPageTitle(title)), staleFormLabel || bodyNotice === 'access-denied' ? null : bodyNotice];
  const plainText = /[^<]+(?=<\/)/y;
  let bareDenial = bodyNotice === 'access-denied';
  // Recheck explicit alerts crossing the excised regions in their original hierarchy.
  // A warning quoted wholly inside chapter prose is not a page gate.
  const noticeTags = new RegExp(`<(h[12]|div|main|p|td|section|span)(?=[\\s/>])(${TAG_ATTRIBUTES})>`, 'gi');
  let region = 0;
  for (const scope of alertRegions?.length ? [body, primary] : [body]) for (const opening of scope.matchAll(noticeTags)) {
    const [, tag = '', attrs = ''] = opening;
    if (scope !== body && alertRegions) {
      while (region < alertRegions.length && alertRegions[region]![1] <= opening.index) region++;
      if (region === alertRegions.length) break;
      if (!attrs) continue;
    }
    const notice = scope === body && /^h[12]$/i.test(tag) || attribute(attrs, 'role') === 'alert' ||
      ['blocktitle', 'blockcontent', 'error'].some((id) => matchesContainerIdentity(attrs, id));
    if (!notice && (scope !== body || /^span$/i.test(tag))) continue;
    const start = opening.index + opening[0].length;
    let block: PageBlock | null;
    if (notice || matchesContainerIdentity(attrs, 'content')) {
      const text = balancedElementBody(scope, start, tag);
      if (text === null) continue;
      if (scope !== body && alertRegions && alertRegions[region]![0] >= start + text.length) continue;
      block = gateNotice(decodeEntities(text.replace(
        new RegExp(`<\\/?[a-z][\\w-]*(?=[\\s/>])${TAG_ATTRIBUTES}>`, 'gi'), ' ',
      )).replace(/\s+/g, ' ').replace(/([\u4e00-\u9fff]) (?=[\u4e00-\u9fff])/gu, '$1'));
    } else {
      plainText.lastIndex = start;
      const text = plainText.exec(body)?.[0] ?? '';
      block = gateNotice(text);
      if (block !== 'access-denied' && !(block === 'verification-required' && /^\s*cf-chl-/i.test(text))) continue;
    }
    if (block === 'access-denied' && !notice) bareDenial = true;
    else if (block !== null) notices.push(block);
  }
  if (notices.includes('verification-required')) return 'verification-required';
  if (notices.includes('access-denied')) return 'access-denied';
  if (bareDenial) {
    if (bodyNotice === 'access-denied') return 'access-denied';
    const withoutBookLinks = body.replace(/<a\b([^>]*)>[\s\S]*?<\/a>/gi, (link, attrs: string) =>
      bookIdentityFromUrl(attribute(attrs, 'href') ?? '') !== null ? ' ' : link);
    if (gateNotice(stripTags(withoutBookLinks)) === 'access-denied') return 'access-denied';
  }
  if (notices.includes('session-required') || /^https:\/\/www\.wenku8\.net\/login\.php(?:[?#]|$)/i.test(finalUrl ?? '')) return 'session-required';
  const privateOrGeneric = operation === 'remote-library' || operation === 'generic';
  const loginName = /^(?:login|signin)(?:[-_]?form)?$/i;
  const formScope = privateOrGeneric ? visible : primary;
  for (const form of formScope.matchAll(new RegExp(`<form(?=[\\s/>])(${TAG_ATTRIBUTES})>`, 'gi'))) {
    const attrs = form[1] ?? '';
    if (!loginName.test(attribute(attrs, 'id') ?? '') && !loginName.test(attribute(attrs, 'name') ?? '') &&
        !loginAction.test(attribute(attrs, 'action') ?? '')) continue;
    if (!staleGenericLogin) return 'session-required';
    const formBody = balancedElementBody(formScope, form.index + form[0].length, 'form');
    if (formBody !== null && /<input\b[^>]*\stype\s*=\s*(?:"password"|'password'|password(?=\s|\/?>))/i.test(formBody)) return 'session-required';
  }
  if (notices.includes('rate-limited')) return 'rate-limited';
  if (notices.includes('session-expired')) return 'session-expired';
  return null;
};

const SEARCH_ROUTE = /^https:\/\/www\.wenku8\.net\/modules\/article\/search\.php(?:[?#]|$)/i;
const hasClosedDocument = (html: string): boolean => {
  const opening = /<html\b[^>]*>/i.exec(html);
  return opening !== null && /<\/html>\s*$/i.test(html) &&
    balancedElementBody(html, opening.index + opening[0].length, 'html') !== null;
};
const primaryMarkup = (html: string): string => withoutPageChrome(visibleMarkup(withoutComments(html)));

const looksLikeEmptySearch = (html: string, finalUrl: string | undefined): boolean => {
  if (!SEARCH_ROUTE.test(finalUrl ?? '') || !hasClosedDocument(html)) return false;
  const text = stripTags(html);
  // Wenku8 keeps the search-result heading and a single-page pager even when there are no rows.
  // Neither a blank page nor an incomplete result-card list is evidence of an empty query.
  if (!/搜索结果/u.test(text) || !/\b1\s*\/\s*1\b/u.test(text)) return false;
  const anchors = /<a\b([^>]*)>/gi;
  for (let match = anchors.exec(html); match; match = anchors.exec(html)) {
    const href = attribute(match[1] ?? '', 'href');
    if (href && /^(?:(?:https?:)?\/\/www\.wenku8\.net\/)?\/?(?:book\/|(?:modules\/article\/)?articleinfo\.php\?)/i.test(href)) return false;
  }
  return true;
};

const looksLikeDetail = (html: string): boolean => {
  const hasTitle = /<h1\b[^>]*>[\s\S]*?<\/h1>/i.test(html) || hasConcreteDetailDocument(html);
  const hasAuthor = /(?:小说作者|文章作者|作者)\s*[：:]/i.test(html);
  const hasSupportingDetail = /(?:写作进程|文章状态|小说状态|作品Tags|小说标签|bookcover|class=["'][^"']*(?:cover|image|article))/i.test(html) ||
    findBalancedContainer(html, ['intro', 'introduce', 'description']) !== null;
  return hasTitle && hasAuthor && hasSupportingDetail;
};

const chapterUrlFromHref = (href: string, remoteBookId: string): string => {
  // Projection has book identity but no final URL. Normalize local static links in both stages.
  const relativeId = /^(?:\.\/)*(index|\d{1,16})\.htm(?:$|[?#])/i.exec(href.trim())?.[1];
  const base = `${ORIGIN}/modules/article/reader.php`;
  if (relativeId) return `${base}?aid=${remoteBookId}${relativeId.toLowerCase() === 'index' ? '' : `&cid=${relativeId}`}`;
  return href.startsWith('?') ? `${base}${href}` : absoluteUrl(href, base);
};

const looksLikeDirectory = (html: string, remoteBookId: string): boolean => {
  for (const [, attrs = '', text = ''] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attribute(attrs, 'href');
    if (!href || !stripTags(text)) continue;
    const identity = readerIdentityFromUrl(chapterUrlFromHref(href, remoteBookId));
    if (identity?.remoteBookId === remoteBookId && identity.chapterId !== null) return true;
  }
  return false;
};

const completeUpdateDirectoryMarkup = (html: string, remoteBookId: string): string | null => {
  if (!hasClosedDocument(html) || !looksLikeDirectory(html, remoteBookId)) return null;
  if (/<a\b[^>]*\bhref=[^>]*(?:[?&](?:page|p|pageIndex)=|\bpage=)[^>]*>[\s\S]*?(?:下一页|下页|next)\s*<\/a>/i.test(html)) {
    return null;
  }
  const list = findBalancedContainerById(html, 'list');
  const scope = list ?? html;
  const tables = /<table\b([^>]*)>/gi;
  let directory: string | null = null;
  for (let table = tables.exec(scope); table; table = tables.exec(scope)) {
    if (list === null && !attribute(table[1] ?? '', 'class')?.split(/\s+/).includes('css')) continue;
    // Both the static #list and dynamic table.css layouts must identify one complete directory.
    if (directory !== null) return null;
    directory = balancedElementBody(scope, tables.lastIndex, 'table');
    if (directory === null || !looksLikeDirectory(directory, remoteBookId)) return null;
  }
  return directory;
};

const looksLikeShelf = (html: string): boolean => {
  if (/\bdata-next-cursor=["'][^"']+["']/i.test(html) && /\bdata-complete=["']true["']/i.test(html)) return false;
  const emptyShelf = /(?:书架为空|書架為空|(?:已收藏|本组有|本組有)\s*0\s*本)/u;
  const shelf = findBalancedContainer(html, ['bookcase']);
  if (shelf !== null && (hasConcreteBookAnchor(shelf) || emptyShelf.test(stripTags(shelf)))) return true;
  for (const table of html.matchAll(/<table\b[^>]*>/gi)) {
    const body = balancedElementBody(html, table.index + table[0].length, 'table');
    if (body !== null && (hasConcreteBookAnchor(body) || emptyShelf.test(stripTags(body)))) return true;
  }
  return false;
};

type ChapterVerdict = 'ok' | PageBlock | 'malformed' | 'empty-content';
type ChapterBlock = Record<string, string | number | null>;

// The live #contentmain often wraps both the title and the actual #content.
const chapterRange = (html: string) => {
  const openings = new RegExp(OPENING_TAG, 'gi');
  let wrapper = null;
  for (let match = openings.exec(html); match; match = openings.exec(html)) {
    const attrs = match[2] ?? '';
    if (!attrs.includes('content') && !attrs.includes('&')) continue;
    const id = attribute(attrs, 'id')?.trim();
    const classes = attribute(attrs, 'class')?.split(/\s+/u);
    const inner = id === 'content' || id === 'chapter-content' || classes?.includes('content') || classes?.includes('chapter-content');
    if (!inner && id !== 'contentmain' && !classes?.includes('contentmain')) continue;
    const body = balancedElementBody(html, openings.lastIndex, match[1]!);
    if (body === null) return null;
    const range = { body, start: match.index, end: html.indexOf('>', openings.lastIndex + body.length) + 1 };
    if (inner) return range;
    wrapper ??= range;
  }
  return wrapper;
};

const exceedsPoints = (text: string, limit: number): boolean => {
  if (text.length <= limit) return false;
  let points = 0;
  for (let i = 0; i < text.length; i++) {
    if (++points > limit) return true;
    if (text.codePointAt(i)! > 0xffff) i++;
  }
  return false;
};

// Only projection supplies a block sink. Admission still scans through the last link,
// image and paragraph; a valid prefix is not evidence of a complete chapter.
const consumeChapter = (body: string, remoteBookId: string, staticBase: string, title: string, blocks?: ChapterBlock[]): ChapterVerdict => {
  let paragraphs = 0;
  let images = 0;
  let chapterLinks = 0;
  let text = '';
  let notice = '';
  let linkedNotice: string | null = null;
  let noticeOffset = 0;
  const joinNotice = (before: string, part: string): string => before && part ? `${before} ${part}` : before || part;
  const chapterGate = (message: string) => gateNotice(message.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/gu, '$1'));
  const quotes: string[] = [];
  let fullyQuoted = true;
  let outsideEnding = false;
  let unquotedLogin = false;
  const appendText = (part: string) => {
    if (fullyQuoted && !images && /\S/u.test(part)) {
      if (!quotes.length) {
        if (gateLabel(part)) fullyQuoted = false;
        else outsideEnding = true;
      } else if (outsideEnding) fullyQuoted = false;
    }
    text += part;
  };
  let inParagraph = false;
  let malformed = false;
  const paragraph = (value: string) => {
    if (exceedsPoints(value, 65_536)) { malformed = true; return; }
    if (!images) notice = joinNotice(notice, value);
    paragraphs++;
    blocks?.push({ kind: 'paragraph', blockId: `p-${String(paragraphs).padStart(4, '0')}`, text: value });
  };
  // A legacy standalone control is dialogue if another paragraph or illustration follows.
  let pendingControl = '';
  const flush = (followed = false) => {
    const value = text.replace(/\s+/gu, ' ').trim();
    if (pendingControl && (value || followed)) {
      paragraph(pendingControl);
      if (linkedNotice !== null) linkedNotice = joinNotice(linkedNotice, pendingControl);
      pendingControl = '';
    }
    if (linkedNotice !== null) {
      linkedNotice = joinNotice(linkedNotice, noticeOffset ? text.slice(noticeOffset).trim() : value);
      noticeOffset = 0;
    }
    text = '';
    if (value) paragraph(value);
  };
  const tokens = new RegExp(`<p>\\s*(上一章|下一章)\\s*</p>|<(\\/?)([a-z][\\w-]*)(?=[\\s/>])(${TAG_ATTRIBUTES})>|\\r?\\n`, 'gi');
  let cursor = 0;
  for (let token = tokens.exec(body); token; token = tokens.exec(body)) {
    if (token.index > cursor) appendText(decodeEntities(body.slice(cursor, token.index)));
    cursor = tokens.lastIndex;
    const closing = token[2];
    const tag = token[3]?.toLowerCase();
    const attrs = token[4] ?? '';
    if (token[1]) {
      flush(true);
      pendingControl = token[1];
      inParagraph = false;
      continue;
    }
    if (!closing && tag === 'img') {
      const image = admittedIllustration(attrs, `${ORIGIN}/`);
      if (!image) continue;
      flush(true);
      images++;
      notice = '';
      linkedNotice = null;
      if (blocks) {
        const label = `插图 ${images}`;
        const altText = image.altText ?? (exceedsPoints(title, 4096 - label.length - 1) ? label : `${title} ${label}`);
        blocks.push({ kind: 'image', blockId: `i-${String(images).padStart(4, '0')}`, ...image, altText });
      }
      continue;
    }
    if (!tag && inParagraph) { text += ' '; continue; }
    if (tag === 'p') inParagraph = !closing;
    if (!closing && tag) {
      let skip = tag === 'h1' && !paragraphs && !images && !pendingControl && !text.trim() ||
        attribute(attrs, 'id') === 'title' || attribute(attrs, 'class')?.split(/\s+/u).includes('chapter-heading');
      let login = false;
      if (tag === 'a') {
        const href = attribute(attrs, 'href')?.trim() ?? '';
        const target = readerIdentityFromUrl(chapterUrlFromHref(href, remoteBookId), true) ??
          (/^[^/?#][^?#]*\.htm(?:[?#]|$)/i.test(href) ? readerIdentityFromUrl(absoluteUrl(href, staticBase), true) : null);
        if (target?.chapterId && ++chapterLinks >= 2) return 'malformed';
        login = loginAction.test(href);
        skip = target !== null || login;
      }
      if (skip) {
        const nested = balancedElementBody(body, cursor, tag);
        if (nested === null) return 'malformed';
        // A login link can complete a gate sentence without being chapter prose.
        if (login && !images) {
          const label = decodeEntities(nested.replace(/<[^>]+>/g, '')).trim();
          if ((!quotes.length || outsideEnding) && label) unquotedLogin = true;
          linkedNotice = joinNotice(linkedNotice ?? notice, text.slice(noticeOffset).trim());
          linkedNotice = joinNotice(linkedNotice, label);
          noticeOffset = text.length;
        }
        cursor = tokens.lastIndex = body.indexOf('>', cursor + nested.length) + 1;
        continue;
      }
    }
    if (fullyQuoted && !images && (tag === 'q' || tag === 'blockquote')) {
      if (closing) fullyQuoted = !attrs.trim() && quotes.pop() === tag;
      // A slash at the end of an unquoted value belongs to that value, e.g. cite=https://example.org/.
      else if (!/\/\s*$/u.test(attrs) || /=\s*[^\s"'<>=]*\/\s*$/u.test(attrs)) quotes.push(tag);
    }
    if (!tag || /^(?:br|p|div|li|h[1-6]|section)$/u.test(tag)) flush();
  }
  if (cursor < body.length) appendText(decodeEntities(body.slice(cursor)));
  flush();
  if (malformed || paragraphs + images > 50_000) return 'malformed';
  if (images) return 'ok';
  if (quotes.length) fullyQuoted = false;
  if (linkedNotice && (unquotedLogin || !fullyQuoted)) {
    const gate = chapterGate(linkedNotice);
    if (gate) return gate;
  }
  if (!paragraphs) return 'empty-content';
  return fullyQuoted ? 'ok' : chapterGate(notice) ?? 'ok';
};

const hasHiddenAttribute = (attrs: string): boolean => {
  if (!/\shidden\b/i.test(attrs)) return false;
  const fields = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g;
  for (let field = fields.exec(attrs); field; field = fields.exec(attrs)) {
    if (field[1]!.toLowerCase() === 'hidden') return true;
  }
  return false;
};
// Hidden elements can still contain active challenge scripts. Strip them only from visible markup.
const chapterMarkup = (html: string, mode: 'inert' | 'hidden' | 'metadata', removed?: Array<[number, number]>): string | null => {
  if (mode === 'inert' && !/<(?:template|noscript)\b/i.test(html) ||
      mode === 'hidden' && !/\shidden\b/i.test(html) ||
      mode === 'metadata' && !html.includes('article-meta') && !html.includes('&#')) return html;
  const tags = mode === 'inert'
    ? /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<(template|noscript)\b[^>]*>/gi
    : new RegExp(OPENING_TAG, 'gi');
  let result = '', cursor = 0;
  for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
    const name = mode === 'inert' ? tag[2] : tag[1];
    if (!name) continue;
    if (mode === 'hidden' && !hasHiddenAttribute(tag[2] ?? '')) continue;
    if (mode === 'metadata') {
      const attrs = tag[2] ?? '';
      if (!attrs.includes('article-meta') && !attrs.includes('&#') || !matchesContainerIdentity(attrs, 'article-meta')) continue;
    }
    result += html.slice(cursor, tag.index);
    if (/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(name)) {
      cursor = tags.lastIndex;
    } else {
      const inner = balancedElementBody(html, tags.lastIndex, name);
      if (inner === null) return null;
      cursor = tags.lastIndex = html.indexOf('>', tags.lastIndex + inner.length) + 1;
    }
    removed?.push([tag.index, cursor]);
  }
  return cursor ? result + html.slice(cursor) : html;
};

const readChapter = (html: string, remoteBookId: string, chapterId: string, finalUrl?: string,
  projection?: { title: string; blocks: ChapterBlock[] }): ChapterVerdict => {
  const markup = chapterMarkup(withoutComments(html, ''), 'inert');
  if (markup === null) return 'malformed';
  const visible = chapterMarkup(visibleMarkup(markup, ''), 'hidden');
  if (visible === null) return 'malformed';
  const primary = withoutPageChrome(visible, true);
  // Metadata may contain a generic .content or be the only child of #contentmain.
  // Exclude it from both body selection and prose, but not from active gate checks.
  const alertRegions: Array<[number, number]> = [];
  const reader = chapterMarkup(primary, 'metadata', alertRegions);
  const range = reader === null ? null : chapterRange(reader);
  const outside = reader !== null && range ? reader.slice(0, range.start) + ' ' + reader.slice(range.end) : primary;
  if (range) {
    // Map the chapter opening back through removed metadata. Only enclosing notices
    // cross this point; adding the whole chapter would admit quoted warnings as gates.
    let start = range.start, i = 0;
    for (const [from, to] of alertRegions) {
      if (from > start) break;
      start += to - from; i++;
    }
    alertRegions.splice(i, 0, [start, start + 1]);
  }
  const blocked = pageBlock(markup, visible, primary, finalUrl, 'chapter', outside, range ? alertRegions : undefined);
  if (blocked) return blocked;
  if (reader === null || !range || /<(?:script|style)\b/i.test(primary) || /<!--/.test(primary)) return 'malformed';
  if ((!projection || /<html\b/i.test(primary)) && !hasClosedDocument(primary)) return 'malformed';
  if (/<body\b/i.test(primary) && !/<\/body\s*>/i.test(primary)) return 'malformed';
  if (!projection) {
    const identity = readerIdentityFromUrl(finalUrl, true);
    if (!finalUrl?.startsWith(`${ORIGIN}/`) || !chapterId || identity?.remoteBookId !== remoteBookId ||
        identity.chapterId !== chapterId) return 'malformed';
  } else {
    projection.title = firstText(reader, [
      /<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
      /<div\b[^>]*\sid=["']title["'][^>]*>([\s\S]*?)<\/div>/i,
    ]) ?? projection.title;
  }
  // Projection has no final URL; use the supported ungrouped static route for local links.
  const staticBase = finalUrl?.startsWith(`${ORIGIN}/novel/`) ? finalUrl : `${ORIGIN}/novel/${remoteBookId}/${chapterId}.htm`;
  return consumeChapter(range.body, remoteBookId, staticBase, projection?.title ?? '', projection?.blocks);
};

export const classifyPage = (
  html: string,
  finalUrl?: string,
  operation: 'generic' | 'search' | 'home' | 'detail' | 'directory' | 'update-check' | 'chapter' | 'remote-library' = 'generic',
  remoteBookId?: string,
  chapterId?: string,
): ChapterVerdict => {
  if (operation === 'chapter') return readChapter(html, remoteBookId ?? '', chapterId ?? '', finalUrl);
  const markup = withoutComments(html);
  const visible = visibleMarkup(markup);
  const content = withoutPageChrome(visible);
  const blocked = pageBlock(markup, visible, content, finalUrl, operation);
  if (blocked !== null) return blocked;
  if (operation === 'generic') return 'ok';
  if (/<html\b/i.test(content) && !hasClosedDocument(content)) return 'malformed';
  const url = finalUrl ?? '';
  if (!url.startsWith(`${ORIGIN}/`)) return 'malformed';
  if (operation === 'search') {
    if (bookIdentityFromUrl(url) !== null) return looksLikeDetail(content) ? 'ok' : 'malformed';
    return SEARCH_ROUTE.test(url) && (hasConcreteBookAnchor(content) || looksLikeEmptySearch(content, url)) ? 'ok' : 'malformed';
  }
  if (operation === 'home') {
    return /^https:\/\/www\.wenku8\.net\/(?:index\.php|zt\/sugoi\/20\d{2}\.php|modules\/article\/(?:tags|toplist)\.php)?(?:[?#]|$)/i.test(url) &&
      hasConcreteBookAnchor(content) ? 'ok' : 'malformed';
  }
  if (operation === 'remote-library') {
    return /^https:\/\/www\.wenku8\.net\/modules\/article\/bookcase\.php(?:[?#]|$)/i.test(url) &&
      looksLikeShelf(content) ? 'ok' : 'malformed';
  }
  if (!remoteBookId) return 'malformed';
  if (operation === 'detail') {
    return bookIdentityFromUrl(url)?.remoteBookId === remoteBookId && looksLikeDetail(content) ? 'ok' : 'malformed';
  }
  const identity = readerIdentityFromUrl(url, true);
  if (operation === 'directory') {
    return identity?.remoteBookId === remoteBookId && identity.chapterId === null && looksLikeDirectory(content, remoteBookId) ? 'ok' : 'malformed';
  }
  return operation === 'update-check' && identity?.remoteBookId === remoteBookId && identity.chapterId === null &&
    completeUpdateDirectoryMarkup(content, remoteBookId) !== null ? 'ok' : 'malformed';
};
const buildSearchRequestForType = (
  searchtype: 'articlename' | 'author',
  query: string,
  page = 1,
): NetworkRequest => {
  const normalized = query.trim();
  if (!normalized || normalized.length > 100 || !Number.isInteger(page) || page < 1) {
    throw new Error('INVALID_SEARCH_INPUT');
  }
  return {
    url: `${ORIGIN}/modules/article/search.php`,
    query: [
      { name: 'searchtype', value: searchtype },
      { name: 'searchkey', value: normalized },
      { name: 'page', value: String(page) },
    ],
    queryEncoding: 'gb18030',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'default',
  };
};
export const buildSearchRequest = (query: string, page = 1): NetworkRequest =>
  buildSearchRequestForType('articlename', query, page);
export const buildAuthorSearchRequest = (author: string, page = 1): NetworkRequest =>
  buildSearchRequestForType('author', author, page);

export const parseSearch = (
  html: string,
  finalUrl?: string,
): { items: BookSummary[]; diagnostics: Diagnostic[] } => {
  if (finalUrl) {
    html = primaryMarkup(html);
    const redirectedIdentity = bookIdentityFromUrl(finalUrl);
    if (redirectedIdentity) {
      try {
        return { items: [parseDetail(html, redirectedIdentity.remoteBookId).summary], diagnostics: [] };
      } catch {
        // Fall through to result-card parsing for non-detail documents.
      }
    }
  }
  const items: BookSummary[] = [];
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  const anchors = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (let match = anchors.exec(html); match; match = anchors.exec(html)) {
    const href = attribute(match[1] ?? '', 'href');
    const identity = href ? bookIdentityFromUrl(href) : null;
    if (!identity || seen.has(identity.remoteBookId)) continue;
    const title = stripTags(match[2] ?? '') || attribute(match[1] ?? '', 'title')?.trim() || '';
    if (!title) {
      diagnostics.push({ stage: 'search-parse', safeCode: 'malformed-book-card' });
      continue;
    }
    const rowStart = Math.max(html.lastIndexOf('<tr', match.index), html.lastIndexOf('<div', match.index));
    const rowEndCandidates = [html.indexOf('</tr>', anchors.lastIndex), html.indexOf('</div>', anchors.lastIndex)]
      .filter((index) => index >= anchors.lastIndex);
    const rowEnd = rowEndCandidates.length ? Math.min(...rowEndCandidates) : -1;
    const context = rowStart >= 0 && rowEnd >= anchors.lastIndex
      ? html.slice(rowStart, rowEnd + 6)
      : html.slice(Math.max(0, match.index - 600), Math.min(html.length, anchors.lastIndex + 600));
    const author = firstText(context, [/(?:小说作者|作者)\s*[：:]\s*([^<\n]+)/i, /authorarticle\.php\?author=([^'">\s]+)/i]);
    const image = IMAGE_TAG.exec(context);
    const cover = image ? attribute(image[1] ?? '', 'src') : null;
    const aid = identity.remoteBookId;
    const dir = Math.floor(parseInt(aid, 10) / 1000);
    const derivedCover = !isNaN(dir)
      ? absoluteMediaUrl(`/image/${dir}/${aid}/${aid}s.jpg`, identity.canonicalUrl)
      : null;
    items.push({
      sourceId: SOURCE_ID,
      remoteBookId: identity.remoteBookId,
      title,
      author,
      coverUrl: cover ? absoluteMediaUrl(cover, identity.canonicalUrl) : derivedCover,
      canonicalUrl: identity.canonicalUrl,
    });
    seen.add(identity.remoteBookId);
  }
  if (!items.length && stripTags(html) && !looksLikeEmptySearch(html, finalUrl)) diagnostics.push({ stage: 'search-parse', safeCode: 'no-valid-book-cards' });
  return { items, diagnostics };
};

const parseHomepageRecommendationSections = (html: string) => {
  const centers = findBalancedContainer(html, ['centers']);
  if (!centers) return [];
  const sections: Array<{ id: string; title: string; items: BookSummary[] }> = [];
  const blocks = /<([a-z0-9]+)\b([^>]*)>/gi;
  for (let match = blocks.exec(centers); match; match = blocks.exec(centers)) {
    const tagName = (match[1] ?? '').toLowerCase();
    if (tagName !== 'div' || !matchesContainerIdentity(match[2] ?? '', 'block')) continue;
    const body = balancedElementBody(centers, blocks.lastIndex, tagName);
    if (body === null) continue;
    const titleBody = findBalancedContainer(body, ['blocktitle']);
    const titleMarkup = (titleBody ?? '').replace(
      /<a\b[^>]*href=["'][^"']*\/zt\/sugoi\/20\d{2}\.php[^"']*["'][^>]*>[\s\S]*?<\/a>/gi,
      '',
    );
    const sourceTitle = stripTags(titleMarkup)
      .replace(/\s*[（(]\s*[)）]\s*$/u, '')
      .replace(/\s*[（(]\s*\d+\s*本?\s*[)）]\s*$/u, '')
      .trim();
    const title = /^\d{1,2}月新番/u.exec(sourceTitle)?.[0] ?? sourceTitle;
    const items = parseSearch(body).items;
    if (!title || !items.length) continue;
    sections.push({ id: `homepage-${sections.length + 1}`, title, items });
    if (sections.length === 3) break;
  }
  return sections;
};
const parseHomepageFeatures = (html: string) => {
  let latestYear: string | null = null;
  const anchors = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (let match = anchors.exec(html); match; match = anchors.exec(html)) {
    const href = decodeEntities(attribute(match[1] ?? '', 'href') ?? '');
    const year = /\/zt\/sugoi\/(20\d{2})\.php(?:[?#].*)?$/i.exec(href)?.[1];
    if (year && (latestYear === null || year > latestYear)) latestYear = year;
  }
  if (latestYear === null) return [];
  return [{
    id: `sugoi-${latestYear}`,
    title: `这本轻小说真厉害！${latestYear}`,
    supportingText: 'TOP20 榜单',
    selectedFilters: { view: 'recommend', feature: `sugoi-${latestYear}` },
  }];
};

const parseAwardSections = (html: string) => {
  const sections: Array<{ id: string; title: string; items: BookSummary[] }> = [];
  const tables = /<table\b([^>]*)>/gi;
  for (let match = tables.exec(html); match; match = tables.exec(html)) {
    if (!matchesContainerIdentity(match[1] ?? '', 'grid')) continue;
    const body = balancedElementBody(html, tables.lastIndex, 'table');
    if (body === null) continue;
    const caption = firstText(body, [/<caption\b[^>]*>([\s\S]*?)<\/caption>/i]);
    const title = caption?.replace(/^这本轻小说真厉害！\s*20\d{2}\s*/u, '').trim() ?? null;
    const items = parseSearch(body).items;
    if (!title || !items.length) continue;
    sections.push({ id: `award-${sections.length + 1}`, title, items });
  }
  return sections;
};


const normalizeHomeSelection = (selectedFilters: HomeFilterSelection) => {
  const knownFilterIds = new Set(['view', 'tag', 'sort', 'ranking', 'feature']);
  if (Object.keys(selectedFilters).some((key) => !knownFilterIds.has(key))) throw new Error('INVALID_HOME_FILTER');
  const optionOrDefault = (value: string | undefined, options: Record<string, string>, fallback: string): string => {
    const selected = value ?? fallback;
    if (!(selected in options)) throw new Error('INVALID_HOME_FILTER');
    return selected;
  };
  const view = optionOrDefault(selectedFilters.view, HOME_VIEWS, 'recommend');
  const feature = selectedFilters.feature;
  if (feature !== undefined && !/^sugoi-20\d{2}$/.test(feature)) throw new Error('INVALID_HOME_FILTER');
  if (feature !== undefined && view !== 'recommend') throw new Error('INVALID_HOME_FILTER');
  return {
    view,
    tag: optionOrDefault(selectedFilters.tag, HOME_CATEGORY_TAGS, 'school'),
    sort: optionOrDefault(selectedFilters.sort, HOME_CATEGORY_SORTS, '0'),
    ranking: optionOrDefault(selectedFilters.ranking, HOME_RANKINGS, 'allvisit'),
    feature,
  };
};

/**
 * The site's own page ceiling, read from the document it served.
 *
 * Hikari's `Parser.getMaxNum` is the reference: the largest page number the served pager exposes
 * wins. Candidates stay page-scoped so the result can never exceed the site's real last page — a
 * ceiling that overshot would make the next request land on a page that does not exist, and the host
 * contract cannot express an empty terminal page. A document that exposes no pager leaves the
 * ceiling unknown, and the caller falls back to the page's own next-page link.
 */
const SITE_PAGE_CANDIDATES: ReadonlyArray<readonly [RegExp, RegExp | null]> = [
  [/<a\b[^>]*\bhref=["']?([^"'>\s]*)/gi, /page=/i],
  [/<option\b[^>]*\bvalue=["']?([^"'>\s]*)/gi, /page=/i],
  [/<input\b[^>]*\bvalue=["']?([^"'>\s]*)/gi, /page/i],
];

const PAGE_NUMBER = /(?:page=|[^\d])(\d{1,5})(?=[^\d]|$)/gi;

const sitePageCeiling = (html: string): number | null => {
  const candidates: string[] = [];
  for (const [pattern, scope] of SITE_PAGE_CANDIDATES) {
    for (const match of html.matchAll(pattern)) {
      const attributes = match[0] ?? '';
      const value = match[1] ?? '';
      if (scope === null || scope.test(attributes)) candidates.push(value);
    }
  }
  for (const match of html.matchAll(/<a\b[^>]*class=["'][^"']*\blast\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    candidates.push(stripTags(match[1] ?? ''));
  }
  let ceiling: number | null = null;
  for (const candidate of candidates) {
    for (const match of ` ${candidate} `.matchAll(PAGE_NUMBER)) {
      const value = Number.parseInt(match[1] ?? '', 10);
      if (Number.isInteger(value) && value >= 1 && (ceiling === null || value > ceiling)) ceiling = value;
    }
  }
  return ceiling;
};

const homePageFromCursor = (cursor: string | null): number => {
  const page = cursor === null ? 1 : Number.parseInt(/^page-(\d{1,5})$/.exec(cursor)?.[1] ?? '', 10);
  if (!Number.isInteger(page) || page < 1) throw new Error('INVALID_HOME_CURSOR');
  return page;
};

/**
 * Remote favourites start at page 1 without a cursor, so a cursor names page 2 or later. The page
 * number itself is as wide as the site's own pager, not a fixed ceiling; the previous grammar
 * (`[2-9][0-9]{0,2}`) also rejected page 10-19, 100-199 and so on.
 */
const requireRemoteCursor = (cursor: string | null): void => {
  if (cursor === null) return;
  const page = Number.parseInt(/^page-(\d{1,5})$/.exec(cursor)?.[1] ?? '', 10);
  if (!Number.isInteger(page) || page < 2) throw new Error('INVALID_REMOTE_CURSOR');
};

export const buildHomeRequest = (
  cursor: string | null,
  selectedFilters: HomeFilterSelection = {},
): NetworkRequest => {
  const selection = normalizeHomeSelection(selectedFilters);
  const common = {
    method: 'GET' as const,
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030' as const,
    cache: 'default' as const,
    referrerUrl: `${ORIGIN}/`,
  };
  if (selection.view === 'recommend') {
    if (cursor !== null) throw new Error('INVALID_HOME_CURSOR');
    const awardYear = selection.feature?.match(/^sugoi-(20\d{2})$/)?.[1];
    return {
      url: awardYear ? `${ORIGIN}/zt/sugoi/${awardYear}.php` : `${ORIGIN}/index.php`,
      ...common,
    };
  }
  const page = homePageFromCursor(cursor);
  if (selection.view === 'category') {
    return {
      url: `${ORIGIN}/modules/article/tags.php`,
      query: [
        { name: 't', value: HOME_CATEGORY_TAGS[selection.tag as keyof typeof HOME_CATEGORY_TAGS] },
        { name: 'v', value: selection.sort },
        { name: 'page', value: String(page) },
      ],
      queryEncoding: 'gb18030',
      ...common,
    };
  }
  const ranking = selection.view === 'ranking' ? selection.ranking : 'fullflag';
  return {
    url: `${ORIGIN}/modules/article/toplist.php`,
    query: [
      { name: 'sort', value: ranking },
      { name: 'page', value: String(page) },
    ],
    queryEncoding: 'utf-8',
    ...common,
  };
};

export const parseHome = (
  html: string,
  cursor: string | null,
  selectedFilters: HomeFilterSelection = {},
) => {
  const selection = normalizeHomeSelection(selectedFilters);
  const filters: Array<{ id: string; label: string; options: Array<{ value: string; label: string }> }> = [{
    id: 'view',
    label: '栏目',
    options: Object.entries(HOME_VIEWS).map(([value, label]) => ({ value, label })),
  }];
  const normalizedSelection: HomeFilterSelection = { view: selection.view };
  if (selection.view === 'recommend') {
    if (cursor !== null) throw new Error('INVALID_HOME_CURSOR');
    if (selection.feature !== undefined) {
      const sections = parseAwardSections(html);
      if (!sections.length) throw new Error('EMPTY_SOURCE_RESPONSE');
      const year = selection.feature.slice('sugoi-'.length);
      return {
        schemaVersion: 1,
        title: `这本轻小说真厉害！${year}`,
        filters,
        selectedFilters: normalizedSelection,
        sections,
        nextCursor: null,
        complete: true,
      };
    }
    const sections = parseHomepageRecommendationSections(html);
    if (!sections.length) throw new Error('EMPTY_SOURCE_RESPONSE');
    return {
      schemaVersion: 1,
      title: 'Wenku8 书库',
      filters,
      selectedFilters: normalizedSelection,
      sections,
      features: parseHomepageFeatures(html),
      nextCursor: null,
      complete: true,
    };
  }

  const currentPage = homePageFromCursor(cursor);
  const parsed = parseSearch(html);
  if (!parsed.items.length) throw new Error('EMPTY_SOURCE_RESPONSE');
  const ceiling = sitePageCeiling(html);
  const pageMatches = [...html.matchAll(/[?&](?:amp;)?page=(\d{1,5})/gi)]
    .map((match) => Number.parseInt(match[1] ?? '', 10))
    .filter((page) => Number.isInteger(page) && page > currentPage);
  const nextPage = ceiling !== null && currentPage >= ceiling
    ? null
    : pageMatches.length
      ? Math.min(...pageMatches)
      : ceiling === null
        ? null
        : currentPage + 1;
  let sectionTitle: string;
  if (selection.view === 'category') {
    filters.push(
      {
        id: 'tag',
        label: '题材',
        options: Object.entries(HOME_CATEGORY_TAGS).map(([value, label]) => ({ value, label })),
      },
      {
        id: 'sort',
        label: '排序',
        options: Object.entries(HOME_CATEGORY_SORTS).map(([value, label]) => ({ value, label })),
      },
    );
    normalizedSelection.tag = selection.tag;
    normalizedSelection.sort = selection.sort;
    sectionTitle = `${HOME_CATEGORY_TAGS[selection.tag as keyof typeof HOME_CATEGORY_TAGS]} · ${HOME_CATEGORY_SORTS[selection.sort as keyof typeof HOME_CATEGORY_SORTS]}`;
  } else if (selection.view === 'ranking') {
    filters.push({
      id: 'ranking',
      label: '榜单',
      options: Object.entries(HOME_RANKINGS).map(([value, label]) => ({ value, label })),
    });
    normalizedSelection.ranking = selection.ranking;
    sectionTitle = HOME_RANKINGS[selection.ranking as keyof typeof HOME_RANKINGS];
  } else {
    sectionTitle = '已完结';
  }
  return {
    schemaVersion: 1,
    title: 'Wenku8 书库',
    filters,
    selectedFilters: normalizedSelection,
    sections: [{ id: 'catalog', title: sectionTitle, items: parsed.items }],
    nextCursor: nextPage === null ? null : `page-${nextPage}`,
    complete: nextPage === null,
  };
};

export const buildDetailRequest = (remoteBookId: string): NetworkRequest => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  return {
    url: `${ORIGIN}/book/${remoteBookId}.htm`,
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'default',
    referrerUrl: `${ORIGIN}/`,
  };
};

export const parseDetail = (html: string, remoteBookId: string) => {
  const title = firstText(html, [
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i,
    /<div\b[^>]*id=["']title["'][^>]*>([\s\S]*?)<\/div>/i,
    /<title\b[^>]*>\s*([\s\S]*?)(?:\s*-\s*[^<]*?文库|\s*\|\s*[^<]*?文库)[\s\S]*?<\/title>/i,
  ]) ?? documentTitle(html);
  if (!title) throw new Error('MALFORMED_SOURCE_RESPONSE');
  const author = firstText(html, [/(?:小说作者|文章作者|作者)\s*[：:]\s*([^<\n]+)/i]);
  const description = detailIntroduction(html);
  const cover = [...html.matchAll(new RegExp(IMAGE_TAG, 'gi'))]
    .map((match) => attribute(match[1] ?? '', 'src'))
    .find((src): src is string => src !== null && new RegExp(`/(?:files/article/image/\\d+/${remoteBookId}/|image/\\d+/${remoteBookId}/${remoteBookId}s?\\.)`, 'i').test(src)) ?? null;
  const status = firstText(html, [/(?:写作进程|文章状态|小说状态|状态)\s*[：:]\s*([^<\n]+)/i]);
  const lastUpdatedDate = sourceUpdateDate(html);
  const tagsText = firstText(html, [/(?:小说Tags|小说标签|作品Tags|标签|小说类别|文章类别|类型)\s*[：:]\s*([^<\n]+)/i]);
  const tags = tagsText ? tagsText.split(/[\s,，/|]+/).map((tag) => tag.trim()).filter(Boolean) : [];
  return {
    summary: {
      sourceId: SOURCE_ID,
      remoteBookId,
      title,
      author,
      coverUrl: cover ? absoluteMediaUrl(cover, `${ORIGIN}/book/${remoteBookId}.htm`) : null,
      canonicalUrl: `${ORIGIN}/book/${remoteBookId}.htm`,
    },
    description,
    tags: [...new Set(tags)],
    status,
    lastUpdatedDate,
  };
};

export const buildDirectoryRequest = (remoteBookId: string): NetworkRequest => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  return {
    url: `${ORIGIN}/modules/article/reader.php?aid=${remoteBookId}`,
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'default',
    referrerUrl: `${ORIGIN}/book/${remoteBookId}.htm`,
  };
};

export const parseDirectory = (html: string, remoteBookId: string) => {
  const chapters: Array<{ chapterId: string; title: string; url: string; volumeTitle: string | null }> = [];
  const seen = new Set<string>();
  let volumeTitle: string | null = null;
  const tokens = /<td\b([^>]*(?:id|class)\s*=\s*["'][^"']*vcss[^"']*["'][^>]*)>([\s\S]*?)<\/td>|<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (let match = tokens.exec(html); match; match = tokens.exec(html)) {
    if (match[1] !== undefined) {
      volumeTitle = stripTags(match[2] ?? '') || null;
      continue;
    }
    const href = attribute(match[3] ?? '', 'href');
    const title = stripTags(match[4] ?? '');
    if (!href || !title) continue;
    const url = chapterUrlFromHref(href, remoteBookId);
    const identity = readerIdentityFromUrl(url);
    if (identity?.remoteBookId !== remoteBookId || !identity.chapterId || seen.has(identity.chapterId)) continue;
    const { chapterId, canonicalUrl } = identity;
    chapters.push({ chapterId, title, url: canonicalUrl, volumeTitle });
    seen.add(chapterId);
  }
  if (!chapters.length) throw new Error('EMPTY_SOURCE_RESPONSE');
  return { sourceId: SOURCE_ID, remoteBookId, chapters };
};

const UPDATE_CHECK_REFERRER_PATH = '/index.php';
export const buildUpdateCheckV2Request = (remoteBookId: string): NetworkRequest => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  return {
    url: `${ORIGIN}/modules/article/reader.php`,
    query: [{ name: 'aid', value: remoteBookId }],
    queryEncoding: 'utf-8',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'network-only',
    // The site's Cloudflare rule answers a reader.php request that names no referrer with a managed
    // challenge. The signed policy admits one fixed same-origin referrer, so the site index is named.
    referrerUrl: `${ORIGIN}${UPDATE_CHECK_REFERRER_PATH}`,
  };
};

export const parseUpdateCheckV2 = (html: string, remoteBookId: string) => {
  const completeDirectory = completeUpdateDirectoryMarkup(primaryMarkup(html), remoteBookId);
  if (completeDirectory === null) throw new Error('INCOMPLETE_UPDATE_DIRECTORY');
  const directory = parseDirectory(completeDirectory, remoteBookId);
  return {
    sourceId: directory.sourceId,
    remoteBookId: directory.remoteBookId,
    complete: true,
    order: 'source',
    chapters: directory.chapters.map(({ chapterId, title }) => ({ chapterId, title })),
    lastUpdatedDate: sourceUpdateDate(html),
  };
};

export const buildChapterRequest = (url: string, remoteBookId: string, chapterId: string): NetworkRequest => {
  if (!/^\d{1,12}$/.test(remoteBookId) || !/^\d{1,16}$/.test(chapterId)) throw new Error('INVALID_CHAPTER_ID');
  const normalized = absoluteUrl(url, `${ORIGIN}/modules/article/reader.php?aid=${remoteBookId}`)
    .replace(/^http:\/\/www\.wenku8\.net\//i, `${ORIGIN}/`);
  if (!normalized.startsWith(`${ORIGIN}/`)) throw new Error('ORIGIN_NOT_GRANTED');
  const identity = readerIdentityFromUrl(normalized);
  if (identity?.remoteBookId !== remoteBookId || identity.chapterId !== chapterId) throw new Error('CHAPTER_IDENTITY_MISMATCH');
  return {
    url: identity.canonicalUrl,
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'default',
    referrerUrl: `${ORIGIN}/modules/article/reader.php?aid=${remoteBookId}`,
  };
};

export const parseChapter = (html: string, remoteBookId: string, chapterId: string, fallbackTitle: string) => {
  const projection = { title: fallbackTitle, blocks: [] as ChapterBlock[] };
  const verdict = readChapter(html, remoteBookId, chapterId, undefined, projection);
  if (verdict === 'empty-content') throw new Error('EMPTY_SOURCE_RESPONSE');
  if (verdict !== 'ok') throw new Error('MALFORMED_SOURCE_RESPONSE');
  return { sourceId: SOURCE_ID, remoteBookId, contentId: chapterId, revision: null, ...projection };
};

export const buildRemoteLibraryRequest = (cursor: string | null): NetworkRequest => {
  requireRemoteCursor(cursor);
  const suffix = cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`;
  return {
    url: `${ORIGIN}/modules/article/bookcase.php?action=list${suffix}`,
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'network-only',
  };
};

const parseShelfBooks = (html: string): BookSummary[] => {
  const { items } = parseSearch(html);
  const parsedIds = new Set<string>();
  for (const { remoteBookId } of items) parsedIds.add(remoteBookId);
  const memberRoute = /^(?:(?:[a-z][\w+.-]*:)?\/\/[^/?#]+\/)?\/?(?:book\/|(?:modules\/article\/)?(?:articleinfo|readbookcase)\.php(?:[?#]|$))/i;
  for (const [, attrs = ''] of html.matchAll(/<a\b([^>]*)>/gi)) {
    const href = attribute(attrs, 'href');
    if (!href || !memberRoute.test(href.trim()) || isBookcaseChapterUrl(href)) continue;
    const identity = bookIdentityFromUrl(href);
    if (!identity || !parsedIds.has(identity.remoteBookId)) throw new Error('MALFORMED_SOURCE_RESPONSE');
  }
  return items;
};

const parseSelectedClasslistTarget = (selectBody: string): string => {
  let remoteTargetId: string | null = null;
  let firstTargetId: string | null = null;
  for (const [, attrs = ''] of selectBody.matchAll(/<option\b([^>]*)>/gi)) {
    const optionTargetId = attribute(attrs, 'value')?.trim() || null;
    firstTargetId ??= optionTargetId;
    if (!/(?:^|\s)selected(?=\s|=|$)/i.test(attrs)) continue;
    if (optionTargetId === null) throw new Error('MALFORMED_SOURCE_RESPONSE');
    remoteTargetId = optionTargetId;
    break;
  }
  remoteTargetId ??= firstTargetId;
  if (remoteTargetId === null) throw new Error('MALFORMED_SOURCE_RESPONSE');
  return remoteTargetId;
};

const findClasslistSelectBody = (fragment: string): string | null => {
  const selects = /<select\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  do {
    match = selects.exec(fragment);
  } while (match !== null && attribute(match[1] ?? '', 'name')?.trim() !== 'classlist');
  if (match === null) return null;
  const body = balancedElementBody(fragment, selects.lastIndex, 'select');
  if (body === null) throw new Error('MALFORMED_SOURCE_RESPONSE');
  return body;
};

const shelfRowAuthor = (rowContent: string): string | null => {
  const cells = [...rowContent.matchAll(/<td\b[^>]*>([\s\S]*?)(?=<\/?td\b|<\/?tr\b|$)/gi)].map((match) => match[1] ?? '');
  const titleCellIndex = cells.findIndex((cell) => /<a\b([^>]*)>/i.test(cell) && [...cell.matchAll(/<a\b([^>]*)>/gi)].some(([, attrs = '']) => {
    const href = attribute(attrs, 'href');
    return href !== null && bookIdentityFromUrl(href) !== null;
  }));
  if (titleCellIndex < 0 || titleCellIndex + 1 >= cells.length) return null;
  const candidate = cells[titleCellIndex + 1]!;
  if (/<(?:select|input|button|form)\b/i.test(candidate)) return null;
  if ([...candidate.matchAll(/<a\b([^>]*)>/gi)].some(([, attrs = '']) => {
    const href = attribute(attrs, 'href') ?? '';
    return !/authorarticle\.php/i.test(href);
  })) return null;
  const text = stripTags(candidate).replace(/^(?:小说作者|文章作者|作者)\s*[：:]\s*/u, '').trim();
  if (!text || text.length > 128 || /^\d{2,4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(text)) return null;
  return text;
};

export const parseRemoteLibrary = (html: string): { items: BookSummary[]; nextCursor: string | null; complete: boolean } => {
  let pageTargetId: string | null = null;
  for (const caption of html.matchAll(/<caption\b[^>]*>([\s\S]*?)<\/caption\s*>/gi)) {
    const selectBody = findClasslistSelectBody(caption[1] ?? '');
    if (selectBody !== null) {
      pageTargetId = parseSelectedClasslistTarget(selectBody);
      break;
    }
  }
  const rows = Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<\/?tr\b|<\/(?:tbody|thead|tfoot|table)\b|$)/gi));
  const rawItems: Array<{ book: BookSummary; rowTargetId: string | null }> = [];
  for (const row of rows) {
    const rowContent = row[1] ?? '';
    const rowHtml = `<html><body><table><tr>${rowContent}</tr></table></body></html>`;
    const parsed = parseShelfBooks(rowHtml);
    const selectBody = findClasslistSelectBody(rowContent);
    // A grouped member row still declares a book when its link is missing or broken,
    // while Wenku8's shelf header bar carries the page-level group selector.
    if (!parsed.length) {
      if (selectBody !== null) {
        const isHeaderBar = (/<th\b/i.test(rowContent) && !/<td\b/i.test(rowContent)) ||
          /(?:选择分组|選擇分組|您的书架|您的書架)/u.test(stripTags(rowContent));
        if (!isHeaderBar) throw new Error('MALFORMED_SOURCE_RESPONSE');
        pageTargetId ??= parseSelectedClasslistTarget(selectBody);
      }
      continue;
    }
    const rowTargetId = selectBody !== null ? parseSelectedClasslistTarget(selectBody) : null;
    const rowAuthor = parsed.length === 1 && parsed[0]!.author === null ? shelfRowAuthor(rowContent) : null;
    for (const book of parsed) {
      rawItems.push({
        book: book.author === null && rowAuthor !== null ? { ...book, author: rowAuthor } : book,
        rowTargetId,
      });
    }
  }
  const items = rawItems.map(({ book, rowTargetId }) => ({ ...book, remoteTargetId: rowTargetId ?? pageTargetId }));
  const parsedItems = items.length > 0 ? items : parseShelfBooks(html);
  const cursor = /data-next-cursor=["']([^"']+)["']/i.exec(html)?.[1] ?? null;
  requireRemoteCursor(cursor);
  const declaredComplete = /data-complete=["'](true|false)["']/i.exec(html)?.[1]?.toLowerCase() ?? null;
  if (cursor !== null && declaredComplete === 'true') throw new Error('MALFORMED_SOURCE_RESPONSE');
  const complete = declaredComplete !== null ? declaredComplete === 'true' : cursor === null;
  return { items: parsedItems, nextCursor: cursor, complete };
};

export const buildRemoteLibraryAddRequest = (remoteBookId: string): NetworkRequest => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  return {
    url: `${ORIGIN}/modules/article/addbookcase.php`,
    query: [{ name: 'bid', value: remoteBookId }],
    queryEncoding: 'utf-8',
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    decode: 'gb18030',
    cache: 'network-only',
  };
};

export const parseRemoteLibraryAdd = (html: string, remoteBookId: string, finalUrl?: string) => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  const escapedBookId = remoteBookId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactUrl = finalUrl !== undefined && new RegExp(
    `^https://www\\.wenku8\\.net/modules/article/addbookcase\\.php\\?(?:[^#]*&)?bid=${escapedBookId}(?:&[^#]*)?(?:#.*)?$`,
    'i',
  ).test(decodeEntities(finalUrl));
  if (!exactUrl) throw new Error('REMOTE_ADD_IDENTITY_MISMATCH');
  const title = firstText(html, [/<[^>]+\bclass=["'][^"']*\bblocktitle\b[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i]);
  const message = stripTags(html);
  if (title === '出现错误！' || title === '出現錯誤！') {
    if (/(?:已经|已經|已)(?:加入|存在|在)[^。！!]{0,16}(?:书架|書架|收藏)/u.test(message)) {
      return { sourceId: SOURCE_ID, remoteBookId, outcome: 'already-present' };
    }
    throw new Error('AMBIGUOUS_REMOTE_ADD');
  }
  if (/^操作成功[！!]?$/.test(title ?? '') && /(?:小说|小說).{0,12}(?:已加入|加入成功).{0,8}(?:书架|書架)/u.test(message)) {
    return { sourceId: SOURCE_ID, remoteBookId, outcome: 'applied' };
  }
  throw new Error('AMBIGUOUS_REMOTE_ADD');
};
export const buildRemoteLibraryRemoveRequest = (remoteBookId: string): NetworkRequest => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  return {
    url: `${ORIGIN}/modules/article/bookcase.php`,
    method: 'POST',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    form: { action: 'remove', aid: remoteBookId },
    decode: 'gb18030',
    cache: 'network-only',
  };
};

export const parseRemoteLibraryRemove = (html: string, remoteBookId: string) => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  const evidenceTag = /<[^>]*\bdata-outcome=["'](?:applied|already-absent)["'][^>]*>/i.exec(html)?.[0];
  if (evidenceTag) {
    const outcome = /\bdata-outcome=["'](applied|already-absent)["']/i.exec(evidenceTag)?.[1];
    const evidencedBookId = /\bdata-book-id=["']([^"']+)["']/i.exec(evidenceTag)?.[1];
    if (evidencedBookId !== remoteBookId || !outcome) throw new Error('REMOTE_REMOVE_IDENTITY_MISMATCH');
    return { sourceId: SOURCE_ID, remoteBookId, outcome };
  }
  const title = firstText(html, [/<[^>]+\bclass=["'][^"']*\bblocktitle\b[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i]);
  const message = stripTags(html);
  if ((title === '出现错误！' || title === '出現錯誤！') && /(?:不在|不存在|已经移除|已經移除).{0,12}(?:书架|書架|收藏)/u.test(message)) {
    return { sourceId: SOURCE_ID, remoteBookId, outcome: 'already-absent' };
  }
  if (/^操作成功[！!]?$/.test(title ?? '') && /(?:移出|移除|删除|刪除).{0,12}(?:书架|書架|收藏)/u.test(message)) {
    return { sourceId: SOURCE_ID, remoteBookId, outcome: 'applied' };
  }
  const escapedBookId = remoteBookId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`href=["'][^"']*/book/${escapedBookId}\\.htm(?:[?#][^"']*)?["']`, 'i').test(html)) {
    throw new Error('REMOTE_REMOVE_STILL_PRESENT');
  }
  throw new Error('AMBIGUOUS_REMOTE_REMOVE');
};
export const buildRemoteLibraryMoveRequest = (remoteBookId: string, targetId: string): NetworkRequest => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(targetId)) throw new Error('INVALID_TARGET_ID');
  return {
    url: `${ORIGIN}/modules/article/bookcase.php`,
    method: 'POST',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    form: { action: 'move', aid: remoteBookId, target: targetId },
    decode: 'gb18030',
    cache: 'network-only',
  };
};

export const parseRemoteLibraryMove = (html: string, remoteBookId: string, targetId: string) => {
  if (!/^\d{1,12}$/.test(remoteBookId)) throw new Error('INVALID_BOOK_ID');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(targetId)) throw new Error('INVALID_TARGET_ID');
  const evidenceTag = /<[^>]*\bdata-outcome=["'](?:applied|already-at-target)["'][^>]*>/i.exec(html)?.[0];
  if (evidenceTag) {
    const outcome = /\bdata-outcome=["'](applied|already-at-target)["']/i.exec(evidenceTag)?.[1];
    const evidencedBookId = /\bdata-book-id=["']([^"']+)["']/i.exec(evidenceTag)?.[1];
    const evidencedTargetId = /\bdata-target-id=["']([^"']+)["']/i.exec(evidenceTag)?.[1];
    if (evidencedBookId !== remoteBookId || evidencedTargetId !== targetId || !outcome) {
      throw new Error('REMOTE_MOVE_IDENTITY_MISMATCH');
    }
    return { sourceId: SOURCE_ID, remoteBookId, targetId, outcome };
  }
  const escapedBookId = remoteBookId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const rowHtml = row[1] ?? '';
    if (!new RegExp(`href=["'][^"']*/book/${escapedBookId}\\.htm(?:[?#][^"']*)?["']`, 'i').test(rowHtml)) continue;
    const select = /<select\b[^>]*name=["']classlist["'][^>]*>([\s\S]*?)<\/select>/i.exec(rowHtml)?.[1];
    const selected = select && /<option\b(?=[^>]*\bselected(?:\s*=\s*(?:["']selected["']|selected))?)[^>]*\bvalue\s*=\s*["']([^"']+)["'][^>]*>/i.exec(select)?.[1]?.trim();
    if (selected === targetId) return { sourceId: SOURCE_ID, remoteBookId, targetId, outcome: 'applied' };
    if (selected) throw new Error('REMOTE_MOVE_TARGET_MISMATCH');
  }
  throw new Error('AMBIGUOUS_REMOTE_MOVE');
};
export const buildRemoteLibraryTargetsRequest = (): NetworkRequest => {
  return {
    url: `${ORIGIN}/modules/article/bookcase.php`,
    method: 'GET',
    headers: { Accept: 'text/html,application/xhtml+xml' },
    query: [{ name: 'action', value: 'targets' }],
    queryEncoding: 'gb18030',
    decode: 'gb18030',
    cache: 'network-only',
  };
};

export const parseRemoteLibraryTargets = (html: string) => {
  const rawJson = /data-targets=["']([^"']+)["']/i.exec(html)?.[1];
  const targets: Array<{ targetId: string; displayName: string; parentId?: string; kind?: string }> = [];
  if (rawJson) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(decodeURIComponent(rawJson));
    } catch {
      throw new Error('MALFORMED_TARGETS');
    }
    if (!Array.isArray(decoded)) throw new Error('MALFORMED_TARGETS');
    for (const item of decoded) {
      if (typeof item !== 'object' || item === null) throw new Error('MALFORMED_TARGETS');
      const candidate = item as Record<string, unknown>;
      const targetId = typeof candidate.targetId === 'string' ? candidate.targetId.trim() : '';
      const displayName = typeof candidate.displayName === 'string' ? candidate.displayName.trim() : '';
      const parentId = typeof candidate.parentId === 'string' ? candidate.parentId.trim() : undefined;
      const kind = typeof candidate.kind === 'string' ? candidate.kind.trim() : 'folder';
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(targetId) || !displayName || displayName.length > 128 ||
          (parentId !== undefined && !/^[a-zA-Z0-9_-]{1,64}$/.test(parentId)) || kind !== 'folder') {
        throw new Error('MALFORMED_TARGETS');
      }
      targets.push({ targetId, displayName, ...(parentId ? { parentId } : {}), kind });
    }
  } else {
    const selects = /<select\b([^>]*)>/gi;
    let match: RegExpExecArray | null;
    do {
      match = selects.exec(html);
    } while (match !== null && attribute(match[1] ?? '', 'name')?.trim() !== 'classlist');
    const selectBody = match !== null ? balancedElementBody(html, selects.lastIndex, 'select') : null;
    if (selectBody !== null) {
      for (const option of selectBody.matchAll(/<option\b([^>]*)>([\s\S]*?)(?=<\/option\s*>|<option\b|$)/gi)) {
        const targetId = (attribute(option[1] ?? '', 'value') ?? '').trim();
        const displayName = stripTags(option[2] ?? '').trim();
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(targetId) || !displayName || displayName.length > 128) throw new Error('MALFORMED_TARGETS');
        targets.push({ targetId, displayName, kind: 'folder' });
      }
    }
  }
  if (!targets.length || new Set(targets.map((target) => target.targetId)).size !== targets.length) {
    throw new Error('AMBIGUOUS_REMOTE_TARGETS');
  }
  return { sourceId: SOURCE_ID, targets };
};

const api = {
  sourceId: SOURCE_ID,
  classifyPage,
  buildSearchRequest,
  buildAuthorSearchRequest,
  parseSearch,
  buildDetailRequest,
  parseDetail,
  buildDirectoryRequest,
  buildUpdateCheckV2Request,
  parseUpdateCheckV2,
  parseDirectory,
  buildChapterRequest,
  parseChapter,
  buildRemoteLibraryRequest,
  parseRemoteLibrary,
  buildRemoteLibraryAddRequest,
  parseRemoteLibraryAdd,
  buildRemoteLibraryRemoveRequest,
  parseRemoteLibraryRemove,
  buildRemoteLibraryMoveRequest,
  parseRemoteLibraryMove,
  buildRemoteLibraryTargetsRequest,
  parseRemoteLibraryTargets,
  buildHomeRequest,
  parseHome,
};
declare global {
  var tsuyomiExtension: typeof api | undefined;
}
globalThis.tsuyomiExtension = api;
export default api;
