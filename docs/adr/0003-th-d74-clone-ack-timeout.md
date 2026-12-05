# TH-D74 clone read ack timeout for Windows USB CDC

**Status:** accepted
**Date:** 2026-12-04
**Related:** [TH-D74 clone protocol](../th-d74-clone.md)

## Context

TH-D74 clone read runs 1955 blocks at 57600 baud after `0M PROGRAM`. Each block: host sends `R`, radio replies `W` + data, host sends `0x06`, then waits for the radio’s `0x06` before the next `R`. The driver config also sets `read.ready` to `0x06` so a late ready byte can appear as a prefix on the next `W` frame; `@springfield/ham-radio-driver` `ReadExecutor` can recover via `prefixNext` when that happens.

On Windows, Read from Radio failed mid-image while macOS succeeded. A serial log showed the block loop healthy (341 blocks at ~50 ms per block), then after one block’s ACK the radio’s ready `0x06` arrived after the 50 ms ack timeout. The executor treated that as recoverable, sent the next `R` early, the radio dropped it and emitted only a lone `0x06`, and the read aborted on the 5000 ms expect timeout. Timing on Windows showed 18 of 338 ack-to-ready intervals in the 45–49 ms range, consistent with USB CDC latency on that host.

## Decision

- Raise only the TH-D74 **read** loop `ack.timeout` from **50** to **250** ms in `configs/kenwood-th-d74.json` (driver **1.43.1**).
- Leave the write loop unchanged (per-block `expect: 0x06` only, no `ack` object).
- Leave TM-D710A and TH-F6 configs unchanged (TM-D710A read `ack` has no explicit timeout; TH-F6 has no clone ack).
- Do not change HamBench or `ReadExecutor`; this is a driver timing ceiling only.

## Consequences

- Fast hosts still proceed as soon as the ready byte arrives; 250 ms is a maximum wait, not a per-block delay.
- A ready arriving after 250 ms can still hit the `prefixNext` path; further increases would be driver-only if field logs show that edge.
- Operators on slow Windows CDC paths are expected to complete full-image reads without changing cable or menu settings, pending a Windows hardware read.
