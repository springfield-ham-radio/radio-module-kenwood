# Kenwood TM-D710A clone protocol

Re-expressed from observed Kenwood MCP-2A / clone-mode behavior. Not a copy of CHIRP source.

The TM-D710G uses a different clone image and channel record. This module is the **TM-D710 / TM-D710A** (CAT ID `TM-D710`), not the G.

Outside clone mode, the same body **PC** port speaks Kenwood CAT. The config sets `capabilities.liveControl` and a `cat` block (`protocol: kenwood`, `vfoChannel`, `FO`, High/Medium/Low) so HamBench can drive VFOs without model-specific code.

## APRS COM

`capabilities.aprsReceive` and the `aprs` block describe the operation-panel **COM** jack, not this PC port and not `serialConfig`. HamBench reads that JSON from the installed module. See [ADR 0001](adr/0001-tm-d710a-aprs-host.md).

The tested A radio uses menu 528 for COM baud, menu 529 PACKET data band B to hear 144.390 on the host path, and menu 604 OUTPUT only for the passive monitor. Connect listens for `listenMs` (3000). Command text runs `KISS ON` after `cmd:`, then `RESTART` after another `cmd:`. Monitor text without `cmd:` sends three Ctrl+C once. If text continues without `cmd:`, Connect writes `promptNudge` byte 13 once, only after that interrupt. A terminal session observed a fresh `cmd:` after a carriage return at an existing prompt. The manuals do not document that reply. Silence sends three Ctrl+C once, and if it is still silent sends the KISS specification frame `C0 FF C0` once. That frame is not verified by the Kenwood manuals for this radio. Connect does not transmit RF. `aprs.host.flowControl` is `hardware`: host/KISS on this jack requires RTS/CTS. KISS receive was verified only with that setting after `XFLOW OFF`. `defaultFlow` stays `software` for the older dropdown. The driver handles RTS and does not force it low. On 11 Nov 2026 an overnight power-off left this radio in command mode, and the TNC replied `KISS was OFF`. The manuals still do not prove that repeating a power cycle alternates.

TH-F6 does not set `aprsReceive`. TH-D74 sets passive monitor (menu 580) and manual KISS on the USB port ([ADR 0002](adr/0002-th-d74-aprs-kiss.md)). This module has no TM-D710G config, so it does not publish menu 929.

## Serial

- PC port on the **TX/RX body**, not the head Com port
- 9600 8N1 (menu PC baud; 9600, 19200, 38400, or 57600). No mid-session baud switch
- Hardware flow control **off**
- Clone block timeout should be at least 1 s at 9600 baud
- After each accepted clone block, wait **100 ms** before the next `R`/`W`. At 57600 a 50 ms pause still dies in `image_hi` (`0x8000+`); 100 ms is enough. 9600 hides the race by spending ~270 ms on the wire per 256-byte payload.

## Session

1. `ID\r` → `ID TM-D710\r`
2. `0M PROGRAM\r` → `0M\r`
3. For each 256-byte radio address `A` in `0x0000–0x7EFF` and `0x8000–0x9BFF` (skip **block `0x7F`**):
   - Read: `R` + `u16be(A)` + `u8(size)` → `W` + `u16be(A)` + `u8(size)` + payload → send `0x06`, expect `0x06`
   - Write: `W` + `u16be(A)` + `u8(size)` + payload → `0x06`
   - `size` is `0` for a 256-byte block (256 does not fit in one byte)
4. Extra short packets: address `0xFEF0` size `0x10` (16 bytes), then `0xFF00` size `0x90` (144 bytes)
5. `E` leaves programming mode

`$address` is the **byte** address, not a TH-D74-style `$block` index. `$chunkSize` as one byte is `0` for 256-byte blocks.

## Image layout (radio addresses)

| Region | Address | Notes |
| --- | --- | --- |
| Channel flags | `0x0E00` | 1030 × 2 bytes (`band`, `skip`) for MR 0–999, scan edges 1000–1019, and WX 1020–1029. The table ends at `0x160B`. |
| Memories | `0x1700` | 1030 × 16-byte records: 0–999 MR, 1000–1019 scan edges, 1020–1029 WX. Call records C0/C1 stay at `0x5760` / `0x5770` and are not mapped. |
| Names | `0x5800` | 1030 × 8 ASCII, pad `0xFF`: memories and scan edges, then WX names at `0x77E0`–`0x782F`. |
| Radio-wide (`block1`) | `0x0015` | Answerback, current PM, panel lock, 10 MHz mode, mic gain, repeater mode/hold/ID, PC baud, password |
| DTMF memories | `0x0030` / `0x00D0` | 10 × 16-character codes and 10 × 8-character names |
| Repeater ID | `0x0170` | 12 ASCII |
| PM groups 0–5 | `0x0200` | Six × 512-byte profiles. Settings tab shows all six (label `1` = PM0). VFOs at `0x0240`, programmable limits at `0x0300`, power-on at `0x02E0` |
| PM names | `0x7DA0` | 5 × 16 ASCII (PM 1–5, MCP) |
| PM list names | `0xFF00` | 5 × 16 ASCII in the tail packet (`PM 1`–`PM 5` on a stock radio) |
| MCP comment | `0x7DF0` | 32 ASCII |
| APRS | `0x8100` | Menu 600 my callsign (the `-SSID` is stored inside the callsign, for example `KF5UFJ-1`), 6 reserved bytes at `0x8109–0x810E`, Menu 601 `txdelay` at `0x810F` (`100 ms`…`1000 ms`, indices `0..7`). Menu 608 status text is at `0x8314`. Message group is at `0x83f6`. `0x8540` (8 bytes) is reserved/unverified and is not an editable field. |
| Sky Command | `0x8660` | Commander / transporter call signs and CTCSS |
| Hole | `0x7F00–0x7FFF` | Not cloned |
| Tail | `0xFEF0`, `0xFF00` | Trailing image |

Empty memory: first frequency byte `0xFF` (`ul32` `0xFFFFFFFF`). Occupied `band` codes: `0` (118 MHz), `5` (144), `6` (200), `7` (300), `8` (400), `9` (800). Scan skip is a boolean in the flags byte.

Tone flags live in the high nibble of the duplex byte: bit 2 = encode CTCSS, bit 1 = TSQL, bit 0 = DTCS. Kenwood CTCSS list omits 159.8, 165.5, 171.3, 177.3, 183.5, 189.9, 196.6, and 199.5 Hz.

This module maps memories **0–1029** (regular 0–999, scan 1000–1019, weather 1020–1029). Radio-wide settings, **PM0–PM5**, PM0 VFOs and band limits, APRS callsign (SSID stored in the callsign), Menu 601 TX DELAY, Menu 608 status text, message-group, and tail PM names appear on the Settings tab. Unmapped remainder is padding, unknown flags, APRS list buffers, reserved `0x8540`, and the call channels.

### Special channels (indices 1000–1029)

Scan-edge memories and weather channels use the same 16-byte record, 2-byte flags, and 8-byte name layout as programmed memories 0–999. HamBench labels them via `channelBindings.specials` (`start: 1000`, 30 labels `L0`, `U0`, … `L9`, `U9`, `WX1`, … `WX10`). Regular channel capacity is 1000. Scan-limit pairs do not add an L < U check in this driver.

| Label | Index | Record | Flags | Name |
| --- | --- | --- | --- | --- |
| L0 / U0 (scan-edge pair 0) | 1000 / 1001 | `0x5580` / `0x5590` | `0x15D0` / `0x15D2` | `0x7740` / `0x7748` |
| … | … | `0x5580` + 32 × pair, then +16 for the upper limit | +2 B | +8 B |
| L9 / U9 | 1018 / 1019 | `0x56A0` / `0x56B0` | `0x15F4` / `0x15F6` | `0x77D0` / `0x77D8` |
| WX1 | 1020 | `0x56C0` | `0x15F8` | `0x77E0` |
| WX10 | 1029 | `0x5750` | `0x160A` | `0x7828` |

C0/C1 (VHF/UHF call at `0x5760` / `0x5770`) are not mapped yet. Those records have no flag or name bytes, and the current bindings cannot skip flag or name bytes for only some records.
