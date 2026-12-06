# radio-module-kenwood

JSON radio module for Kenwood TH-F6, TH-D74, and TM-D710A.

| Model | Memory | Live CAT |
| --- | --- | --- |
| TH-F6 | Live CAT (`MR` / `MW` / `MNA`) | Yes (`wakeCr`, `FQ`/`FO`) |
| TH-D74 | Clone (256-byte blocks at 57600) | Yes (same PC port) |
| TM-D710A | Clone (256-byte blocks at 9600, body PC port) | Yes (`FO` VFO channel) |

Install from HamBench (**Preferences → Radios**). Each radio is a separate JSON zip on GitHub Releases (`radio-module-<modelId>-<driver version>.zip`), not an npm runtime dependency of the app.

Docs: [Install radios](https://springfield-ham-radio.github.io/ham-radio-docs/guide/install-radios.html) · [Live CAT](https://springfield-ham-radio.github.io/ham-radio-docs/guide/cat.html) · [Protocol DSL](https://springfield-ham-radio.github.io/ham-radio-docs/developer/protocols/dsl.html)

Model notes: [docs/th-f6-live.md](docs/th-f6-live.md), [docs/th-d74-clone.md](docs/th-d74-clone.md), [docs/tm-d710a-clone.md](docs/tm-d710a-clone.md).

TH-D74 menu settings set `ui.section` to the radio's top-level category (`TX/RX`, `APRS`, `Configuration`) and `ui.sectionOrder` to that category's hundred. `ui.subgroup` is the id of the group inside the category. Declared `groups` carry the radio's group label and list those groups in menu order. HamBench sorts the sidebar by `sectionOrder` and does not show menu numbers in the heading.

```bash
yarn pack:release --all
yarn pack:beta kenwood-th-d74
```

`yarn pack:beta` runs `ham-radio-pack-beta` from `@springfield/ham-radio-utils`. `pack:beta <modelId> [n]` builds one handoff zip under `dist-release/` with packed version `<config.version>-beta.<n>` (default `n` is `1`). It does not change tracked configs, write catalog entries, or remove other zips in `dist-release/`. See [Build a beta driver](https://springfield-ham-radio.github.io/ham-radio-docs/developer/beta-driver.html) ([ADR 0010](https://springfield-ham-radio.github.io/ham-radio-docs/developer/adr/0010-local-beta-driver-zips.html)).

`pack:release` writes one zip per `configs/*.json` plus `dist-release/catalog-entries.json` (schema version 3). The release job omits `--all` and uploads a zip only when that radio's driver `version` is newer than an existing `radio-module-<modelId>-<version>.zip`. Retired manufacturer assets such as `radio-module-kenwood-1.11.6.zip` do not count, so the first per-radio release uploads every radio. `downloadUrl` uses the semantic-release tag (`v<repo version>`); the zip name and catalog `version` use the config semver ([ADR 0009](https://springfield-ham-radio.github.io/ham-radio-docs/developer/adr/0009-per-radio-modules.html)).

Clone configs (TH-D74, TM-D710A) set `minApiVersion` `18.3.0` for protocol `onError` cleanup ([ADR 0011](https://springfield-ham-radio.github.io/ham-radio-docs/developer/adr/0011-protocol-onerror.html)); TH-F6 remains `18.0.1`. The repo `package.json` name stays `@springfield/radio-module-kenwood`.

TM-D710A driver `1.16.0` sets `capabilities.aprsReceive` and `aprs.host` for the head COM jack ([ADR 0001](docs/adr/0001-tm-d710a-aprs-host.md)). `aprs.host.flowControl` is `hardware` (RTS/CTS) for host/KISS. Connect detects command mode or KISS from that block. TH-D74 driver `1.44.0` sets `aprs.mode` `monitor` (menu 580 Raw Packets) plus the same manual KISS `aprs.host` on the USB port as clone ([ADR 0002](docs/adr/0002-th-d74-aprs-kiss.md)); HamBench needs [ADR 0025](https://github.com/springfield-ham-radio/ham-radio-ui/pull/241) for the APRS and Packet tabs. TH-F6 does not declare APRS. HamBench uses the installed config and does not inject its D710 compatibility sequence once that flag is present. A local zip from `yarn pack:beta kenwood-tm-d710a` or `kenwood-th-d74` installs with Preferences → Drivers → Install from file. That does not publish a release.

## License

MIT — Copyright (c) 2026 Bryan Hunt. See [LICENSE](LICENSE).
