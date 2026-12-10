<!-- SPDX-FileCopyrightText: 2026 Tsuyomi Contributors -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Changelog

## [Unreleased]

### Added

- Validated optional `display.icon` monochrome `.svg` archive paths (relative `.svg` up to 512 chars, `1..16,384` bytes, present in packaged files) in `tools/package-hxp.mjs` and `tools/prepare-release.mjs` against synced unreleased `hxp-manifest-v1` / `hxp-manifest-v2` schemas, and bundled the maintainer-authored normalized monochrome `src/wenku8/assets/icon.svg` mark (from `Hikari-novel-flutter-plus`, covered under `REUSE.toml` as `AGPL-3.0-only`) in `release/sources.json`.
- Extracted the extension subtree into its independent filtered-history repository at monorepo checkpoint `09e0cb7`; the new collective derivative scope is AGPL-3.0-only while historical Apache-2.0 grants and notices remain preserved.
- Added standalone CI, deterministic explicit-key production HXP packaging, and offline signed `tsuyomi-repository` v1 catalog generation. Neither tool creates keys, publishes artifacts, or accepts the public deterministic fixture key.
- Added an activation-gated automated distribution workflow: data-only contributor build inputs, separately pinned protected signing tools, immutable GitHub Release assets, exact-commit corresponding source, authenticated catalog renewal and failed-run issue notification. Production secrets and first publication are not provisioned by this change.
- Activated the protected official catalog and published Wenku8 `0.2.31` with an immutable signed HXP and matching source archive. Routine reviewed release changes now publish through the protected workflow; clients still require explicit installation approval.
- Added a `verify` gate that rejects a `Co-authored-by:` trailer crediting an automated agent. GitHub counts every such trailer as a contributor and only a rewrite of published history can remove one, so the pushed range is inspected before the trailer can reach `main`. No package, manifest or signing contract changes.
- Added explicit `package:hxp --unsigned-local` for local-file-only manifest v2, deriving deterministic complete integrity without a signing key or signature entry. Signed v1 packaging and production release configuration stay unchanged; protocol compatibility is `hxp-manifest-v2` (local import only). An artifact digest is bound to the exact compiled source at staging time, not this tooling change.

### Changed
- Bump the production Wenku8 package in `release/sources.json` to `0.2.39` (superseding published `0.2.38`) for the v3.1 classification/bookcase alignment, `decodeEntities` numeric-reference guard, and optional monochrome `display.icon` mark. Signed manifest v1 and Host API compatibility `[1.2.0, 2.0.0)` are unchanged.

- Aligned Wenku8 page classification and bookcase parsing with architecture refactor v3.1, parsing real `bookcase.php` `readbookcase` `aid`/`bid` rows, chapter links, caption `classlist`, and empty counts, and admitting Cloudflare `__cf_chl_*` query parameters on chapter and directory `finalUrl` values while rejecting unknown parameters.
- Guard `decodeEntities` numeric character references in Wenku8 against zero, out-of-range (`> 0x10FFFF`), and UTF-16 surrogate code points, substituting `\uFFFD` instead of throwing `RangeError`.
- Wenku8 distinguishes the requested reading content from sign-in or verification pages even when ordinary navigation contains a login link or a passive resource. No new origin, browser recovery or permission.
- Bump the production Wenku8 package to `0.2.38` for the reviewed source corrections, avoiding replacement of the immutable published `0.2.37` bytes. Signed manifest v1 and Host API compatibility `[1.2.0, 2.0.0)` are unchanged; the protected release/catalog bind the exact signed HXP digest to the new version.

- Reuse one archive-path-sorted file list for integrity and ZIP assembly, removing the duplicate copy/sort without changing signed-v1 or local-unsigned-v2 bytes. The vendored v2 schema retains its Apache-2.0 notice.

- Cacheable reads now declare `default` instead of `network-only`, so the host cache can actually serve them. Every request in this source declared `network-only`, which meant the host cache was never read: the detail page, its chapter index, home pages, search results and chapter pages were fetched over the network on every visit even when the host held a valid entry. Detail, directory, chapter, home and search now declare `default`; the update check and the five remote-library operations keep `network-only`, which is what the host enforces for them. Manual caching still selects which chapters to keep offline; it is no longer the only path by which anything becomes cacheable. Published as `0.2.37`; a repeat visit to a book now serves the detail page and directory from the host cache, confirmed on the maintainer's phone by the absence of any verified-transport fetch on the second visit.

- Pagination is now bounded by the page ceiling the served page declares rather than by fixed page numbers. `sitePageCeiling` reads the largest page number the pager exposes (`.last` link text, `page=` hrefs, `page=` option values, page-scoped input values, following hikari's `Parser.getMaxNum`) and uses it as the source's own limit: a page below that ceiling continues even when the pager hides its next link, and a page at it completes. The fixed home cursor ceiling (`page > 999`), the three-digit cursor and link widths, the `page > 100` search ceiling, and the `page-[2-9][0-9]{0,2}` remote cursor grammar are removed; that remote grammar also wrongly rejected pages 10-19, 100-199 and so on. A document that exposes no pager keeps the previous next-link behaviour. Host API compatibility remains `[1.2.0, 2.0.0)`.

- Fixed live Wenku8 update checks failing with `verification-required`: the site's Cloudflare rule answers a `/modules/article/reader.php` request that carries no referrer with a managed challenge (HTTP 403), while the same request with any referrer is served. The directory request already named the book page; the signed `update-check-v2` request named none. The update-check capability now declares the fixed same-origin `referrerPath` `/index.php` and the request sends it, so the host admits exactly that referrer. Wenku8 is versioned `0.2.35`; Host API compatibility remains `[1.2.0, 2.0.0)`.

- Fixed live Wenku8 detail and directory pages being classified `verification-required` once the site began injecting Cloudflare's passive bot-scoring loader (`/cdn-cgi/challenge-platform/scripts/jsd/main.js`) into fully served pages. The loader reference is removed before the challenge markers are matched; interstitial challenge pages, login pages and the existing challenge fixtures still classify as before. This is an unreleased source correction, not a signed-artifact replacement.
- Fixed Wenku8 search classifying a genuine closed, same-origin single-page zero-result response as malformed. The operation-specific classifier now admits this bounded empty shape, while wrong-origin, incomplete, broken-card, login and challenge pages still fail closed. Source-only change; no new production HXP has been signed, installed or published.

- Corrected Wenku8 covers so every scraped and derived media URL resolves to the live `https://img.wenku8.com/image/{group}/{book}/{book}s.jpg` picture host: the dead `pic.wenku8.com` legacy rewrite (relative or absolute `/files/article/image/...`) now normalizes onto the image host, and image-free website-collection rows derive their cover through the same resolver. The unreachable `pic.wenku8.com` origin was removed from the network manifest and the illustration allowlist; the external `pic.777743.xyz` illustration host is retained because the live site still serves chapter images from it. Host API compatibility remains `[1.2.0, 2.0.0)`. This is an unreleased source correction, not a signed-artifact replacement.

- Fixed the live GitHub source-archive download returning HTTP415: archive endpoints negotiate the GitHub API media type while the response remains binary. Release-asset downloads retain their octet-stream media type; a local HTTP regression covers the distinction.

- Wenku8 推荐 now parses the source homepage into its source-ordered seasonal, new-book, and member-recommendation sections instead of substituting recommendation-metric toplists; its parsed “这本轻小说真厉害！” year link opens a typed read-only feature destination with separate 文库部门 and 单行本部门 sections. 分类 / 排行 / 完结 and bounded Tag filtering remain available.
- Wenku8 Detail emits a validated optional ISO source update date, and author search uses exact bounded GB18030 transport. Remote target discovery now has a separate signed request; ADD/REMOVE/MOVE parsers bind success to the exact book/target and reject ambiguous or fabricated evidence.
- The historical Apache development fixture at extraction was version `0.2.30`, SHA-256 `36db147337636ddc1b5bb00a979e42bb82e97f419ab374c6a5cb62ce852d6af6`; the independently regenerated AGPL development fixture has its own generated digest. Signed update-check capability requires Host API compatibility `[1.2.0, 2.0.0)`.
- Wenku8 now exports signed read-only `update-check-v2` request and parser operations. It emits exact complete source-order evidence only after closed canonical-directory admission, then emits chapter IDs/titles; baseline, appended, reordered, wrong-identity, challenge, truncated, paginated and partial-directory fixtures prove fail-closed parsing, while Android admission tests cover title correction.
- Fixed live Wenku8 update checks incorrectly rejecting complete dynamic directory pages because they lack a `#list` wrapper. Admit the canonical standalone `table.css` as well as the static directory, require a unique complete table, and continue rejecting ambiguous, wrong-book, paginated or truncated evidence. Sanitized live-shape regression excludes unrelated links and preserves exact chapter ordering.

## [0.1.0] - 2026-08-09

### Added

- Phase 0/1 extension development, security, packaging, and Wenku8 acceptance contracts. Runtime extension code starts in Phase 2.
