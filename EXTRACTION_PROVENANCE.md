<!-- SPDX-FileCopyrightText: 2026 Tsuyomi Contributors -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Extraction provenance and license transition

This repository was extracted from the `tsuyomi-extensions/` subtree of
[`Xfire233/Tsuyomi`](https://github.com/Xfire233/Tsuyomi) at the protective
monorepo checkpoint `09e0cb7326b0310495083bc8eaf8b3a7e89e1420` (`2026-09-11T08:27:55+08:00`).

The extraction used Git's filtered-history operation; it did not rewrite the
monorepo:

```text
git -C <monorepo> subtree split --prefix=tsuyomi-extensions 09e0cb7
```

The resulting independent-history tip is
`b6cb6d33e67d7ab56b8af195ab294a75da0ac230`. Its tree
`34d662106a47d4bece6eb359864b78b581b96c16` is identical to the checkpoint's
`tsuyomi-extensions` tree. Imported commits, authorship, and messages remain in
this repository's history.

## License boundary

The independently maintained extension implementation, tests, and repository
packaging/catalog tooling are distributed as **AGPL-3.0-only** from this
transition onward. The Android host and platform-neutral protocol are not part
of this repository and remain Apache-2.0 in their own repositories.

The imported material was previously distributed under Apache-2.0. That grant
is not revoked or erased: its historical notices, commit provenance, and the
verbatim Apache-2.0 text remain available in this repository. `LICENSE` and
`LICENSES/AGPL-3.0-only.txt` state the current collective derivative license;
`LICENSES/Apache-2.0.txt` and `THIRD_PARTY_NOTICES.md` preserve the imported
Apache provenance and notice obligations. No custom license exception is
created by this transition.

## Vendored protocol schema

The production HXP packager validates its completed manifest against the verbatim Apache-2.0 `hxp-manifest-v1.schema.json` copied from `Xfire233/Tsuyomi` checkpoint `09e0cb7`, path `tsuyomi-protocol/schemas/hxp-manifest-v1.schema.json`. The source and vendored Git blob is `af1107f7987386c07ae9d4646a635f354cb50355`; its content SHA-256 is `1ff7d570d702229539317f54951ea53dfb7aa50a1c31d5f79287c967b47bbeb2`. The Apache-2.0 text and notice are retained; this is a pinned compatibility input, not a sibling-directory dependency or a protocol release claim.

The separate local-unsigned `schemas/hxp-manifest-v2.schema.json` is derived from the Apache-2.0 protocol v1 shape: it retains the common manifest constraints, changes only manifest version to `2`, requires signing to be exactly `{ "algorithm": "none" }`, and forbids publisher key/signature fields. It is copied verbatim from `Xfire233/Tsuyomi` commit `981e97b1e5a1e8ae43e9ad3957d3f3c18d1aef1d`, path `tsuyomi-protocol/schemas/hxp-manifest-v2.schema.json`; both files have SHA-256 `8f33526b6ef302ae07a869eca880cc1948683eb46bc4a3d3060d58f245e4155a`. Its Apache-2.0 notice is retained in `REUSE.toml`. This immutable source revision is not a protocol release tag or a sibling-directory build dependency. The v1 vendored file and its pinned provenance above remain unchanged, as does the protected release workflow.

## Publication boundary

This source repository contains build inputs, offline signing tools and an
activation-gated automated distribution workflow. No production key is stored
in source. Initial production-key configuration and first activation require
separate authorization. Once activated, maintainer-reviewed release changes
merged into protected main authorize routine automated publication without a
second per-release approval; catalog renewal is automatic. Corresponding
source is bound to the exact released commit and retains both current AGPL
and historical Apache notices. Workflow implementation alone is not evidence
that any signed catalog, catalog branch or formal HXP release is live.

## ESJZone and Yamibo release inputs

The maintained ESJZone/Yamibo adapters were independently implemented against the Tsuyomi Host API. URL/query behavior and HTML surface names were consulted read-only in Hikari Novel Plus revision `928d16789ad12908a8a583ae7dc634570d8f49d7`; Yamibo catalogue/cover behavior also references 300X revision `c30cd1de183a608b4dd9121dfe15acae31438a15`. These are behavior references, not copied implementation, architecture or private response data. Fixtures contain synthetic metadata and opaque synthetic IDs/tokens. Historical and current-site observations remain distinct from release compatibility evidence.

`schemas/source-policy-v1.schema.json` is the verbatim Apache-2.0 protocol snapshot at `Xfire233/Tsuyomi` commit `0ba4c96f00a584ffc1ff763a1e548a6999010eb9`, path `tsuyomi-protocol/schemas/source-policy-v1.schema.json`, SHA-256 `acabf4e1edf0315cdd03966951af1e85bdc89b82ef24beea237de1f4e7952b93`. It covers revision-2 source-owned interpretation and Host API 1.4 through ordered forum V3 at 1.6. Source policies under `src/{esjzone,yamibo}/assets/` are independently authored authenticated data, not copied protocol fixtures.

The optional ESJZone/Yamibo monochrome icons are normalized from `hikari_novel_flutter` commit `7e3c25ff93e4eae5d7231ea1bc09af172b512a24` under MIT, Copyright 2026 15dd. `THIRD_PARTY_NOTICES.md`, `REUSE.toml` and `LICENSES/MIT.txt` retain that attribution. No separate site-emblem/trademark attribution was supplied by that upstream snapshot; the maintainer accepted these assets on 2026-12-10.

Official 0.1.2 publication follows protected-main review/CI, fixed-tool signing and authenticated release/catalog verification. It is not fresh live-site, exact-host-pair or device acceptance. Existing Wenku8 0.2.39 inputs and its immutable publication remain unchanged.
