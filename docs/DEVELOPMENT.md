<!-- SPDX-FileCopyrightText: 2026 Tsuyomi Contributors -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Extension development contract

## Package layout

```text
extension.hxp
├── manifest.json        # canonical manifest and integrity.files map
├── index.mjs
├── assets/
├── locales/
└── signature.ed25519    # signed v1 only: detached Ed25519 signature
```

`integrity.files` MUST contain every archive entry other than `manifest.json` and, for signed v1,
`signature.ed25519`; excluding those entries avoids an impossible manifest self-digest. Signed v1
authenticates the manifest and integrity map with the detached signature. Explicit local-unsigned v2
has no signature entry or publisher authentication; its integrity map only detects changed bytes.

## Rules

1. Declare executable/navigation network origins before use; passive public media follows explicit media purpose and needs no CDN allowlist; HTTP is forbidden unless a future protocol version names an exceptional migration path.
2. Treat cookies as host-managed, source-scoped state. Cookie storage/header APIs are not exposed. Complete trusted raw response bodies can contain credentials; public-media URL exfiltration is an explicitly accepted trust consequence, never a claim of prevention.
3. Request Web login only when the source requires user authentication or verification. The host opens a controlled view; no automation bypasses CAPTCHAs, Cloudflare, or similar controls.
4. Store only small source-local durable state through the quota-bound host storage API.
5. Declare every supported remote-library write operation. Network access alone never authorizes `add`, `remove`, or `move`; ordinary nondestructive ADD/MOVE follows deliberate source-site intent without an extra app-specific first-use permission; destructive deletion/overwrite still requires explicit manual authorization.
6. Extensions receive no device model, display-profile, panel-refresh, Compose, or Android rendering API. Their results must be presentation-neutral and must not require animation, color-only meaning, infinite scroll, pull-to-refresh, or a swipe-only action.
7. Test against sanitized fixtures. Do not commit credentials, raw session data, copyrighted chapter payloads, or live-site test dependencies.

The Host API and package contract are versioned external interfaces. This repository encodes each extension's compatible Host API range but deliberately has no relative-path dependency on a host or protocol checkout; consumers must bind a reviewed protocol revision independently.

## Coordinated architecture reform — 2026-11-06

ESJZone and Yamibo are maintained in this repository, with source-owned companion assets at `src/{esjzone,yamibo}/assets/source-policy-v1.json`. The compatible host contract is `Xfire233/Tsuyomi` commit `0ba4c96f00a584ffc1ff763a1e548a6999010eb9`. Host API 1.4 policy uses fixed `revision:2`, complete trusted raw-response parsing, generic declared admission, one-use producer-built favorite requests and normalized source-owned directory/catalogue interpretation. Old fixed public views, native token extraction/slots, site-family inverse parsers and mandatory Home/account bootstrap traversals are removed rather than retained as alternatives. Wenku8 0.2.39 remains unchanged on its existing Host API 1.2 path.

Explicit search-v2 and in-place unreleased Reader-v2/projection media use `{url,purpose}` with public/static media anonymous on every hop and source-authenticated media confined to its source scope. Public CDN changes need no first-use/domain permission. Published search-v1/Reader-v1 stay immutable; old URL-only caches and portable legacy cover metadata remain source-authenticated, never public by reinterpretation. Full raw bodies can expose body credentials and emitted public media URLs can exfiltrate them; that trusted-extension consequence is explicitly accepted. Host Cookie/header APIs remain private. Stage 2/3 execution and tests belong to the coordinated Android implementation, not this planning document's evidence claims.

Yamibo negotiates `forum.pageVersion:3` and Host API minimum `1.6.0`, preserving physical display order while emitting independent chronological `postOrder` and nullable catalogue `nextStartPid`. The complete selected-source catalogue admits at most 4096 eligible starts; 4097 returns typed `capped` without truncation. The host validates only selected chapter intervals, not every catalogue target. V1/V2 shapes remain unchanged and cannot invent V3 order evidence. ESJZone retains Host API minimum `1.4.0`, source-qualified native/external chapter identities and complete native directory evidence for update checks; partial directories remain readable but cannot prove append-only updates.

## ESJZone and Yamibo planning scope — 2026-10-12

The source package covers **all ESJZone and Yamibo user-facing capabilities** in [Hikari Novel Plus at `928d16789ad12908a8a583ae7dc634570d8f49d7`](https://github.com/Xfire233/hikari_novel_flutter_plus/tree/928d16789ad12908a8a583ae7dc634570d8f49d7), including later Yamibo owner-catalogue validation, explicit adoption and cross-page chapters. [300X at `c30cd1de183a608b4dd9121dfe15acae31438a15`](https://github.com/belleangelina/300X/tree/c30cd1de183a608b4dd9121dfe15acae31438a15) is an additional Yamibo post-directory and cover behavior reference. The maintainer also requires Yamibo website favorite writeback, which is beyond Hikari's pull-only implementation. References define observable behavior, not implementation code to port. Reuse Tsuyomi's extension, protocol, host and Reader owners; do not copy Flutter architecture, cookie handling, raw-HTML persistence or rendering paths.

The [parity and implementation plan](ESJZONE_YAMIBO_PLAN.md) owns this package's feature inventory, dependency order, pending decisions and acceptance mapping. A capability missing from the current SDK/host remains required work, not an exclusion or an implemented feature. Source-specific producers belong here; platform-neutral contracts and Android consumers remain in their independent owning components. Establish the protocol contract first, extension producers second and host consumers last, with immutable compatibility inputs.

The maintainer authorized implementation and bounded historical installed-plugin verification, including Yamibo dedicated-account and website-favorites journeys. On 2026-12-11, official ESJZone/Yamibo 0.1.2 publication was separately authorized after review and official-main CI. Source-owned token parsing and one-use mutations are present; this release does not claim fresh live-site write acceptance, exact-host-pair verification or device installation. Origin/cookie isolation, operation custody, destructive-action authorization, local-library preservation and semantic-position guarantees remain binding. The parity plan records feature and evidence scope; Android execution/lifecycle permission remains with G5.

## Production packaging and repository metadata

After compiling this checkout, `npm run release:prepare -- --revision <40-lowercase-hex-commit> --output <release-input.json>` reads the reviewed `release/sources.json` configuration and emits a canonical `tsuyomi-release-input` v1 bundle. The bundle carries the complete HXP manifest template, canonical base64 compiled files, language/license metadata, and any reviewed legacy migration binding. It has no integrity map, signature, private key, network activity, or executable packaging step. The protected publisher workflow replaces the neutral configured-publisher `keyId`, then uses the existing HXP packager and catalog generator from its pinned signing-tool checkout.

`npm run package:hxp -- --help` is the explicit local/manual-import path for a production HXP: it requires supplied archive files, a complete manifest template (except generated integrity), and a custodian-owned Ed25519 PKCS#8 key. It validates the completed manifest using the pinned Apache-2.0 `schemas/hxp-manifest-v1.schema.json` recorded with an exact source/blob/content hash in `EXTRACTION_PROVENANCE.md`, then applies Android's additional capability-policy semantics (origin containment, operation/method pairing, and remote parameter requirements); it has no default key and rejects the deterministic fixture public key. It also rejects files/manifest/archive sizes outside the Android verifier's 8 MiB/128 KiB/16 MiB limits and more than 256 archive entries. A manually imported HXP is not a published release, and running this command does not authorize catalog publication.

`package:hxp --unsigned-local` is a separate manually selected local-file-only path: its manifest template has `manifestVersion: 2` and precisely `signing: { "algorithm": "none" }`; it accepts compiled `--file` inputs but never takes a key or emits a signature entry. The separately vendored v2 schema and the same Android capability/archive limits apply. An archive digest detects changed bytes but proves no publisher identity, so the host requires an exact-byte informed consent, including the risk of source-scoped existing credentials. Repository generation, reviewed release input, and protected signing continue to require signed v1; no v2 is distributable by them.

The catalog generator derives publisher fingerprints from raw base64 Ed25519 public keys and rejects duplicate JSON keys, unsupported fields, Android-incompatible SemVer values, oversized catalogs, ambiguous identifiers, invalid revision/digest formats, and raw non-HTTPS credential/fragment URI input. It canonicalizes accepted package URLs to the exact ASCII strings it signs. See the root README for command and input examples.

## Deterministic Wenku8 update fixture

`update-check-v2` is a signed read-only capability, not a directory-transport fallback. Its source export must build only the exact manifest-declared `NETWORK_ONLY` GET. It emits `{ complete: true, order: "source" }` only after confirming a closed HTML envelope, exactly one balanced canonical directory table (inside static `#list`, or the dynamic page's standalone `table.css`), matching book chapter evidence, and no continuation page; it parses only that table, excluding unrelated page links. Missing, truncated, ambiguous or noncanonical tables fail closed. Ordinary directory parsing remains deliberately more permissive. The update export must never emit a chapter URL, raw chapter text, HTML, credentials, or a source-controlled anchor. Anchors bind source/book/ordered chapter IDs; titles are display metadata and title corrections do not fabricate an order change.

After changing source or manifest code, run `npm test`; contributor CI independently runs `npm run package:fixture` to generate its AGPL test artifact. That artifact is test-only, has no production-signing role, and its regenerated binary or SHA file does not need to be committed merely for CI. The pinned historical host replay fixture is never regenerated or altered. Do not record a volatile fixture digest as release identity; production publication binds the reviewed release-input bundle to the compiled source revision instead.

Wenku8 is the first vertical slice: install → grant → optional deliberate login/verification → search → detail → directory → chapter → locator/progress. Library organization and remote-library writes remain outside Phase 2.
