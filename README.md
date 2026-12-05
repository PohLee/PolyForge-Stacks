# PolyForge Stacks

PolyForge defines development and creative workflows once and exposes them to two execution environments. Paperclip runs the Graph Packs through Core. A local harness can read a portable collection of Markdown workflows, skills, virtual role instructions, policies and templates.

Use a generic agent or sub-agent for each assignment. The local CLI records progress and checks evidence without the Core runner. A virtual role supplies instructions. Human authority, independent execution and external actions need their own evidence.

## Install from a checkout

Use Node.js 24.11 or newer. Build and pack the repository, then run the resulting archive against a target project. Replace the example paths with absolute paths.

~~~sh
npm run build
npm pack
npx --package=/path/polyforge-stacks-1.0.0.tgz polyforge init --project /path/project
~~~

Choose project or global scope, the stacks, and the harness entries. For project Claude discovery include the Claude entry. Invoke /polyforge in a command-capable harness or select the polyforge skill by its native syntax (for example, $polyforge in Codex). Use init or install to configure and update to upgrade. For an offline upgrade run the new archive with update --scope project. Registry commands require an independently published package.

Read the [installation guide](docs/install.md), [execution and operator setup](docs/running.md), [domain checks](docs/domain.md) and [handoff procedure](docs/handoff.md). Stop when required host capabilities are unavailable. No scheduler, external account or private signing key is provisioned.

## Stack catalog

| Selectable stack | Graph Pack | Version | Workflows | Graph versions | Skills | Virtual roles |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| adlc | adlc | 1.0.0 | 22 | 44 | 40 | 10 |
| adlc-creative | creative-team | 1.0.0 | 23 | 26 | 30 | 14 |

There is no Marketing Pack or historical Pack catalog. Individual workflow versions identify contracts, including different entry paths used by Core. They have their own numbering.

## Build without Core

Use Node.js 24.11 or later. The portable build has no external dependencies.

```sh
npm run build
npm run check
npm run test:portable
npm run test:archive
```

Open `dist/portable/adlc/README.md` or `dist/portable/adlc-creative/README.md`. The serialized Graph projection is `dist/graphs.json`. Generated files stay out of version control. A build checks the reviewed lock and never updates it automatically.

## Verify with Core

Check out [Paperclip-PolyForge-Graph](https://github.com/PohLee/Paperclip-PolyForge-Graph) next to this repository. Install Core's dependencies there. The integration baseline is Core 0.8.12. Run `npm test` here for the domain and integration tests. In Core, run `npm run build` and `npm test`. Core verifies the Stacks lock before embedding its catalog and trusted host adapters. The packaged worker can run without the sibling checkout.

The public Graph entry is [index.mjs](index.mjs). The [architecture guide](docs/architecture.md) explains edits, validation, G1, review diversity and remaining host boundaries.

See [creative assurance methods](docs/creative-assurance.md) and [verification and limits](docs/verification.md). The [earlier baseline](docs/phase-02-verification.md) records the initial projection tests.

## Contributions and licensing

Write source, comments, prompts, examples, documentation and tests in English. Preserve external attribution and international input behavior. The script check flags common untranslated text. Review prose for language and meaning.

The root [GPL v3 license](LICENSE) remains in place. The ADLC and Creative material derived from PolyForge Graph Packs retains its [LGPL 2.1 license](shared/LICENSE). The source baseline was commit `c3d4a0b` plus the local ADLC updates, including sandboxed execution. See the [Creative notices](shared/adlc-creative-team/third-party-notices.md) and licenses under its sources directory. Retain applicable notices when redistributing derived files. This repository is private in npm configuration pending a distribution review.
