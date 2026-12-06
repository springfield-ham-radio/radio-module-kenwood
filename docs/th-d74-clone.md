# Kenwood TH-D74 clone protocol

Re-expressed from observed Kenwood MCP-D74 / clone-mode behavior. Not a copy of CHIRP source.

Outside clone mode, the PC port speaks Kenwood CAT. The config sets `capabilities.liveControl` and a band-indexed Kenwood `cat` profile (`FQ` with band prefix, `BC`, `MD`, `PC`, `VM`, two VFOs). That profile was measured on a TH-D74 at firmware 1.05 (`ID TH-D74`, bare `FQ`/`MD`/`PC` return `?`).

HamBench live CAT does **not** yet use the new `bandIndexed`, `bandModes`, `vfoModeCommand`, and `vfoModes` keys. **ham-radio-ui** needs matching session support in a separate PR before band-aware frequency, mode, power, and VFO/memory state work end-to-end. Older HamBench builds ignore unknown `cat` keys, so installing this driver is safe before the UI lands. Clone read/write is unaffected.

## Radio setup

- Menu **980** = **COM** + **AF/IF Output** (clone/CAT on the USB CDC port). Power-cycle the radio after changing this menu.
- Turn **KISS** off before clone or CAT: press **F**, then **LIST**, and disable KISS if it is on. The radio ignores PC commands while KISS is on.

## APRS and Packet (Monitor and KISS)

Same micro-USB port as clone and CAT. HamBench reads `capabilities.aprsReceive` and the `aprs` block from the installed driver ([ADR 0002](adr/0002-th-d74-aprs-kiss.md); HamBench [ADR 0025](https://github.com/springfield-ham-radio/ham-radio-ui/pull/241)). Driver **1.44.0** sets `aprs.mode` `monitor` so **Monitor only** uses menu **580** Raw Packets; **APRS (KISS)** keeps the manual KISS path below.

- Menu **980** = COM + AF/IF Output (not Mass Storage).
- Menu **982** PC Output (APRS) = USB. Menu **580** PC Output = **Raw Packets** (not Waypoints) for the passive monitor. Manual B5A-1253-00 section 14-21: APRS PC output pauses while KISS or DV/DR mode is on and resumes when that mode ends. Hardware testing found menu 580 output only when DTR and RTS are asserted; driver `aprs.dtr` and `aprs.rts` are `asserted` for Monitor only (requires a HamBench build that applies those aprs block fields).
- **KISS:** Menu **983** PC Input/Output (KISS) = USB. The KISS chapter says “Menu 903”; on the radio the menu is **983**. Menu **506** Data Band = the band tuned to 144.390 (A or B). Menu **505** Data Speed = **1200** for on-air APRS (USB CDC stays **9600** for KISS and monitor text). Press **[F]**, then **[LIST]** until KISS ON. KISS Connect writes nothing. Disconnect sends KISS exit `C0 FF C0` once (manual-verified). DTR and RTS stay asserted with flow control off for KISS.
- Turn KISS off before Monitor only, CAT, or clone if the radio is still in KISS mode.

## Serial

- Default menu baud **9600 8N1** (9600, 19200, 38400, or 57600)
- Hardware **RTS/CTS** on (macOS USB CDC)
- **DTR** and **RTS** asserted (`serialConfig.dtr` / `serialConfig.rts`: true)
- After `0M PROGRAM`, the host switches to **57600** for the block transfer. There is **no** inbound sync byte on a TH-D74; send `R` immediately after the baud change.

## Session

1. `\r\r` → `?\r?\r` (wake; the config consumes this reply before `ID`)
2. `ID\r` → `ID TH-D74\r`
3. `0M PROGRAM\r` → `0M\r` (often 0.5–1 s; config timeout 3 s)
4. Set host baud to 57600 (no extra byte to discard)
5. For block index `i` in **0 .. 1954** (1955 blocks; image size `0x7A300` = 500480 bytes, end address **500479**):
   - Read: `R` + `u16be(i)` + `u16be(0)` → `W` + `u16be(i)` + `u16be(0)` + 256 bytes → host sends `0x06` and **waits for the radio’s `0x06` ack** (up to 250 ms) before sending the next `R`. The radio’s ack is sometimes **late**; when it arrives after that wait, it appears as a leading `0x06` on the **next** block’s `W` reply (`06 W …`). The driver config sets `read.ready` to `0x06` so that byte is consumed before the next frame—**fallback only** when the ready missed the ack wait (pipelined ack recovery, same pattern as UV-5R clone); the host should receive the ready within the ack timeout, not rely on prefix handling. On Windows, USB CDC latency can push ack-to-ready times to the 45–49 ms range and occasionally past 50 ms; the old 50 ms maximum wait let a late ready look like a prefix on the next block and caused the host to send `R` early, which the radio dropped ([ADR 0003](adr/0003-th-d74-clone-ack-timeout.md)). The 250 ms value is a maximum; fast hosts are not slowed.
   - Write: `W` + `u16be(i)` + `u16be(0 if size==256 else size)` + payload → radio replies `0x06`
6. Write skips blocks **1953** and **1954** (addresses `0x7A100`–`0x7A2FF`, inclusive byte range 499968–500479), matching CHIRP upload defaults.
7. `E` leaves programming mode (no reply)

## Image layout (radio addresses)

| Region | Address | Notes |
| --- | --- | --- |
| Flags | `0x2000` | Clone image region is larger; this map binds **1101** flag slots (indices **0–1100**) |
| Memories | `0x4000` | Clone image region is larger; **1101** channel records in the usual 6-per-256-byte group layout |
| Names | `0x10000` | Clone image region is larger; **1101** × 16-byte name slots for indices **0–1100** |
| Group names | `0x14800` | names[1152..] — 30 groups |

Memory `n` is at group `n / 6`, slot `n % 6`. Occupied flag `used`: `0xFF` empty, `0` below 150 MHz, `1` below 400 MHz, `2` otherwise.

This module maps regular memories **0–999** plus **101 special channel slots** at indices **1000–1100**. Index **1101** and above (WX weather channels in CHIRP) are **not** mapped.

### Special channels (indices 1000–1100)

Scan-edge memories and the priority (Pri) channel use the same 40-byte record, 4-byte flags, and 16-byte name layout as programmed memories 0–999. HamBench labels them via `channelBindings.specials` (`start: 1000`, labels `L0`, `U0`, … `L49`, `U49`, `Pri`). See [ham-radio-docs ADR 0013](https://github.com/springfield-ham-radio/ham-radio-docs/blob/main/docs/developer/adr/0013-memory-map-special-channels.md).

| Label | Index | Record | Flags | Name |
| --- | --- | --- | --- | --- |
| L0 / U0 (scan-edge pair 0) | 1000 / 1001 | `0xE6A0` / `0xE6C8` | `0x2FA0` / `0x2FA4` | `0x13E80` / `0x13E90` |
| … | … | +40 B per slot | +4 B | +16 B |
| L49 / U49 | 1098 / 1099 | (same 6-per-256 group layout as memories 0–999) | | |
| Pri | 1100 | `0xF750` | `0x3130` | `0x144C0` |

Memory `n` is still at group `n / 6`, slot `n % 6` within the 256-byte block. Bytes `0xE6F0`–`0xE6FF` (pad after U0 in the first special group) stay unmapped. WX (`EXTD_NUMBERS` 1101+) begins after Pri and is not included in this driver.

Installing this driver requires HamBench with bundled `@springfield/ham-radio-api` **≥ 18.6.0** (`minApiVersion`). The labeled **Special channels** section in the channels UI needs a HamBench build that includes [ADR 0030](https://github.com/springfield-ham-radio/ham-radio-ui/pull/259) ([UI PR 259](https://github.com/springfield-ham-radio/ham-radio-ui/pull/259)); an app that only satisfies the API floor can load the map without that section until that UI lands.

## Menu settings (absolute image offsets)

These are the first radio-wide settings. Bytes outside the fields below are not part of the map. `0x038C` is a read/change counter: it advances on every clone read (TH-D74A diffs Nov 23–24, 2026 saw `0x06` → `0x10` → `0x23`) and on menu edits, so it stays unmapped. The driver config `capture.ignore` lists `0x038C` for HamBench's menu-capture wizard so diffs skip that byte. The operating-state region `0x0300`–`0x03FF` stays unmapped, including session H live FM state at `0x039E` (selected FM index), `0x039F` (unexplained flag), and `0x03A0`–`0x03A3` (current Hz). Menu 103 FM Narrow does not persist across restart or clone read; it appears only live in Band A operating state at `0x0309`, so it is not mapped here. Menu 104 is not mapped because the radio does not persist it. The byte at `0x1010` stays unmapped (it held `0x01` in the Nov 27, 2026 Priority Scan menu capture and is not this menu).

Each settings field has `section`, `sectionOrder`, and `subgroup`. `section` is the radio's top-level menu category (`TX/RX`, `Memory`, `Audio File`, `GPS`, `APRS`, `Digital`, `FM Broadcasting`, `Configuration`). `sectionOrder` is that category's hundred (1 for the 100s, 3 for Audio File, 4 for GPS, 5 for APRS, 6 for Digital, 7 for FM Broadcasting, 9 for Configuration). `subgroup` is the id of the radio group inside that category (`rx`, `beacon-tx`, `display`). The declared `groups` array uses the same ids, with `label` set to the name the radio shows (`RX`, `Beacon TX Control`, `Display`) and nested groups listed in menu order. The table below still shows the full `Category - Group` path. Memory group names have no menu number and no subgroup. Their section is `Memory` with order 2, so they sit at the top of that page. APRS My Callsign is menu 500 (verified on the radio, October 31, 2026).

| Menu | Section | Offset | Storage |
| --- | --- | --- | --- |
| 610 My Callsign (in use) | Digital - TX/RX | `0x2B0` | `0` Registration 1 through `5` Registration 6 |
| 610 My Callsign records | Digital - TX/RX | `0x2B1`–`0x2F8` | Six registrations, 12 bytes each: 8 ASCII callsign space-padded, then 4 ASCII memo space-padded. Slot 1 at `0x2B1`. Unused slot is 12 zero bytes. `0x2F9` is `0xFF` filler |
| 611 TX Message | Digital - TX/RX | `0x1A60` | `0` Off, `1`–`5` Message 1 through Message 5 |
| 611 TX Message text | Digital - TX/RX | `0x1A61`–`0x1AC4` | Five 20-byte ASCII records, stride 20, NUL-padded. Empty is 20 zero bytes |
| 612 Direct Reply | Digital - TX/RX | `0x1A00` | `0` Off, `1` On |
| 613 Auto Reply Timing | Digital - TX/RX | `0x1A01` | `0` Immediate, `1` 5 sec, `2` 10 sec, `3` 20 sec, `4` 30 sec, `5` 60 sec. Measured `0` and `2` |
| 614 Data TX End Timing | Digital - TX/RX | `0x1A02` | `0` Off, `1` 0.5 sec, `2` 1 sec, `3` 1.5 sec, `4` 2 sec. Measured `0` and `3` |
| 615 EMR Volume Level | Digital - TX/RX | `0x1A03` | Raw `1`–`50`. Measured 25 = `0x19`, 30 = `0x1E` |
| 616 RX AFC | Digital - TX/RX | `0x1A04` | `0` Off, `1` On |
| 617 FM Auto Det. on DV | Digital - TX/RX | `0x1A05` | `0` Off, `1` On |
| 618 Data Frame Output | Digital - TX/RX | `0x1A06` | `0` All, `1` Related to DSQ, `2` DATA Mode. Measured `0` and `2` |
| 630 GPS Info. in Frame | Digital - GPS Data TX | `0x1A0A` | `0` Off, `1` On |
| 631 Sentence | Digital - GPS Data TX | `0x1A0B` | NMEA sentence bitfield. See the bit table below |
| 632 Auto TX | Digital - GPS Data TX | `0x1A0C` | `0` Off, then index into 0.2, 0.5, 1, 2, 3, 5, 10, 20, 30, 60 min. Measured `0` and `3` (1 min) |
| 640 Display Method | Digital - RX Notification | `0x1A0D` | `0` Off, `1` All, `2` Related to DSQ, `3` My Station Only. Measured `1` and `3` |
| 641 Single Display Size | Digital - RX Notification | `0x1A0E` | `0` Half, `1` Entire. Both measured |
| 642 Dual Display Size | Digital - RX Notification | `0x1A0F` | `0` Half, `1` Entire. Both measured |
| 643 Display Hold Time | Digital - RX Notification | `0x1A10` | `0` 0 sec, `1` 3 sec, `2` 5 sec, `3` 10 sec, `4` 20 sec, `5` 30 sec, `6` 60 sec, `7` Infinite. Measured `3` = 10 sec and `5` = 30 sec |
| 644 Callsign Announce | Digital - RX Notification | `0x1A11` | `0` Off, `1` Kerchunk, `2` Except Kerchunk, `3` My Station Only, `4` All. Measured `0` and `4` |
| 645 Standby Beep | Digital - RX Notification | `0x1A12` | `0` Off, `1` On |
| 100 Programmable VFO | TX/RX - RX | `0x0750` | Three 8-byte band rows: lower u32 LE Hz, then upper u32 LE Hz. Lower words store the radio-displayed MHz; upper words store exclusive end (displayed upper + 1 MHz). HamBench upper fields use `ui.storageOffset` −1 MHz so the form matches the radio (stored 174/260/470 displays as 173/259/469). Session I baseline stored 136/174, 216/260, 410/470 MHz. Measured edits: 144 lower 136→137 stored 137; 144 upper radio 173→172 stored 174→173; 430 lower 410→411 stored 411; 430 upper radio 469→468 stored 470→469. `0x0758` (220 lower/upper) not edited 3 Dec 2026. `0x0768`–`0x076F` is `0xFF` filler |
| 101 Beat Shift | TX/RX - RX | `0x1000` | index `0..7` = Type 1 through Type 8 |
| 102 Detect Out Select | TX/RX - RX | `0x1002` | `0` Off (AF), `1` IF, `2` Detect. `0` and `2` measured; `1` follows manual order. IF and Detect are only selectable and functional in Single Band mode with Band B as the operating band |
| 105 WX Alert | TX/RX - RX | `0x1007` | `0` Off, `1` On. TH-D74A only (USA/Canada). Measured on hardware |
| 110 TX Inhibit | TX/RX - TX | `0x1001` | `0` Off, `1` On. Read+write confirmed on hardware (Nov 23, 2026) |
| 111 Time-Out Timer | TX/RX - TX | `0x1003` | index `0..9` = 0.5–5.0 min in 0.5 min steps, `0x0A` = 10 min. Clone images confirm `0x09` = 5 min and `0x0A` = 10 min |
| 112 Mic Sensitivity | TX/RX - TX | `0x1006` | `0x00` High, `0x01` Medium, `0x02` Low |
| 120 SSB High Cut | TX/RX - RX Filter | `0x1008` | `0x00` 2.2 kHz, `0x01` 2.4 kHz, `0x02` 2.6 kHz, `0x03` 2.8 kHz, `0x04` 3.0 kHz |
| 121 CW Width | TX/RX - RX Filter | `0x1009` | `0x00` 0.3 kHz, `0x01` 0.5 kHz, `0x02` 1.0 kHz, `0x03` 1.5 kHz, `0x04` 2.0 kHz |
| 122 AM High Cut | TX/RX - RX Filter | `0x100A` | `0x00` 3.0 kHz, `0x01` 4.5 kHz, `0x02` 6.0 kHz, `0x03` 7.5 kHz |
| 130 Scan Resume (analog) | TX/RX - Scan | `0x100C` | `0` Time, `1` Carrier, `2` Seek |
| 131 Resume (Digital) | TX/RX - Scan | `0x100D` | `0` Time, `1` Carrier, `2` Seek |
| 132 Time Restart | TX/RX - Scan | `0x100E` | Raw seconds, 1–10 |
| 133 Carrier Restart | TX/RX - Scan | `0x100F` | Raw seconds, 1–10 |
| 134 Priority Scan | TX/RX - Scan | `0x1011` | `0` Off, `1` On. Measured on K5FAR's TH-D74A (Nov 27, 2026): `0x00` → `0x01`. Restore verified. The radio only allows On when Pri holds a Band B RX frequency (manual p. 9-4); not selectable in Single band A, with FM radio mode (Menu 700) On, or with WX alert (Menu 105) On |
| 135 Scan Auto Backlight | TX/RX - Scan | `0x1012` | `0` Off, `1` On |
| 136 Auto Weather Scan | TX/RX - Scan | `0x1013` | `0` Off, `1` 15 min, `2` 30 min, `3` 60 min. TH-D74A only (USA/Canada). Hardware read diff on K5FAR's TH-D74A (Nov 23, 2026): `0x00` → `0x02` when set from Off to 30 min. Manual p. 24-1 matches the radio; the p. 6-2 menu table erroneously lists Off/On |
| 141 Auto Offset | TX/RX - Repeater | `0x1018` | `0` Off, `1` On. Measured by switching the menu from On to Off |
| 142 CALL Key | TX/RX - Repeater | `0x1019` | `0` CALL, `1` 1750 Hz |
| 143 1750Hz TX Hold | TX/RX - Repeater | `0x101A` | `0` Off, `1` On |
| 150 VOX | TX/RX - VOX | `0x101B` | `0` Off, `1` On |
| 151 VOX Gain | TX/RX - VOX | `0x101C` | Raw level, 0–9 |
| 152 VOX Delay | TX/RX - VOX | `0x101D` | index `0..6` = 250, 500, 750, 1000, 1500, 2000, 3000 ms |
| 153 TX on Busy | TX/RX - VOX | `0x101E` | `0` Off, `1` On |
| 160 DTMF Encode Speed | TX/RX - DTMF | `0x101F` | `0` 50 ms, `1` 100 ms, `2` 150 ms |
| 161 Pause Time | TX/RX - DTMF | `0x1020` | index `0..6` = 100, 250, 500, 750, 1000, 1500, 2000 ms |
| 162 DTMF TX Hold | TX/RX - DTMF | `0x1021` | `0` Off, `1` On |
| 163 DTMF Memory | TX/RX - DTMF | `0x0040` / `0x0100` | 10 channels 0–9. Codes at `0x0040`–`0x00DF`, 10 × 16-byte ASCII NUL-padded (0–9, A–D, `*`, `#`, space pause). Names at `0x0100`–`0x019F`, 10 × 16-byte ASCII NUL-padded. Empty is all `0x00`. `0x00E0`–`0x00FF` is `0xFF` filler and is not mapped. Channel 0 verified (code `123`, name `TEST`). Channels 1–9 use the 16-byte stride inferred from the block |
| 164 EchoLink Memory | TX/RX - DTMF | `0x0200` / `0x0250` | 10 channels 0–9. Codes at `0x0200`–`0x024F`, 8-byte ASCII NUL-padded. Names at `0x0250`–`0x029F`, 8-byte ASCII NUL-padded. Empty is all `0x00`. `0x01A0`–`0x01FF` and `0x02A0`–`0x02AF` are not mapped (`0x01EA` holds a clone framing byte in test images). Menu 610 selector is at `0x02B0`. Channel 0 verified (code `999999`, name `HBEL164`). Channels 1–9 use the 8-byte stride inferred from the block |
| 170 CW Pitch | TX/RX - CW | `0x1024` | `0x01` 500 Hz, `0x04` 800 Hz, and `0x06` 1000 Hz measured. That confirms 100 Hz steps from 400 Hz (`0x00`). The remaining steps follow that confirmed pattern |
| 171 CW Reverse | TX/RX - CW | `0x1026` | `0` Normal, `1` Reverse |
| 180 QSO Log | TX/RX - Others | `0x1027` | `0` Off, `1` On |
| 181 LED Control | TX/RX - Others | `0x1028` | Bitfield. Bit 0 (0x01) RX, bit 1 (0x02) FM Radio. Measured on K5FAR's TH-D74A (Nov 24, 2026): `0x01` default (RX on), `0x03` both on, `0x02` FM Radio only. Bits 2–7 unknown; left unchanged on write |
| 202 Recall Method | Memory - Memory Channel | `0x1030` | `0` All Bands, `1` Current Band |
| 203 Group Link | Memory - Memory Channel | `0x10A0`–`0x10BD` | 30 slots, one byte each. `0xFF` unused; measured `0x01` = GRP-1, `0x05` = GRP-5 (group number, not one-based index). HamBench cannot yet clear an integer field back to `0xFF` from the UI |
| 302 Recording Band | Audio File - Recording File | `0x1031` | `0` A Band, `1` B Band |
| 311 TX Monitor | Audio File - Voice Message | `0x1032` | `1` On, `0` Off |
| 312 Digital Auto Reply | Audio File - Voice Message | `0x1A21` | `0` Off, `1`–`4` Voice Message 1 through Voice Message 4 |
| 700 FM Radio Mode | FM Broadcasting - Basic Settings | `0x1040` | `0` Off, `1` On. Both measured. Menu 710 is only available when this is On (manual p. 21-2) |
| 701 Auto Mute RET. Time | FM Broadcasting - Basic Settings | `0x1041` | Raw seconds 1–10. Measured 1=`0x01`, 3=`0x03` (default), 10=`0x0A`. Values 2–9 inferred |
| 710 FM Radio List | FM Broadcasting - Memory | `0x04CD00` | Ten 24-byte records FM0–FM9. See below |
| 900 Backlight Control | Configuration - Display | `0x1060` | `0` Manual, `1` On, `2` Auto, `3` Auto (DC-IN). Manual menu order is Auto / Auto (DC-IN) / Manual / On; only `0` and `3` were measured |
| 901 Backlight Timer | Configuration - Display | `0x1061` | Raw seconds 3–60. Measured `0x03` = 3 s, `0x0A` = 10 s (default), and `0x3C` = 60 s. The other seconds follow that count and were not measured on their own |
| 902 LCD Brightness | Configuration - Display | `0x1062` | `0x00` Low, `0x01` Medium, `0x02` High |
| 904 Single Band Display | Configuration - Display | `0x1063` | `0` Off, `1` GPS(Altitude), `2` GPS(GS), `3` Date. All measured |
| 905 Meter Type | Configuration - Display | `0x1064` | `0` Type 1, `1` Type 2, `2` Type 3. All measured |
| 906 Background Color | Configuration - Display | `0x1065` | `0` Black, `1` White. Both measured |
| 910 Balance | Configuration - Audio | `0x1066` | Index 0–9 in menu order, not a 0/25/50/75/100 scale. Measured: `0` A:100, B:0; `3` A:100, B:75; `4` A:100, B:100; `8` B:100, A:0; `9` Operation Band Only. `1`, `2`, `5`, `6`, and `7` follow that order and were not measured on their own |
| 911 TX/RX EQ | Configuration - Audio | `0x1067` | RX EQ `0x01`, TX EQ (FM, NFM) `0x02`, TX EQ (DV) `0x04`. Bits 3–7 (`0xF8`) stay as they were. See the bit table below |
| 912 TX EQ Level | Configuration - Audio | `0x1068`–`0x106B` | Four bands (0.4, 0.8, 1.6, 3.2 kHz), each one byte, dB+9, TX range −9..+3. Measured on 0.4 kHz: −9 dB=`0`, 0 dB=`9`, +3 dB=`12`. Other TX bands measured 0 dB=`9` and −9 dB=`0`. Mid levels follow the 1 dB step and were not measured on their own |
| 913 RX EQ Level | Configuration - Audio | `0x106C`–`0x1070` | Five bands (0.4, 0.8, 1.6, 3.2, 6.4 kHz), each one byte, dB+9, RX range −9..+9. Measured on 0.4 kHz: −9 dB=`0`, 0 dB=`9`, +9 dB=`18`. Other RX bands measured 0 dB=`9` and −9 dB=`0`. Mid levels follow the 1 dB step and were not measured on their own. 6.4 kHz is still stored in DV/DR even though the manual says it is not reflected in the received voice |
| 914 Beep | Configuration - Audio | `0x1071` | `0` Off, `1` On |
| 915 Beep Volume | Configuration - Audio | `0x1072` | Level N stored as N−1. Measured L1=`0`, L5=`4` (default), L7=`6`. The others follow that order and were not measured on their own |
| 916 Voice Guidance | Configuration - Audio | `0x1073` | `0` Off, `1` Manual, `2` Auto1, `3` Auto2. All measured |
| 917 Voice Guidance Vol. | Configuration - Audio | `0x1074` | Level N stored as N−1. Measured L1=`0`, L5=`4`, L7=`6`. The others follow that order and were not measured on their own |
| 918 USB Audio Out. Lvl. | Configuration - Audio | `0x1075` | Level N stored as N−1. Measured L1=`0` and L7=`6`. The others, including Level 5, follow that order and were not measured on their own |
| 920 Battery Saver | Configuration - Battery | `0x1076` | index `0..9` = Off, 0.2, 0.4, 0.6, 0.8, 1.0, 2.0, 3.0, 4.0, 5.0 s |
| 921 Auto Power Off | Configuration - Battery | `0x1077` | `0` Off, `1` 15 min, `2` 30 min, `3` 60 min |
| 930 Bluetooth | Configuration - Bluetooth | `0x1078` | `0` Off, `1` On. Both measured |
| 936 Auto Connect | Configuration - Bluetooth | `0x1079` | `0` Off, `1` On. Both measured. Manual default is On |
| 940 PF1 Key | Configuration - Auxiliary | `0x107A` | Unified function code. Transceiver list through M.IN (`0`–`30`); does not offer Screen Capture through DOWN. Baseline Balance=`10` |
| 941 PF2 Key | Configuration - Auxiliary | `0x107B` | Same table. Baseline GPS=`11` |
| 942 PF1 (Mic) | Configuration - Auxiliary | `0x107C` | Same table plus microphone suffix through DOWN (`0`–`55`); M.IN is not offered (`30` skipped). Baseline A/B=`34` |
| 943 PF2 (Mic) | Configuration - Auxiliary | `0x107D` | Same table. Baseline VFO=`35` |
| 944 PF3 (Mic) | Configuration - Auxiliary | `0x107E` | Same table. Baseline MR=`36` |
| 945 Cursor Shift | Configuration - Auxiliary | `0x107F` | `0x00` Off, `0x01` 1.0 s, `0x02` 1.5 s, `0x03` 2.0 s |
| 946 Secret Access Code | Configuration - Auxiliary | `0x1080`–`0x1082` | Three ASCII digit fields (`0`–`9` each): hundreds at `0x1080`, tens at `0x1081`, ones at `0x1082` (factory `000`). TH-D74A only; DTMF prefix for wireless control. Byte `0x1083` stays `0x24` and is not part of this menu |
| 960 Keys Lock Type | Configuration - Lock | `0x1084` | Key Lock `0x01`, Frequency Lock `0x02`, both `0x03`. Bits 2–7 (`0xFC`) stay as they were. See the bit table below. Value `0` was not measured |
| 961 DTMF Keys Lock | Configuration - Lock | `0x1085` | `0` Off, `1` On |
| 962 Mic Keys Lock | Configuration - Lock | `0x1086` | `0` Off, `1` On |
| 963 Volume Lock | Configuration - Lock | `0x1087` | `0` Off, `1` On. Turning On also changed unmapped `0x000B` |
| 970 Speed/Distance | Configuration - Units | `0x1088` | `0x00` mi/h, `0x01` km/h, `0x02` knots. The manual's printed order depends on the region and does not match these bytes |
| 971 Altitude/Rain | Configuration - Units | `0x1089` | `0` feet, inch; `1` m, mm. Both measured |
| 972 Temperature | Configuration - Units | `0x108A` | `0` °F, `1` °C. Both measured |
| 973 Lat/Long | Configuration - Units | `0x108B` | `0` dd°mm.mm', `1` dd°mm'ss.s". Both measured |
| 974 Grid Square Format | Configuration - Units | `0x108C` | `0` Maidenhead Grid, `1` SAR Grid (CONV), `2` SAR Grid (CELL). All measured |
| 981 PC Output(GPS) | Configuration - Interface | `0x108E` | `0` USB, `1` Bluetooth |
| 982 PC Output(APRS) | Configuration - Interface | `0x108F` | `0` USB, `1` Bluetooth |
| 983 KISS | Configuration - Interface | `0x1090` | `0` USB, `1` Bluetooth |
| 984 DV/DR | Configuration - Interface | `0x1091` | `0` USB, `1` Bluetooth |
| 990 Language | Configuration - System | `0x1092` | `0` English, `1` Japanese. Baseline English |
| 903 Power-on Message | Configuration - Display | `0x10C0` | 16 ASCII. Edited text is NUL-padded. A clone image stored trailing spaces (`0x20`) at `0x10CA`–`0x10CB`; an unchanged write keeps those bytes |
| 400 Built-in GPS | GPS - Basic Settings | `0x1100` | `0` Off, `1` On |
| 401 My Position (in use) | GPS - Basic Settings | `0x11C0` | `0`–`4` My Position 1–5, `5` GPS. `1`–`3` inferred. Not the manual's printed order |
| 401 My Position records | GPS - Basic Settings | `0x1120`, `0x1140`, `0x1160`, `0x1180`, `0x11A0` | Five 32-byte slots. See below |
| 402 Position Ambiguity | GPS - Basic Settings | `0x1101` | `0` Off, `1` 1-Digit, `4` 4-Digit. `2` and `3` inferred |
| 403 Operating Mode | GPS - Basic Settings | `0x1102` | `0` Normal, `1` GPS Receiver. Both measured. GPS Receiver changed no other image byte; USB stayed connected |
| 404 Battery Saver | GPS - Basic Settings | `0x1103` | `0` Off, `1` 1 min, `5` Auto. `2`/`3`/`4` are 2/4/8 min, inferred |
| 405 PC Output | GPS - Basic Settings | `0x1104` | `0` Off, `1` On. Both measured |
| 406 Sentence | GPS - Basic Settings | `0x1105` | Bitfield. Factory `0x11`. See the GPS sentence bit table below |
| 410 Track Log | GPS - Track Log | `0x1106` | `0` Off, `1` On |
| 412 Record Method | GPS - Track Log | `0x1108` | `0` Time, `1` Distance, `2` Beacon |
| 413 Interval | GPS - Track Log | `0x1110` | `u16` LE seconds, 2–1800. Default 10 is `0x000A`. 1800 inferred |
| 414 Distance | GPS - Track Log | `0x1112` | `u16` LE hundredths of the menu 970 unit, 1–999 |
| 500 APRS My Callsign | APRS - Basic Settings | `0x1200` | 6 ASCII, NUL-padded |
| 500 APRS SSID | APRS - Basic Settings | `0x1206` | 3 ASCII, NUL-padded, literal suffix such as `-7` |
| 501 Icon | APRS - Basic Settings | `0x1367` | 2 ASCII, table character then symbol code. The choice list shows the manual icon name. Radio is `\Y` and RV is `/R`. A code that is not in the list is left unchanged |
| 502 Position Comment | APRS - Basic Settings | `0x1222` | `2` In Service and `4` Committed were measured. The rest follow the manual list. See below |
| 503 Status Text | APRS - Basic Settings | `0x122F` | In-use slot, then five text records. `0` Text 1 and `1` Text 2 were measured. See below |
| 504 Packet Path | APRS - Basic Settings | `0x1375` | In-use path, then New-N, Relay, Region, and three Others paths. `0` New-N and `2` Region were measured. See below |
| 505 Data Speed | APRS - Basic Settings | `0x120C` | `0` 1200 bps, `1` 9600 bps |
| 506 Data Band | APRS - Basic Settings | `0x120B` | `0` Band A, `1` Band B |
| 507 DCD Sense | APRS - Basic Settings | `0x120D` | `0` Busy, `1` Detect Data, `2` Off |
| 508 TX Delay | APRS - Basic Settings | `0x120F` | index `0..7` = 100, 150, 200, 300, 400, 500, 750, 1000 ms. Measured 200 ms = 2 and 500 ms = 5 |
| 509 APRS Lock | APRS - Basic Settings | `0x120A` | Frequency `0x01`, PTT `0x02`, APRS Key `0x04`. Bits 3–7 stay as they were. See the bit table below |
| 510 Method | APRS - Beacon TX Control | `0x136A` | `0` Manual, `1` PTT. The manual also lists Auto and SmartBeaconing; `2` and `3` follow that order and were not measured |
| 511 Initial Interval | APRS - Beacon TX Control | `0x136B` | index `0..9` = 0.2, 0.5, 1, 2, 3, 5, 10, 20, 30, 60 min. Measured 1 min = 2 and 10 min = 6 |
| 512 Decay Algorithm | APRS - Beacon TX Control | `0x136C` | `0` Off, `1` On |
| 513 Prop. Pathing | APRS - Beacon TX Control | `0x136D` | `0` Off, `1` On |
| 514 Speed | APRS - Beacon TX Control | `0x1220` | `0` Off, `1` On. Includes speed in the beacon |
| 515 Altitude | APRS - Beacon TX Control | `0x1221` | `0` Off, `1` On. Includes altitude in the beacon |
| 516 Object | APRS - Beacon TX Control | `0x1900` | Three 64-byte records at `0x1900`, `0x1940`, and `0x1980`. Same layout in each. `0x19C0` is not mapped. See below |
| 520 QSY Info. in Status | APRS - QSY Information | `0x1361` | `0` Off, `1` On. Measured by switching the menu from Off to On |
| 521 Tone/Narrow | APRS - QSY Information | `0x1362` | `0` Off, `1` On. Measured by switching the menu from Off to On |
| 522 Shift/Offset | APRS - QSY Information | `0x1363` | `0` Off, `1` On |
| 523 QSY Limit Distance | APRS - QSY Information | `0x1364` | Tens of miles. `0` Off, `246` = 2460 mi. Manual steps Off, then 10 through 2500 |
| 530 Low Speed | APRS - SmartBeaconing | `0x136E` | Raw speed, manual range 2–30 (default 5). The unit is mile/h, km/h, or knots from Menu 970. Baseline `0x05` matches the default. This byte was not measured |
| 530 High Speed | APRS - SmartBeaconing | `0x136F` | Raw speed, manual range 2–90 (default 70). Same unit as Low Speed. Baseline `0x46` matches the default. This byte was not measured |
| 531 Slow Rate | APRS - SmartBeaconing | `0x1370` | Raw minutes, manual range 1–100 (default 30) |
| 532 Fast Rate | APRS - SmartBeaconing | `0x1371` | Raw seconds, manual range 10–180 (default 120). Measured on K5FAR's TH-D74A (Nov 27, 2026): `0x78` (120) changed to `0x6E` (110) |
| 533 Turn Angle | APRS - SmartBeaconing | `0x1372` | Raw degrees, manual range 5–90 (default 28). Measured on K5FAR's TH-D74A (Nov 27, 2026): `0x1C` (28) changed to `0x28` (40) |
| 534 Turn Slope | APRS - SmartBeaconing | `0x1373` | Raw count, manual range 1–255 in units of 10 degrees per speed unit (default 26). Baseline `0x1A` matches the default. This byte was not measured |
| 535 Turn Time | APRS - SmartBeaconing | `0x1374` | Raw seconds, manual range 5–180 (default 60). Baseline `0x3C` matches the default. This byte was not measured |
| 540 Waypoint Format | APRS - Waypoint | `0x1213` | `0` NMEA, `1` MAGELLAN, `2` KENWOOD. `0` and `2` were measured; `1` follows the manual order |
| 541 Waypoint Length | APRS - Waypoint | `0x1214` | Stores the character count (not a menu index): 6-Char = `6`, 7-Char = `7`, 8-Char = `8` (inferred), 9-Char = `9` |
| 542 Waypoint Output | APRS - Waypoint | `0x1215` | `0` All, `1` Local, `2` Filtered, all measured |
| 550 Position Limit | APRS - Packet Filter | `0x1365` | Tens of miles. `0` Off, `248` = 2480 mi. Manual steps Off, then 10 through 2500 |
| 551 Filter Type | APRS - Packet Filter | `0x1366` | Seven checkboxes in bits 0–6. All on is `0x7F`. Bit 7 is unused. See the bit table below |
| 560 User Phrase | APRS - Message | `0x1500` | 20 records, stride 32 bytes (entry 20 at `0x1760`). 32 ASCII each, NUL-padded; empty is all NUL; a full 32 characters has no terminator |
| 561 Auto Reply | APRS - Message | `0x14B0` | `0` Off, `1` On, both measured |
| 562 Reply To | APRS - Message | `0x14F5`–`0x14FD` | 9 ASCII NUL-padded; callsign with wildcard `*` allowed |
| 563 Reply Delay Time | APRS - Message | `0x14B1` | `0` 0 s (inferred), `1` 10 s, `2` 20 s (inferred), `3` 30 s (inferred), `4` 60 s |
| 564 Reply Message Text | APRS - Message | `0x14B2`–`0x14E3` | 50 ASCII NUL-padded; no terminator at full length |
| 570 RX Beep | APRS - Notification | `0x185E` | REVERSED from manual list: `0` All, `1` All New (inferred), `2` Mine (inferred), `3` Message Only, `4` Off |
| 571 TX Beep | APRS - Notification | `0x185F` | `0` Off, `1` On, both measured |
| 572 Special Call | APRS - Notification | `0x1860`–`0x1868` | 9 ASCII NUL-padded |
| 573 Display Area | APRS - Notification | `0x1869` | REVERSED: `0` One Line, `1` Entire Display, `2` Entire Always, all measured |
| 574 Interrupt Time | APRS - Notification | `0x186A` | `0` 3 s, `1` 5 s (inferred), `2` 10 s, `3` 20 s (inferred), `4` 30 s (inferred), `5` 60 s (inferred), `6` Infinite |
| 575 APRS Voice | APRS - Notification | `0x1219` | `0` Off, `1` On, both measured |
| 580 PC Output | APRS - Others | `0x1216` | `0` Off, `1` Raw Packets, `2` Waypoints, all measured |
| 581 Network | APRS - Others | `0x1460` | `0` APRS[APK004], `1` Altnet. Altnet text: `0x1461`–`0x1466`, 6 ASCII NUL-padded (a 6-character string measured). Radio seeds `A` when Altnet is selected with empty text; switching back to APRS leaves the text |
| 582 Voice Alert | APRS - Others | `0x121A` | `0` Off, `1` On, `2` RX Only, all measured |
| 583 VA Frequency | APRS - Others | `0x121B` | 0-based index into the 50-tone CTCSS table (`67.0 Hz`=`0`, `100.0 Hz`=`12`, `254.1 Hz`=`49` measured; rest inferred as tone number minus 1) |
| 584 Message Group Code | APRS - Others | `0x1800`–`0x183A` | Comma-separated ASCII, NUL-padded, 59 bytes (inferred; ends before 585 at `0x183B`). Factory `ALL,QST,CQ,KWD` |
| 585 Bulletin Group Code | APRS - Others | `0x183B` | 35 ASCII, NUL-padded. Empty is 35 zero bytes. Up to 6 codes of 5 characters, separated by commas |

`0x120E`, the byte between DCD Sense (`0x120D`) and TX Delay (`0x120F`), stays unmapped. So do `0x1217`–`0x1218`, `0x14E4`–`0x14F4` (zeros between reply message and reply-to), `0x14FE`–`0x14FF` and `0x1780`–`0x17FF` (`0xFF` filler after user phrases), `0x1467`–`0x146B`, and `0x038C` (volatile counter). Menu 580 Raw Packets output for passive USB monitoring is described under APRS and Packet (KISS) above; persistent PC output is menu 580 at `0x1216`.

Menu 541 Length stores the waypoint name size as a raw character count at `0x1214`, not as a zero-based menu index. Measured images use `6`, `7`, and `9` for 6-Char, 7-Char, and 9-Char. `8` for 8-Char follows that pattern and was not measured on its own.

Menu 560 User Phrase is 20 records of 32 bytes at `0x1500`, stride 32, through phrase 20 at `0x1760`. Empty phrase storage is 32 zero bytes. Edited text is NUL-padded. A full 32-character phrase occupies the slot with no NUL terminator.

Menu 561 Auto Reply is `0x14B0`. Reply delay is `0x14B1`. Reply message text is 50 bytes at `0x14B2` through `0x14E3`. Reply To callsign is nine bytes at `0x14F5` through `0x14FD`. Bytes between message and callsign (`0x14E4`–`0x14F4`) and after callsign (`0x14FE`–`0x14FF`) stay unmapped.

Menus 570 RX Beep and 573 Display Area store EEPROM values in the reverse of the manual’s on-screen choice order. Menu 574 Interrupt Time measured `0` = 3 s, `2` = 10 s, and `6` = Infinite; the other steps follow manual order and were not measured on their own.

Menu 581 Network type is `0x1460`. Altnet text is a separate six-byte field at `0x1461` through `0x1466` and does not share the type byte. A 6-character string was measured on the radio. The radio seeds `A` when Altnet is selected with empty text; switching back to APRS leaves the stored text unchanged.

Menu 584 Message Group Code is mapped as 59 bytes at `0x1800` through `0x183A`, ending immediately before bulletin group at `0x183B`. The width is inferred from that adjacency. Factory text is `ALL,QST,CQ,KWD`.

Digital menus **610** through **618**, **630** through **632**, and **640** through **645** were measured on a borrowed TH-D74 with HamBench's menu capture wizard on **November 27–28, 2026**. Each step changed one byte aside from the ignored counter at `0x038C`.

Menus **100** and **203** were measured on Bryan's TH-D74A with HamBench's menu capture wizard on **December 3, 2026**. Clean steps isolated each menu aside from the ignored counter at `0x038C`. Menu **100** edits touched only the 8-byte rows at `0x0750` (144 MHz band) and `0x0760` (430 MHz band); the `0x0758` row (220 MHz) was inferred from factory bytes, not edited. Collateral changes in `0x0300`–`0x03FF` are live VFO mirrors and stay unmapped. Menu **203** wrote `0x01` and `0x05` at `0x10A0` and `0x10A1`. Menu **140** (session I, same day) moved live VFO and working-copy offsets only: on 145 MHz, edits changed `0x0304` (VFO A live) and `0x0404` (working copy) and did not touch `0x0694`; on the 430 MHz VFO, edits changed `0x0634` and `0x032C` (VFO B live). The four-record table at `0x0600` is radio-owned working state. Follow-up on **3 Dec 2026** (America/Chicago) showed HamBench clone writes there (e.g. 700000 Hz at `0x0694`) revert on exit from clone mode; the front-panel menu follows those live offsets, not durable bytes in the `0x0600` table.

FM menus **700**, **701**, and **710** were measured on a TH-D74A with HamBench's menu capture wizard on **December 1, 2026** (session **H**). Baseline and steps 1–5 used map 1.22.0; step 6 and restore used 1.23.0; the 700/701/710 regions were unmapped in both. The restore verified `matchesBaseline`. Steps 1–2 isolated menu **701** and menu **700** respectively; step 3 turned **700** On and also moved `0x1041` from `0x0A` (10 sec) back to `0x03` (3 sec), aside from the ignored counter at `0x038C`. That `0x1041` change may be a radio side effect or a snapshot coincidence. Later steps mapped **710** aside from the counter. Byte `0x1042`, filler `0x1033`–`0x103F` (`0x1031` is menu 302), and bytes `0x1043`–`0x105F` stay unmapped.

Audio File menus **302**, **312**, and **301** were measured on Bryan's TH-D74A with HamBench's menu capture wizard on **December 4, 2026** (HamBench 3.31.2, driver 1.41.0 / map 1.25.0 at capture time; capture file `Kenwood_kenwood-th-d74_20261204T223306.hmenucap`). Baseline bytes `0x1028`–`0x1040` were `01 FF FF FF FF FF FF FF 00 00 01 FF FF FF FF FF FF FF FF FF FF FF FF FF 00` (`0x1030` = 00 menu 202, `0x1031` = 00 menu 302 factory A Band, `0x1032` = 01 menu 311). Baseline `0x1A21` = 00 (menu 312 Off). Menu **302** B Band changed only `0x1031` from `0x00` to `0x01`. Menu **312** walked Voice Message 1, 2, 3, and 4, then back to Off, as plain indexes `1`–`4` then `0` at `0x1A21`; all four voice messages were selectable. Menu **301** Recording Off→On changed no clone bytes (does not persist in the image; stays unmapped like menu 103). Bytes `0x1033`–`0x103F` never changed. Only `0x038C` moved otherwise. The restore verified `matchesBaseline`.

Menu 710 FM Radio List is ten records of 24 bytes at `0x04CD00`, stride `0x18`. Per record: `+0x00` little-endian uint32 frequency in Hz; `+0x04` occupancy (`0x00` used, `0xFF` empty; only `0x00` measured on used slots); `+0x05` 16-byte ASCII name NUL-padded; `+0x15`–`+0x17` `0xFF` padding stay unmapped. Empty slot is `FF FF FF FF FF` + 16×`0x00` + `FF FF FF` (not all `0xFF`). Measured FM0 88.1 MHz / TEST0, FM1 101.1 MHz / TEST1, FM9 107.9 MHz / ABCDEFGHIJKLMNOP (16 characters, no NUL). FM2–FM8 stayed empty.

Configuration menus **901**, **904**, **911**, **915**, and **971** through **973** were measured on Bryan's TH-D74A with HamBench's menu capture wizard on **November 29, 2026** (driver 1.34.0, map 1.18.0 at capture time). Each step changed one byte aside from the ignored counter at `0x038C`. Menu 970 stays one byte at `0x1088`; **971** through **973** occupy `0x1089` through `0x108B`, each its own menu byte.

Configuration menus **905**, **906**, **910**, **916** through **918**, **930**, **936**, **960**, **962**, **963**, **974**, and **981** through **984** were measured on a TH-D74A with HamBench's menu capture wizard on **November 29, 2026** (sessions 9A and 9B). Each step changed mapped bytes aside from the ignored counter at `0x038C`. Turning menu **963** Volume Lock On also changed unmapped `0x000B` (`00` to `1F` in session 9B). Bytes `0x1083` and `0x108D` stay unmapped; `0x108D` is not menu 980. Menu **980** USB Function is not mapped because Mass Storage drops the clone COM port.

Menu **946** Secret Access Code was measured on K5FAR's TH-D74A with HamBench's menu capture wizard on **December 4, 2026** (3:33–3:37 PM America/Chicago; HamBench 3.31.2, driver 1.41.0 / map 1.25.0 at capture time). Baseline bytes `0x1078`–`0x1083` were `00 01 0A 0B 22 23 24 00 30 30 30 24` (code `000`). Setting **946** to `100` changed only `0x1080` from `0x30` to `0x31`; `010` changed `0x1080` from `0x31` to `0x30` and `0x1081` from `0x30` to `0x31`; `001` changed `0x1081` from `0x31` to `0x30` and `0x1082` from `0x30` to `0x31`. PF-key bytes `0x107A`–`0x107F` did not change. The restore verified `matchesBaseline`. Only `0x038C` was ignored.

Configuration menus **912**, **913**, **940** through **944**, and **990** were measured on a TH-D74A with HamBench's menu capture wizard on **November 29 through December 1, 2026** (sessions 9C, 9D, and 9F). Menu **911** TX/RX EQ enable bits were left off and were not changed. Menu **942** was walked on **December 1, 2026** to label every selectable PF function code shared by menus **940** through **944**. The five PF keys share one unified code table at `0x107A` through `0x107E`.

Menus **940** and **941** offer the transceiver list through M.IN (codes `0`–`30`) and do not offer Screen Capture through DOWN. Menus **942** through **944** offer the shared list plus the microphone-only suffix through DOWN (`0`–`55`) and do not offer M.IN (code `30` is unused on those keys). Unused codes `0x05`, `0x17`, `0x19`, `0x1A`, and on mic keys also `0x1E` (M.IN) and `0x2B`, appear in EEPROM but have no item in the radio list.

| Byte | Label | Offered on |
| --- | --- | --- |
| 0 | Recording | 940–944 |
| 1–4 | Voice Message 1–4 | 940–944 |
| 5 | (unused) | — |
| 6 | Voice Guidance | 940–944 |
| 7 | Battery Level | 940–944 |
| 8 | VOX | 940–944 |
| 9 | Group Name | 940–944 |
| 10 | Balance | 940–944 |
| 11 | GPS | 940–944 |
| 12 | Track Log | 940–944 |
| 13 | SQL | 940–944 |
| 14 | SHIFT | 940–944 |
| 15 | STEP | 940–944 |
| 16 | LOW | 940–944 |
| 17 | Key Lock | 940–944 |
| 18 | Lockout | 940–944 |
| 19 | M>V | 940–944 |
| 20 | T.SEL | 940–944 |
| 21 | NEW | 940–944 |
| 22 | Voice Alert | 940–944 |
| 23 | (unused) | — |
| 24 | LCD Brightness | 940–944 |
| 25–26 | (unused) | — |
| 27 | DTMF CH0 | 940–944 |
| 28 | EchoLink CH0 | 940–944 |
| 29 | 1750Hz Tone | 940–944 |
| 30 | M.IN | 940–941 only |
| 31 | Screen Capture | 942–944 |
| 32 | MODE | 942–944 |
| 33 | MENU | 942–944 |
| 34 | A/B | 942–944 |
| 35 | VFO | 942–944 |
| 36 | MR | 942–944 |
| 37 | CALL | 942–944 |
| 38 | MSG | 942–944 |
| 39 | LIST | 942–944 |
| 40 | BCON | 942–944 |
| 41 | REV | 942–944 |
| 42 | TONE | 942–944 |
| 43 | (unused) | — |
| 44 | MHz | 942–944 |
| 45 | MARK | 942–944 |
| 46 | DUAL | 942–944 |
| 47 | APRS | 942–944 |
| 48 | OBJ | 942–944 |
| 49 | ATT | 942–944 |
| 50 | FINE | 942–944 |
| 51 | POS | 942–944 |
| 52 | BAND | 942–944 |
| 53 | MONI | 942–944 |
| 54 | UP | 942–944 |
| 55 | DOWN | 942–944 |

Menu 610 My Callsign is the in-use registration at `0x2B0` plus six records of 12 bytes starting at `0x2B1`. Registration 1 uses `0x2B1`–`0x2BC` (the original single callsign/memo mapping). Registration 2 is at `0x2BD`, stride 12, through registration 6 at `0x2ED`–`0x2F8`. Unused registration storage is 12 zero bytes. Bytes from `0x2F9` are `0xFF` filler and stay unmapped.

Menu 611 TX Message is the in-use selector at `0x1A60` plus five 20-byte ASCII texts at `0x1A61`, stride 20, through `0x1AC4`. Empty text is 20 zero bytes. Edited text is NUL-padded. Menu 312 Digital Auto Reply is `0x1A21`. Bytes `0x1A07` through `0x1A09`, `0x1A13` through `0x1A20`, `0x1A22` through `0x1A5F`, and after `0x1AC4` stay unmapped.

Menu 631 bits, from the manual list $GPGGA, $GPGLL, $GPGSA, $GPGSV, $GPRMC, $GPVTG. Turning $GPGGA and $GPRMC on measured `0x01` and `0x10`. The other four masks follow the same order and were not measured on their own. Bits 6 and 7 are left unchanged. The manual allows at most four sentences at once; the map does not enforce that on write.

| Bit | Mask | Sentence | Source |
| --- | --- | --- | --- |
| 0 | `0x01` | $GPGGA | Measured |
| 1 | `0x02` | $GPGLL | Assumed |
| 2 | `0x04` | $GPGSA | Assumed |
| 3 | `0x08` | $GPGSV | Assumed |
| 4 | `0x10` | $GPRMC | Measured |
| 5 | `0x20` | $GPVTG | Assumed |
| 6–7 | `0xC0` | Reserved | Left unchanged |

GPS menus **400** through **414** (except **411** Clear Track Log) were measured on a TH-D74A with HamBench's menu capture wizard. Session **G** on **December 1, 2026** measured **403** Operating Mode at `0x1102` and **405** PC Output at `0x1104`; the restore verified `matchesBaseline`, and each byte moved on its own step aside from the ignored counter at `0x038C`. Baselines were 403 Normal and 405 Off. The 405 On image was the capture that next set **403** to GPS Receiver. Byte `0x1107` stayed `0x00` in every image. On **November 29, 2026**, sessions A–C mapped **400** Built-in GPS, **401** My Position (in-use source and five records), **402** Position Ambiguity, **404** Battery Saver, **406** Sentence, and **410** Track Log, **412** Record Method, **413** Interval, and **414** Distance; only My Position record 1 was edited. Records 2–5 use the same layout at `0x1140`, `0x1160`, `0x1180`, and `0x11A0`; the 32-byte stride is inferred from five identical factory records and the in-use selector at `0x11C0`.

Menu 401 My Position is the in-use source at `0x11C0` plus five records starting at `0x1120`. Registration order in EEPROM is My Position 1 through 5 as values `0` through `4`, then GPS as `5`, not the manual's printed order (GPS first). Each record is 32 bytes on a 32-byte stride. Offsets below are relative to each record base. Altitude is a little-endian uint16 in meters at `+0x00`, even when menu 971 shows feet (for example 31 m displays as 102 ft and 305 m as 1001 ft). Bytes at `+0x02` and `+0x03` stay unmapped. Latitude is degrees at `+0x04`, whole minutes at `+0x05`, and fractional minutes at `+0x06`–`+0x07` as a little-endian uint16 in 1/10000 minute. Longitude is degrees at `+0x08`, whole minutes at `+0x09`, and fractional minutes at `+0x0A`–`+0x0B`. The hemisphere byte is at `+0x0C`; see the bit table below. Byte at `+0x0D` stays unmapped. The name is 8 ASCII at `+0x0E`, NUL-padded. Measured record 1: altitude `31 01` = 305 m, latitude `1E 0C 48 0D` = 30° 12.34' N, longitude `61 38 78 1E` = 97° 56.78', hemisphere `0x0B` N/W, name `54 45 53 54` = TEST plus four NULs. Bytes from `+0x16` through `+0x1F` are `0xFF` filler and stay unmapped.

Menu 401 My Position `+0x0C` bits use the same layout as menu 516 object `+0x08`. Record 1 was measured on Nov 29, 2026 while changing hemispheres. Bits `0x03` and `0xF0` stay as they were.

| Mask | Hemisphere |
| --- | --- |
| `0x04` | Latitude (0 = N, 1 = S) |
| `0x08` | Longitude (0 = E, 1 = W) |
| `0x03` | Unknown. Left unchanged |
| `0xF0` | Unknown. Left unchanged |

Measured samples on My Position 1: `0x0B` is N/W, `0x0F` is S/W, and `0x07` is S/E.

Menu 406 sentence bits at `0x1105`. All six sentence checkboxes were measured on their own. This TH-D74A Sentence list has six checkboxes, all mapped at `0x1105`, and has no `$GPZDA` sentence. Bits 6 and 7 (`0xC0`) stay as they were. Factory default is `0x11` ($GPGGA and $GPRMC).

| Bit | Mask | Sentence |
| --- | --- | --- |
| 0 | `0x01` | $GPGGA |
| 1 | `0x02` | $GPGLL |
| 2 | `0x04` | $GPGSA |
| 3 | `0x08` | $GPGSV |
| 4 | `0x10` | $GPRMC |
| 5 | `0x20` | $GPVTG |
| 6–7 | `0xC0` | Reserved. Left unchanged |

Byte `0x1107`, filler at `0x1109`–`0x110F`, and bytes after menu 414 starting at `0x1114` stay unmapped.

Menu 502 Position Comment is one byte at `0x1222`. `2` In Service and `4` Committed were measured. The other values follow the manual list and were not measured on their own: `0` Off Duty, `1` Enroute, `3` Returning, `5` Special, `6` Priority, `7` through `13` Custom 0 through Custom 6, and `14` Emergency.

Menu 503 Status Text is the in-use slot at `0x122F` plus five records. `0` is Text 1 and `1` is Text 2, both measured. `2` Text 3, `3` Text 4, and `4` Text 5 follow that order and were not measured. Each record's text is 42 ASCII, zero-padded. Text 1 starts at `0x1230`, Text 2 at `0x1260`, Text 3 at `0x1290`, Text 4 at `0x12C0`, and Text 5 at `0x1300`. Text 5 skips the `0x12F0` row, which is `0xFF` filler and is not mapped. Measured Text 2 is ABCD at `0x1260`. Measured Text 5 is TEST5 at `0x1300`. TX Rate is the byte at the text start plus `0x2A` (`0x125A`, `0x128A`, `0x12BA`, `0x12EA`, `0x132A`): `0` Off, and `1` through `8` are 1/1 through 1/8. `2` is 1/2 and `4` is 1/4, both measured. The other steps follow that order. Each record is its own struct. Every text and TX Rate field sets `ui.record` to `{id: "aprs-status-text", index, label: "Status Text N"}`. Display order inside a tab is Text, then TX Rate. Bytes after each TX Rate byte stay unmapped. `0x038C` stays unmapped.

Menu 504 Packet Path is the in-use type at `0x1375` plus the fields for each path. `0` is New-N and `2` is Region, both measured. `1` Relay, `3` Others1, `4` Others2, and `5` Others3 follow the manual order and were not measured. New-N WIDE1-1 is `0x1376`: `1` On and `0` Off, both measured. New-N Total Hops is `0x1377`, the hop count 0 through 7. `2` and `3` were measured. Relay RELAY is `0x1378` and the byte is inverted: `0` is On and `1` is Off, both measured. Relay Total Hops is `0x1379`, 0 through 7. `2` and `5` were measured. Region ABBR is 5 ASCII at `0x137A`, zero-padded. Measured TSTRG is stored there. Region Total Hops is `0x137F`, 0 through 7. `2` and `6` were measured. Others1 path is 79 ASCII at `0x1380`, through `0x13CE`, zero-padded. Measured TSTP1 is stored there. Others2 path is at `0x13CF` and Others3 path is at `0x1400`. The manual allows 79 characters. The measured images are zero through `0x13EB` and `0x141C`, then `0xFF` filler (`0x13EC` and `0x141D`). Others2 and Others3 are mapped as 29 bytes, only that zero region. A 79-character path for Others2 or Others3 was not measured, and those fields do not extend into the filler. Each path is its own struct. Every field except the in-use type sets `ui.record` to `{id: "aprs-packet-path", index, label}` with labels New-N, Relay, Region, Others1, Others2, and Others3. The in-use type stays outside the tabs. `0x038C` stays unmapped.

Menu 516 Object is three records of 64 bytes. Object 1 is at `0x1900`. Object 2 is at `0x1940` and object 3 is at `0x1980`. Those two offsets come from the same stride in a hardware dump: the records match, and objects 2 and 3 hold the factory pattern. Object 1 was verified by a clone diff. Offsets below are relative to each record. Latitude is degrees at `+0x00`, whole minutes at `+0x01`, and fractional minutes at `+0x02`–`+0x03`. Longitude is degrees at `+0x04`, whole minutes at `+0x05`, and fractional minutes at `+0x06`–`+0x07`. Each fraction is a little-endian uint16 in units of 1/10000 minute. Measured object 1 latitude 30° 12.34' is `1E 0C 48 0D` (`0x0D48` = 3400). Measured longitude 97° 45.67' is `61 2D 2C 1A` (`0x1A2C` = 6700). The hemisphere byte is at `+0x08`, between the longitude fraction and the name. See the bit table below. The name is 9 ASCII at `+0x09`, NUL-padded. Empty is 9 zero bytes. Type at `+0x12` is `0` Live Object and `1` Killed Object, both measured. `2` Live Item and `3` Killed Item follow the manual order and were not measured. Method at `+0x13` is `0` Off and `1` Temp., both measured. `2` Auto (15 min), `3` Auto (30 min), and `4` Auto (60 min) follow the manual order and were not measured. The icon is 2 ASCII at `+0x14`, table character then symbol code, the same list as menu 501. Measured `/E` is Eyeball and `\S` is Satellite. The comment is 42 ASCII at `+0x16`, through `+0x3F`, NUL-padded. Empty is 42 zero bytes. Objects 2 and 3 in the dump are all-zero position, N/W hemispheres (`0x0B` at `+0x08`), empty name, type Live Object, method Temp., icon `/E`, and an empty comment. Each object is its own struct at that address, with the same field order. Every field sets `ui.record` to `{id: "aprs-object", index, label: "Object N"}`. The six position fields and the two hemisphere selects also set `ui.composite` (`objN-lat` / `objN-lon`, kind `coordinate`, fraction scale 10000). Display order inside an object is Name, Type, Method, latitude, longitude, Icon, Comment.

Menu 516 object `+0x08` bits. Object 1 was measured on Nov 22, 2026 by diffing clone reads while changing hemispheres. Objects 2 and 3 use the same layout at `+0x08`. Bits `0x03` and `0xF0` were not measured on their own and stay as they were.

| Mask | Hemisphere |
| --- | --- |
| `0x04` | Latitude (0 = N, 1 = S) |
| `0x08` | Longitude (0 = E, 1 = W) |
| `0x03` | Unknown. Left unchanged |
| `0xF0` | Unknown. Left unchanged |

Measured samples on object 1: `0x0B` is N/W, `0x0F` is S/W, and `0x07` is S/E. `0x19C0`, the byte after object 3, stays unmapped.

#### HamBench coordinate row

EEPROM field order stays position bytes, then `+0x08`, then name and the rest. HamBench tab order follows `ui.order`: Name, Type, Method, then latitude and longitude coordinates, then Icon and Comment (menu 516).

The driver maps hemispheres on `latitudeHemisphere` and `longitudeHemisphere` with `ui.composite.part: "hemisphere"` on `objN-lat` / `objN-lon`. **ham-radio-ui** (as of Nov 2026) only folds `degrees`, `minutes`, and `fraction` into one row (`app/utils/settings-coordinate.ts`). Parts whose `part` is not in that set are left as separate fields, so N/S and E/W show as full-width selects until UI support lands.

Required **ham-radio-ui** work (not this module):

1. Extend `SettingsCoordinatePart` / `PARTS` with `hemisphere`.
2. Teach `fieldComposite()` to accept `part: "hemisphere"`.
3. In `settings-layout.ts`, include hemisphere parts in `SettingsCoordinateCell.parts` so their paths are consumed and they do not render as plain fields.
4. In `SettingsFieldGrid.vue`, add a `USelect` after the minutes input (reuse `DmsCoordinateInput` hemisphere items: lat `N`/`S`, lon `E`/`W`), and wire `editCoordinate` / path updates for the hemisphere enum field (`widget: "select"`).

Until that ships, clone encode/decode and bit preservation in this driver are still correct; only the form layout is cluttered.

Menu 509 bits. Each checkbox was measured on its own. Bits 3–7 are left unchanged.

| Bit | Mask | Lock |
| --- | --- | --- |
| 0 | `0x01` | Frequency |
| 1 | `0x02` | PTT |
| 2 | `0x04` | APRS Key |
| 3–7 | `0xF8` | Unused. Left unchanged |

Menu 911 bits, from the manual list RX EQ, TX EQ (FM, NFM), TX EQ (DV). Each checkbox was measured on its own. Bits 3–7 are left unchanged.

| Bit | Mask | EQ |
| --- | --- | --- |
| 0 | `0x01` | RX EQ |
| 1 | `0x02` | TX EQ (FM, NFM) |
| 2 | `0x04` | TX EQ (DV) |
| 3–7 | `0xF8` | Unused. Left unchanged |

Menu 960 bits, from the manual list Key Lock and Frequency Lock. Each checkbox was measured on its own. Value `0` (neither) was not measured. Bits 2–7 are left unchanged.

| Bit | Mask | Lock |
| --- | --- | --- |
| 0 | `0x01` | Key Lock |
| 1 | `0x02` | Frequency Lock |
| 2–7 | `0xFC` | Unused. Left unchanged |

Menu 551 bits, from the manual list Weather, Digipeater, Mobile, Object, NAVITRA, 1-WAY, Others. Turning Mobile and 1-WAY off cleared `0x04` and `0x20`. That list order from bit 0 puts Mobile on `0x04` and 1-WAY on `0x20`. The other five masks follow the same order and were not measured on their own. Bit 7 stays as it was.

| Bit | Mask | Type | Source |
| --- | --- | --- | --- |
| 0 | `0x01` | Weather | Assumed |
| 1 | `0x02` | Digipeater | Assumed |
| 2 | `0x04` | Mobile | Measured pair, placed by list order |
| 3 | `0x08` | Object | Assumed |
| 4 | `0x10` | NAVITRA | Assumed |
| 5 | `0x20` | 1-WAY | Measured pair, placed by list order |
| 6 | `0x40` | Others | Assumed |
| 7 | `0x80` | Unused | Left unchanged. All seven filters on is `0x7F` |

The following menus are in the TH-D74A/E manual and are not mapped. No clone image in this repo shows which byte each one writes, and a neighboring address is not enough: an earlier public draft put the wrong string at `0x1200` and described `0x1088` as three unit bytes, while measured images show menu 970 alone at `0x1088` and APRS My Callsign at `0x1200`.

| Menu | Manual name | Manual choices | Why it is not mapped |
| --- | --- | --- | --- |
| 103 | FM Narrow | Per manual | Does not persist in the clone image; live in operating state `0x0309` (see above) |
| 104 | — | Per manual | Does not persist in the clone image |
| 411 | Clear Track Log | Per manual | Action; does not persist a setting |
| 619 | Break Call | Per manual | Volatile; does not persist in the clone image |
| 620 | — | Per-band | Lives in operating state `0x0300`–`0x03FF`; resets after reads |
| 621 | — | Per-band | Same operating-state window as menu 620 |
| 140 | Offset Frequency | Per manual | Not mappable via clone: session I edits hit live VFO/working-copy offsets (`0x0304`, `0x032C`, `0x0404`; 430 MHz also `0x0634`), not a durable setting at `0x0694`. The `0x0600` table is radio working state (overwritten when leaving clone mode). HamBench wrote 700000 Hz at `0x0694` and the radio reverted to 600000 after clone exit (Bryan, 3 Dec 2026, America/Chicago) |
| 301 | Recording | Per manual | Does not persist in the clone image (measured 4 Dec 2026: Off→On changed no bytes) |
| 980 | — | Per manual | No measured clone byte in this repo; Mass Storage drops the clone COM port |

APRS SSID is text, not an enum. An enum would write the list index as one byte. The radio stores the characters of the suffix, hyphen included, so a 6-character callsign and a `-15` SSID still fit menu 500, which allows 9 characters. The 3-byte width is inferred from that limit; a two-digit SSID was not measured.

ASCII decode stops at NUL or `0xFF` and trims trailing spaces, then encode fills the rest with one pad byte. Clone images do not follow that. The power-on message at `0x10C0` can end with spaces (`0x20` at `0x10CA`–`0x10CB`) after a NUL, and the D-STAR memo at `0x2B9` can end with a NUL at `0x2BC`. Rewriting those bytes changes a settings image that was not edited. The codec keeps the stored bytes when the decoded text is unchanged. Edited text still uses the field's pad (`0x00` or space). `@springfield/ham-radio-utils` 4.16.1 includes that codec behavior. HamBench has to use 4.16.1 or newer before a radio write preserves the padding.
