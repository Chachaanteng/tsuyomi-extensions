<!-- SPDX-FileCopyrightText: 2026 Tsuyomi Contributors -->
<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Third-party notices

| Project | Pinned version | License | Scope |
|---|---:|---|---|
| actions/checkout | 4.2.2 (`11bd71901bbe5b1630ceea73d27597364c9af683`) | MIT | GitHub Actions source checkout only |
| actions/setup-node | 4.4.0 (`49933ea5288caeca8642d1e84afbd3f7d6820020`) | MIT | GitHub Actions Node runtime setup only |
| actions/upload-artifact | commit `ea165f8d65b6e75b540449e92b4886f43607fa02` | MIT | transfer unsigned data-only release input between isolated jobs; no private keys |
| actions/download-artifact | commit `d3f86a106a0bac45b974a628896c90dbdf5c8093` | MIT | retrieve same-run unsigned input for independent digest validation |
| TypeScript | 7.0.2 | Apache-2.0 | development-only compiler; not distributed in HXP archives |
| Ajv | 8.20.0 | MIT | development-only validation of vendored HXP manifest and source companion policy schemas |
| ajv-formats | 3.0.1 | MIT | development-only URI format support for Ajv |
| fast-deep-equal | 3.1.3 | MIT | transitive Ajv dependency; development only |
| fast-uri | 3.1.5 | BSD-3-Clause | transitive Ajv dependency; development only |
| json-schema-traverse | 1.0.0 | MIT | transitive Ajv dependency; development only |
| require-from-string | 2.0.2 | MIT | transitive Ajv dependency; development only |
| Tsuyomi Protocol HXP manifest schema (v1/v2) | unreleased active-contract snapshot, v1 SHA-256 `58a3f9d14a9df9842e48b9969d109b5352cd48f154296e05dd586028ca02078a`, v2 SHA-256 `a9854e0bc4e3fd58f351374f8825e633fbb5f1e3792659ec1fc1ece14dfb5920` | Apache-2.0 | verbatim `tsuyomi-protocol/schemas/hxp-manifest-v{1,2}.schema.json`, used only to reject incompatible HXP manifests before signing |
| REUSE Tool | 6.2.0 | GPL-3.0-or-later | local/CI license validation only; not distributed |
| Tsuyomi Protocol source policy schema | Host API 1.4 / 1.6 revision-2 snapshot at host `0ba4c96f00a584ffc1ff763a1e548a6999010eb9`, SHA-256 `acabf4e1edf0315cdd03966951af1e85bdc89b82ef24beea237de1f4e7952b93` | Apache-2.0 | verbatim `tsuyomi-protocol/schemas/source-policy-v1.schema.json`; closed packaging validation, not live-site or host-runtime proof |
| `hikari_novel_flutter` ESJZone/Yamibo icons | commit `7e3c25ff93e4eae5d7231ea1bc09af172b512a24`, normalized monochrome SVG | MIT | `src/{esjzone,yamibo}/assets/icon.svg`, Copyright 2026 15dd; retained license in `LICENSES/MIT.txt`; upstream did not supply separate site-emblem/trademark attribution |

The Phase 1 baseline imported only the HXP schemas. The ESJZone/Yamibo release additionally includes the protocol policy schema and attributed icon assets above; no external source implementation or private website response is copied.

## Imported project provenance

This repository's filtered history imports the former `tsuyomi-extensions/` subtree from `Xfire233/Tsuyomi` at checkpoint `09e0cb7326b0310495083bc8eaf8b3a7e89e1420`. That imported material was distributed under Apache-2.0. Its historical notices and the verbatim Apache-2.0 text remain in this repository; those Apache grants are not revoked by the current AGPL-3.0-only derivative scope. See `EXTRACTION_PROVENANCE.md`, `NOTICE`, and `LICENSES/Apache-2.0.txt`.
