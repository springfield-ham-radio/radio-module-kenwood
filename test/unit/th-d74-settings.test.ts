import { type RadioModelId, type RadioMemoryConfig, type RadioMemoryMap } from '@springfield/ham-radio-api';
import { createMemoryMapCodec } from '@springfield/ham-radio-utils';
import { collectMemoryMapUiGroups } from '@springfield/ham-radio-utils/dist/memory/memory-map-ui.js';
import { MockLogLayer } from 'loglayer';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const rootDirectory = join(dirname(fileURLToPath(import.meta.url)), '../..');

function loadThD74() {
  const memoryMap = JSON.parse(readFileSync(join(rootDirectory, 'src/shared/memory-maps/th-d74-settings.json'), 'utf8')) as RadioMemoryMap;
  const radioConfig = JSON.parse(readFileSync(join(rootDirectory, 'configs/kenwood-th-d74.json'), 'utf8')) as {
    version: string;
    memoryConfig: RadioMemoryConfig;
    id: { model: string };
  };

  return {
    memoryMap,
    memoryConfig: radioConfig.memoryConfig,
    modelId: radioConfig.id.model as RadioModelId,
    version: radioConfig.version,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function writeAscii(contents: Uint8Array, offset: number, text: string, length: number, pad: number): void {
  const bytes = Buffer.from(text, 'ascii');

  for (let index = 0; index < length; index += 1) {
    contents[offset + index] = index < bytes.length ? bytes[index]! : pad;
  }
}

function parseSeek(seek: string | number): number {
  if (typeof seek === 'number') {
    return seek;
  }

  return Number.parseInt(seek, seek.trim().toLowerCase().startsWith('0x') ? 16 : 10);
}

function bufferSize(memoryConfig: RadioMemoryConfig): number {
  return Math.max(...Object.values(memoryConfig.segments).map((segment) => segment.endAddress)) + 1;
}

function writeLittleEndian32(contents: Uint8Array, offset: number, hz: number): void {
  contents[offset] = hz & 0xff;
  contents[offset + 1] = (hz >> 8) & 0xff;
  contents[offset + 2] = (hz >> 16) & 0xff;
  contents[offset + 3] = (hz >> 24) & 0xff;
}

const DIGITAL_SCALAR_SEEDS = [
  0x02b0, 0x1a00, 0x1a01, 0x1a02, 0x1a03, 0x1a04, 0x1a05, 0x1a06, 0x1a0a, 0x1a0b, 0x1a0c, 0x1a0d, 0x1a0e, 0x1a0f,
  0x1a10, 0x1a11, 0x1a12, 0x1a21, 0x1a60,
] as const;

function primeDigitalMenuScalars(contents: Uint8Array): void {
  for (const offset of DIGITAL_SCALAR_SEEDS) {
    contents[offset] = offset === 0x1a03 ? 0x19 : 0;
  }
  contents.fill(0, 0x02bd, 0x02f9);
  contents.fill(0, 0x1a61, 0x1a61 + 100);
}

describe('TH-D74 menu settings', () => {
  const { memoryMap, memoryConfig, modelId, version } = loadThD74();

  it('bumps the driver config for the added menus', () => {
    expect(version).toBe('1.43.0');
    expect(memoryMap.version).toBe('1.27.0');
  });

  it('round-trips menus 302 and 312 from the 4 Dec 2026 Bryan capture bytes', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    const baselineWindow = [
      0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xff, 0xff, 0xff, 0xff, 0xff, 0x00,
    ] as const;
    for (let index = 0; index < baselineWindow.length; index += 1) {
      contents[0x1028 + index] = baselineWindow[index]!;
    }
    contents[0x1a21] = 0x00;

    const decodedBaseline = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(decodedBaseline.settings).recordingBand).band).toBe('A Band');
    expect(asRecord(asRecord(decodedBaseline.settings).txMonitor).monitor).toBe(true);
    expect(asRecord(asRecord(decodedBaseline.settings).digitalAutoReply).message).toBe('Off');

    const bandSamples = [
      { band: 'B Band', raw: 0x01 },
      { band: 'A Band', raw: 0x00 },
    ] as const;
    for (const sample of bandSamples) {
      const decoded = codec.decode({ contents, radioModel: modelId });
      asRecord(asRecord(decoded.settings).recordingBand).band = sample.band;
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1031]).toBe(sample.raw);
      expect(codec.decode({ contents: encoded.contents, radioModel: modelId }).settings.recordingBand.band).toBe(
        sample.band,
      );
      contents.set(encoded.contents);
    }

    const messageSamples = [
      { message: 'Voice Message 1', raw: 1 },
      { message: 'Voice Message 2', raw: 2 },
      { message: 'Voice Message 3', raw: 3 },
      { message: 'Voice Message 4', raw: 4 },
      { message: 'Off', raw: 0 },
    ] as const;
    for (const sample of messageSamples) {
      const decoded = codec.decode({ contents, radioModel: modelId });
      asRecord(asRecord(decoded.settings).digitalAutoReply).message = sample.message;
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1a21]).toBe(sample.raw);
      expect(codec.decode({ contents: encoded.contents, radioModel: modelId }).settings.digitalAutoReply.message).toBe(
        sample.message,
      );
      contents.set(encoded.contents);
    }
  });

  it('round-trips menu 946 Secret Access Code ASCII digits from the 4 Dec 2026 capture', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const secretStruct = memoryMap.structs.find((struct) => struct.id === 'secretAccessCode');
    const digitChoices = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
    for (const field of secretStruct?.fields ?? []) {
      const choices =
        (field.value as { choices?: Array<{ label: string; value: string }> } | undefined)?.choices ?? [];
      expect(field.ui?.widget).toBe('select');
      expect(choices.map((choice) => choice.value)).toEqual([...digitChoices]);
      expect(choices.map((choice) => choice.label)).toEqual([...digitChoices]);
    }

    const contents = new Uint8Array(500480).fill(0xff);
    const baseline = [
      0x00, 0x01, 0x0a, 0x0b, 0x22, 0x23, 0x24, 0x00, 0x30, 0x30, 0x30, 0x24,
    ] as const;
    for (let index = 0; index < baseline.length; index += 1) {
      contents[0x1078 + index] = baseline[index];
    }

    const decodedBaseline = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(decodedBaseline.settings).secretAccessCode)).toMatchObject({
      hundreds: '0',
      tens: '0',
      ones: '0',
    });

    const samples = [
      { code: '100', bytes: [0x31, 0x30, 0x30] as const },
      { code: '010', bytes: [0x30, 0x31, 0x30] as const },
      { code: '001', bytes: [0x30, 0x30, 0x31] as const },
      { code: '000', bytes: [0x30, 0x30, 0x30] as const },
    ] as const;

    for (const sample of samples) {
      const decoded = codec.decode({ contents, radioModel: modelId });
      const settings = asRecord(decoded.settings);
      const secret = asRecord(settings.secretAccessCode);
      secret.hundreds = sample.code[0];
      secret.tens = sample.code[1];
      secret.ones = sample.code[2];
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1080]).toBe(sample.bytes[0]);
      expect(encoded.contents[0x1081]).toBe(sample.bytes[1]);
      expect(encoded.contents[0x1082]).toBe(sample.bytes[2]);
      expect(encoded.contents[0x1083]).toBe(0x24);
      const roundTrip = codec.decode({ contents: encoded.contents, radioModel: modelId });
      const roundSecret = asRecord(asRecord(roundTrip.settings).secretAccessCode);
      expect(`${roundSecret.hundreds}${roundSecret.tens}${roundSecret.ones}`).toBe(sample.code);
      contents.set(encoded.contents);
    }
  });

  it('names each menu setting with the radio category and group', () => {
    function place(menu: number): { section: string; order: number; subgroup: string; label: string } {
      const rows: Array<{ from: number; to: number; section: string; order: number; subgroup: string; label: string }> = [
        { from: 100, to: 105, section: 'TX/RX', order: 1, subgroup: 'rx', label: 'RX' },
        { from: 110, to: 119, section: 'TX/RX', order: 1, subgroup: 'tx', label: 'TX' },
        { from: 120, to: 129, section: 'TX/RX', order: 1, subgroup: 'rx-filter', label: 'RX Filter' },
        { from: 130, to: 139, section: 'TX/RX', order: 1, subgroup: 'scan', label: 'Scan' },
        { from: 140, to: 149, section: 'TX/RX', order: 1, subgroup: 'repeater', label: 'Repeater' },
        { from: 150, to: 159, section: 'TX/RX', order: 1, subgroup: 'vox', label: 'VOX' },
        { from: 160, to: 169, section: 'TX/RX', order: 1, subgroup: 'dtmf', label: 'DTMF' },
        { from: 170, to: 179, section: 'TX/RX', order: 1, subgroup: 'cw', label: 'CW' },
        { from: 180, to: 189, section: 'TX/RX', order: 1, subgroup: 'others', label: 'Others' },
        { from: 200, to: 209, section: 'Memory', order: 2, subgroup: 'memory-channel', label: 'Memory Channel' },
        { from: 300, to: 309, section: 'Audio File', order: 3, subgroup: 'recording-file', label: 'Recording File' },
        { from: 310, to: 319, section: 'Audio File', order: 3, subgroup: 'voice-message', label: 'Voice Message' },
        { from: 400, to: 406, section: 'GPS', order: 4, subgroup: 'basic-settings', label: 'Basic Settings' },
        { from: 410, to: 414, section: 'GPS', order: 4, subgroup: 'track-log', label: 'Track Log' },
        { from: 500, to: 509, section: 'APRS', order: 5, subgroup: 'basic-settings', label: 'Basic Settings' },
        { from: 510, to: 516, section: 'APRS', order: 5, subgroup: 'beacon-tx', label: 'Beacon TX Control' },
        { from: 520, to: 529, section: 'APRS', order: 5, subgroup: 'qsy', label: 'QSY Information' },
        { from: 530, to: 539, section: 'APRS', order: 5, subgroup: 'smartbeaconing', label: 'SmartBeaconing' },
        { from: 540, to: 549, section: 'APRS', order: 5, subgroup: 'waypoint', label: 'Waypoint' },
        { from: 550, to: 559, section: 'APRS', order: 5, subgroup: 'packet-filter', label: 'Packet Filter' },
        { from: 560, to: 569, section: 'APRS', order: 5, subgroup: 'message', label: 'Message' },
        { from: 570, to: 579, section: 'APRS', order: 5, subgroup: 'notification', label: 'Notification' },
        { from: 580, to: 589, section: 'APRS', order: 5, subgroup: 'others', label: 'Others' },
        { from: 610, to: 618, section: 'Digital', order: 6, subgroup: 'tx-rx', label: 'TX/RX' },
        { from: 630, to: 632, section: 'Digital', order: 6, subgroup: 'gps-data-tx', label: 'GPS Data TX' },
        { from: 640, to: 645, section: 'Digital', order: 6, subgroup: 'rx-notification', label: 'RX Notification' },
        { from: 700, to: 709, section: 'FM Broadcasting', order: 7, subgroup: 'basic-settings', label: 'Basic Settings' },
        { from: 710, to: 719, section: 'FM Broadcasting', order: 7, subgroup: 'memory', label: 'Memory' },
        { from: 900, to: 909, section: 'Configuration', order: 9, subgroup: 'display', label: 'Display' },
        { from: 910, to: 919, section: 'Configuration', order: 9, subgroup: 'audio', label: 'Audio' },
        { from: 920, to: 929, section: 'Configuration', order: 9, subgroup: 'battery', label: 'Battery' },
        { from: 930, to: 939, section: 'Configuration', order: 9, subgroup: 'bluetooth', label: 'Bluetooth' },
        { from: 940, to: 949, section: 'Configuration', order: 9, subgroup: 'auxiliary', label: 'Auxiliary' },
        { from: 960, to: 969, section: 'Configuration', order: 9, subgroup: 'lock', label: 'Lock' },
        { from: 970, to: 979, section: 'Configuration', order: 9, subgroup: 'units', label: 'Units' },
        { from: 980, to: 989, section: 'Configuration', order: 9, subgroup: 'interface', label: 'Interface' },
        { from: 990, to: 999, section: 'Configuration', order: 9, subgroup: 'system', label: 'System' },
      ];
      const match = rows.find((row) => menu >= row.from && menu <= row.to);
      if (!match) {
        throw new Error(`unmapped menu ${menu}`);
      }
      return match;
    }

    const declared = new Map<string, Map<string, string>>();
    for (const group of memoryMap.groups ?? []) {
      const nested = new Map<string, string>();
      for (const subgroup of group.groups ?? []) {
        nested.set(subgroup.id, subgroup.label);
      }
      declared.set(group.id, nested);
    }

    const subgroupMenus = new Map<string, number>();
    const seen = new Map<number, string>();
    let previousMenu = 0;

    for (const struct of memoryMap.structs) {
      const menus = struct.fields
        .map((field) => (field.ui as { menu?: { number: number } } | undefined)?.menu?.number)
        .filter((menu): menu is number => typeof menu === 'number');

      if (menus.length > 0) {
        const menu = Math.min(...menus);
        expect(menu, struct.id).toBeGreaterThanOrEqual(previousMenu);
        previousMenu = menu;
      }

      for (const field of struct.fields) {
        const ui = field.ui as { section?: string; sectionOrder?: number; subgroup?: string; menu?: { number: number }; group?: string; order?: number } | undefined;

        if (!ui) {
          continue;
        }

        if (struct.id === 'groupNames') {
          expect(ui.group).toBe('memory');
          expect(ui.section).toBe('Memory');
          expect(ui.sectionOrder).toBe(2);
          expect(ui.subgroup).toBeUndefined();
          expect(ui.menu).toBeUndefined();
          continue;
        }

        if (ui.group === 'channel' || ui.menu === undefined) {
          expect(ui.section).toBeUndefined();
          expect(ui.sectionOrder).toBeUndefined();
          continue;
        }

        const expected = place(ui.menu.number);
        expect(ui.section, `${struct.id}.${field.id}`).toBe(expected.section);
        expect(ui.sectionOrder, `${struct.id}.${field.id}`).toBe(expected.order);
        expect(ui.subgroup, `${struct.id}.${field.id}`).toBe(expected.subgroup);
        expect(declared.get(ui.group)?.get(ui.subgroup ?? ''), `${struct.id}.${field.id}`).toBe(expected.label);
        expect(ui.order, `${struct.id}.${field.id}`).toBeGreaterThanOrEqual(ui.menu.number * 100);
        const firstMenu = subgroupMenus.get(`${ui.group}/${ui.subgroup}`);
        if (firstMenu === undefined || ui.menu.number < firstMenu) {
          subgroupMenus.set(`${ui.group}/${ui.subgroup}`, ui.menu.number);
        }
        seen.set(ui.menu.number, `${ui.section} / ${expected.label}`);
      }
    }

    for (const group of memoryMap.groups ?? []) {
      let previous = 0;
      for (const subgroup of group.groups ?? []) {
        const menu = subgroupMenus.get(`${group.id}/${subgroup.id}`);
        expect(menu, `${group.id}/${subgroup.id}`).toBeTypeOf('number');
        expect(menu ?? 0, subgroup.label).toBeGreaterThan(previous);
        previous = menu ?? 0;
      }
    }

    expect(seen.get(100)).toBe('TX/RX / RX');
    expect(seen.get(101)).toBe('TX/RX / RX');
    expect(seen.get(203)).toBe('Memory / Memory Channel');
    expect(seen.has(140)).toBe(false);
    expect(seen.get(141)).toBe('TX/RX / Repeater');
    expect(seen.get(180)).toBe('TX/RX / Others');
    expect(seen.get(500)).toBe('APRS / Basic Settings');
    expect(seen.get(502)).toBe('APRS / Basic Settings');
    expect(seen.get(503)).toBe('APRS / Basic Settings');
    expect(seen.get(504)).toBe('APRS / Basic Settings');
    expect(seen.get(510)).toBe('APRS / Beacon TX Control');
    expect(seen.get(516)).toBe('APRS / Beacon TX Control');
    expect(seen.get(520)).toBe('APRS / QSY Information');
    expect(seen.get(521)).toBe('APRS / QSY Information');
    expect(seen.get(522)).toBe('APRS / QSY Information');
    expect(seen.get(541)).toBe('APRS / Waypoint');
    expect(seen.get(551)).toBe('APRS / Packet Filter');
    expect(seen.get(560)).toBe('APRS / Message');
    expect(seen.get(570)).toBe('APRS / Notification');
    expect(seen.get(580)).toBe('APRS / Others');
    expect(seen.get(581)).toBe('APRS / Others');
    expect(seen.get(584)).toBe('APRS / Others');
    expect(seen.get(585)).toBe('APRS / Others');
    expect(seen.get(610)).toBe('Digital / TX/RX');
    expect(seen.get(903)).toBe('Configuration / Display');
    expect(seen.has(104)).toBe(false);
    expect(seen.get(102)).toBe('TX/RX / RX');
    expect(seen.get(105)).toBe('TX/RX / RX');
    expect(seen.get(134)).toBe('TX/RX / Scan');
    expect(seen.get(136)).toBe('TX/RX / Scan');
    expect(seen.get(181)).toBe('TX/RX / Others');
    expect(seen.get(163)).toBe('TX/RX / DTMF');
    expect(seen.get(164)).toBe('TX/RX / DTMF');
    expect(seen.get(530)).toBe('APRS / SmartBeaconing');
    expect(seen.get(532)).toBe('APRS / SmartBeaconing');
    expect(seen.get(535)).toBe('APRS / SmartBeaconing');
    expect(seen.get(901)).toBe('Configuration / Display');
    expect(seen.get(904)).toBe('Configuration / Display');
    expect(seen.get(905)).toBe('Configuration / Display');
    expect(seen.get(906)).toBe('Configuration / Display');
    expect(seen.get(910)).toBe('Configuration / Audio');
    expect(seen.get(911)).toBe('Configuration / Audio');
    expect(seen.get(915)).toBe('Configuration / Audio');
    expect(seen.get(916)).toBe('Configuration / Audio');
    expect(seen.get(930)).toBe('Configuration / Bluetooth');
    expect(seen.get(936)).toBe('Configuration / Bluetooth');
    expect(seen.get(960)).toBe('Configuration / Lock');
    expect(seen.get(962)).toBe('Configuration / Lock');
    expect(seen.get(963)).toBe('Configuration / Lock');
    expect(seen.get(971)).toBe('Configuration / Units');
    expect(seen.get(972)).toBe('Configuration / Units');
    expect(seen.get(973)).toBe('Configuration / Units');
    expect(seen.get(974)).toBe('Configuration / Units');
    expect(seen.get(981)).toBe('Configuration / Interface');
    expect(seen.get(982)).toBe('Configuration / Interface');
    expect(seen.get(983)).toBe('Configuration / Interface');
    expect(seen.get(984)).toBe('Configuration / Interface');
    expect(seen.get(912)).toBe('Configuration / Audio');
    expect(seen.get(913)).toBe('Configuration / Audio');
    expect(seen.get(940)).toBe('Configuration / Auxiliary');
    expect(seen.get(941)).toBe('Configuration / Auxiliary');
    expect(seen.get(942)).toBe('Configuration / Auxiliary');
    expect(seen.get(943)).toBe('Configuration / Auxiliary');
    expect(seen.get(944)).toBe('Configuration / Auxiliary');
    expect(seen.get(946)).toBe('Configuration / Auxiliary');
    expect(seen.get(990)).toBe('Configuration / System');
    expect(seen.get(400)).toBe('GPS / Basic Settings');
    expect(seen.get(401)).toBe('GPS / Basic Settings');
    expect(seen.get(403)).toBe('GPS / Basic Settings');
    expect(seen.get(405)).toBe('GPS / Basic Settings');
    expect(seen.get(406)).toBe('GPS / Basic Settings');
    expect(seen.get(410)).toBe('GPS / Track Log');
    expect(seen.get(700)).toBe('FM Broadcasting / Basic Settings');
    expect(seen.get(701)).toBe('FM Broadcasting / Basic Settings');
    expect(seen.get(710)).toBe('FM Broadcasting / Memory');
    expect(seen.get(302)).toBe('Audio File / Recording File');
    expect(seen.get(312)).toBe('Audio File / Voice Message');

    const programmableVfoLimits = memoryMap.structs.find((struct) => struct.id === 'programmableVfoLimits');
    const upperLimitHz = programmableVfoLimits?.fields.find((field) => field.id === 'upperLimitHz');
    expect(upperLimitHz?.ui).toMatchObject({
      scale: 1_000_000,
      storageOffset: -1_000_000,
    });
    const lowerLimitHz = programmableVfoLimits?.fields.find((field) => field.id === 'lowerLimitHz');
    expect(lowerLimitHz?.ui?.storageOffset).toBeUndefined();

    const fmRadioList = memoryMap.structs.find((struct) => struct.id === 'fmRadioList');
    const fmFreq = fmRadioList?.fields.find((field) => field.id === 'freq');
    expect(fmFreq?.value).toMatchObject({ kind: 'integer', min: 76_000_000, max: 108_000_000 });
    expect(fmFreq?.ui).toMatchObject({
      scale: 1_000_000,
      unit: 'MHz',
      step: 0.1,
    });
    expect(fmFreq?.ui?.description ?? '').not.toMatch(/type.*Hz|enter.*Hz|88100000/i);
    expect(seen.size).toBe(160);

    const txRx = collectMemoryMapUiGroups(memoryMap).find((group) => group.id === 'tx-rx');
    const rxPanel = txRx?.groups.find((group) => group.id === 'rx');
    const vfoLabels =
      rxPanel?.fields.filter((field) => field.structId === 'programmableVfoLimits').map((field) => field.ui.label) ??
      [];
    expect(vfoLabels).toEqual([
      'Lower limit 1',
      'Upper limit 1',
      'Lower limit 2',
      'Upper limit 2',
      'Lower limit 3',
      'Upper limit 3',
    ]);
  });

  it('decodes and encodes hardware-captured DTMF and EchoLink memory bytes at menu 163 and 164', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);

    writeAscii(contents, 0x0040, '123', 16, 0);
    contents.fill(0x00, 0x0050, 0x00e0);
    writeAscii(contents, 0x0100, 'TEST', 16, 0);
    contents.fill(0x00, 0x0110, 0x01a0);
    writeAscii(contents, 0x0200, '999999', 8, 0);
    contents.fill(0x00, 0x0208, 0x0250);
    writeAscii(contents, 0x0250, 'HBEL164', 8, 0);
    contents.fill(0x00, 0x0258, 0x02a0);
    contents[0x01ea] = 0x01;
    contents[0x02af] = 0xa5;
    contents[0x02b0] = 0;
    contents.fill(0, 0x02bd, 0x02f9);

    const decoded = codec.decode({ contents, radioModel: modelId });
    const settings = asRecord(decoded.settings);

    expect(asRecord(asList(settings.dtmfMemoryCodes)[0]).code).toBe('123');
    expect(asRecord(asList(settings.dtmfMemoryNames)[0]).name).toBe('TEST');
    expect(asRecord(asList(settings.echoLinkMemoryCodes)[0]).code).toBe('999999');
    expect(asRecord(asList(settings.echoLinkMemoryNames)[0]).name).toBe('HBEL164');

    for (let index = 1; index < 10; index += 1) {
      expect(asRecord(asList(settings.dtmfMemoryCodes)[index]).code).toBe('');
      expect(asRecord(asList(settings.dtmfMemoryNames)[index]).name).toBe('');
      expect(asRecord(asList(settings.echoLinkMemoryCodes)[index]).code).toBe('');
      expect(asRecord(asList(settings.echoLinkMemoryNames)[index]).name).toBe('');
    }

    const original = Uint8Array.from(contents);
    const roundTrip = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
    const memoryRegions: Array<[number, number]> = [
      [0x0040, 0x00e0],
      [0x0100, 0x01a0],
      [0x0200, 0x02b1],
    ];

    for (const [start, end] of memoryRegions) {
      expect(roundTrip.contents.subarray(start, end)).toEqual(original.subarray(start, end));
    }

    expect(roundTrip.contents[0x01ea]).toBe(0x01);
    expect(roundTrip.contents[0x02af]).toBe(0xa5);
    expect(roundTrip.contents[0x02b0]).toBe(0);

    const edited = codec.encode(
      {
        ...decoded,
        settings: {
          ...decoded.settings,
          dtmfMemoryCodes: [{ code: '12 3*#A' }, ...asList(settings.dtmfMemoryCodes).slice(1)],
          dtmfMemoryNames: [{ name: 'CQ' }, ...asList(settings.dtmfMemoryNames).slice(1)],
        },
      },
      { contents: Uint8Array.from(original), radioModel: modelId },
    );

    expect(Buffer.from(edited.contents.subarray(0x0040, 0x0047)).toString('ascii')).toBe('12 3*#A');
    expect([...edited.contents.subarray(0x0047, 0x0050)].every((byte) => byte === 0x00)).toBe(true);
    expect(Buffer.from(edited.contents.subarray(0x0100, 0x0102)).toString('ascii')).toBe('CQ');
    expect([...edited.contents.subarray(0x0102, 0x0110)].every((byte) => byte === 0x00)).toBe(true);

    const longCode = codec.encode(
      {
        ...decoded,
        settings: {
          ...decoded.settings,
          dtmfMemoryCodes: [{ code: '12345678901234567' }, ...asList(settings.dtmfMemoryCodes).slice(1)],
        },
      },
      { contents: Uint8Array.from(original), radioModel: modelId },
    );
    expect(Buffer.from(longCode.contents.subarray(0x0040, 0x0050)).toString('ascii')).toBe('1234567890123456');

    const gaps: Array<[number, number]> = [
      [0x00e0, 0x0100],
      [0x01a0, 0x01ea],
      [0x01eb, 0x0200],
      [0x02a0, 0x02af],
      [0x02f9, 0x1000],
    ];

    for (const [start, end] of gaps) {
      expect([...edited.contents.subarray(start, end)].every((byte) => byte === 0xff)).toBe(true);
    }

    expect(edited.contents[0x01ea]).toBe(0x01);
    expect(edited.contents[0x02af]).toBe(0xa5);
    expect(edited.contents[0x02b0]).toBe(0);
    expect(edited.contents[0x02b1]).toBe(0xff);
    expect([...edited.contents.subarray(0x0050, 0x00e0)].every((byte) => byte === 0x00)).toBe(true);

    const lowStructs = memoryMap.structs.filter((struct) => parseSeek(struct.seek) < 0x1000);
    expect(lowStructs.map((struct) => struct.id).sort()).toEqual([
      'dstarMyCall',
      'dstarMyCallSelect',
      'dtmfMemoryCodes',
      'dtmfMemoryNames',
      'echoLinkMemoryCodes',
      'echoLinkMemoryNames',
      'programmableVfoLimits',
    ]);
    expect(lowStructs.find((struct) => struct.id === 'dstarMyCall')?.seek).toBe('0x02B1');
  });

  it('decodes confirmed menu bytes, including CW pitch steps on the confirmed 100 Hz pattern', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);

    const confirmed: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1002, raw: 0, structId: 'detectOutSelect', field: 'output', expected: 'Off (AF)' },
      { offset: 0x1002, raw: 1, structId: 'detectOutSelect', field: 'output', expected: 'IF' },
      { offset: 0x1002, raw: 2, structId: 'detectOutSelect', field: 'output', expected: 'Detect' },
      { offset: 0x1007, raw: 0, structId: 'wxAlert', field: 'enabled', expected: 'false' },
      { offset: 0x1007, raw: 1, structId: 'wxAlert', field: 'enabled', expected: 'true' },
      { offset: 0x1013, raw: 0, structId: 'autoWeatherScan', field: 'interval', expected: 'Off' },
      { offset: 0x1013, raw: 2, structId: 'autoWeatherScan', field: 'interval', expected: '30 min' },
      { offset: 0x1006, raw: 0x00, structId: 'micSensitivity', field: 'sensitivity', expected: 'High' },
      { offset: 0x1006, raw: 0x01, structId: 'micSensitivity', field: 'sensitivity', expected: 'Medium' },
      { offset: 0x1006, raw: 0x02, structId: 'micSensitivity', field: 'sensitivity', expected: 'Low' },
      { offset: 0x1008, raw: 0x00, structId: 'ssbHighCut', field: 'cutoff', expected: '2.2kHz' },
      { offset: 0x1008, raw: 0x01, structId: 'ssbHighCut', field: 'cutoff', expected: '2.4kHz' },
      { offset: 0x1008, raw: 0x02, structId: 'ssbHighCut', field: 'cutoff', expected: '2.6kHz' },
      { offset: 0x1008, raw: 0x03, structId: 'ssbHighCut', field: 'cutoff', expected: '2.8kHz' },
      { offset: 0x1008, raw: 0x04, structId: 'ssbHighCut', field: 'cutoff', expected: '3.0kHz' },
      { offset: 0x1024, raw: 0x01, structId: 'cwPitch', field: 'pitch', expected: '500Hz' },
      { offset: 0x1024, raw: 0x04, structId: 'cwPitch', field: 'pitch', expected: '800Hz' },
      { offset: 0x1024, raw: 0x06, structId: 'cwPitch', field: 'pitch', expected: '1000Hz' },
      { offset: 0x1030, raw: 0, structId: 'recallMethod', field: 'method', expected: 'All Bands' },
      { offset: 0x1030, raw: 1, structId: 'recallMethod', field: 'method', expected: 'Current Band' },
      { offset: 0x1031, raw: 0, structId: 'recordingBand', field: 'band', expected: 'A Band' },
      { offset: 0x1031, raw: 1, structId: 'recordingBand', field: 'band', expected: 'B Band' },
      { offset: 0x1032, raw: 1, structId: 'txMonitor', field: 'monitor', expected: 'true' },
      { offset: 0x1032, raw: 0, structId: 'txMonitor', field: 'monitor', expected: 'false' },
      { offset: 0x1a21, raw: 0, structId: 'digitalAutoReply', field: 'message', expected: 'Off' },
      { offset: 0x1a21, raw: 1, structId: 'digitalAutoReply', field: 'message', expected: 'Voice Message 1' },
      { offset: 0x1a21, raw: 4, structId: 'digitalAutoReply', field: 'message', expected: 'Voice Message 4' },
      { offset: 0x1062, raw: 0x00, structId: 'lcdBrightness', field: 'brightness', expected: 'Low' },
      { offset: 0x1062, raw: 0x01, structId: 'lcdBrightness', field: 'brightness', expected: 'Medium' },
      { offset: 0x1062, raw: 0x02, structId: 'lcdBrightness', field: 'brightness', expected: 'High' },
      { offset: 0x107f, raw: 0x00, structId: 'cursorShift', field: 'delay', expected: 'Off' },
      { offset: 0x107f, raw: 0x01, structId: 'cursorShift', field: 'delay', expected: '1.0s' },
      { offset: 0x107f, raw: 0x02, structId: 'cursorShift', field: 'delay', expected: '1.5s' },
      { offset: 0x107f, raw: 0x03, structId: 'cursorShift', field: 'delay', expected: '2.0s' },
      { offset: 0x1085, raw: 0, structId: 'dtmfKeysLock', field: 'locked', expected: 'false' },
      { offset: 0x1085, raw: 1, structId: 'dtmfKeysLock', field: 'locked', expected: 'true' },
      { offset: 0x1088, raw: 0x00, structId: 'speedDistance', field: 'unit', expected: 'mi/h' },
      { offset: 0x1088, raw: 0x01, structId: 'speedDistance', field: 'unit', expected: 'km/h' },
      { offset: 0x1088, raw: 0x02, structId: 'speedDistance', field: 'unit', expected: 'knots' },
    ];

    for (const sample of confirmed) {
      contents[sample.offset] = sample.raw;
      const settings = asRecord(codec.decode({ contents, radioModel: modelId }).settings);
      expect(String(asRecord(settings[sample.structId])[sample.field])).toBe(sample.expected);
    }

    // 0x02 used to be unmapped and encode rewrote it as Low.
    contents[0x1062] = 0x02;
    const highBrightness = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(highBrightness.settings).lcdBrightness).brightness).toBe('High');
    const encodedHigh = codec.encode(highBrightness, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(encodedHigh.contents[0x1062]).toBe(0x02);

    // 500, 800, and 1000 Hz are measured. The other pitches follow that confirmed 100 Hz pattern from 400 Hz at 0x00.
    const cwPitchPattern = [
      { raw: 0x00, expected: '400Hz' },
      { raw: 0x02, expected: '600Hz' },
      { raw: 0x03, expected: '700Hz' },
      { raw: 0x05, expected: '900Hz' },
    ];

    for (const step of cwPitchPattern) {
      contents[0x1024] = step.raw;
      const settings = asRecord(codec.decode({ contents, radioModel: modelId }).settings);
      expect(asRecord(settings.cwPitch).pitch).toBe(step.expected);
    }
  });

  it('encodes and decodes the measured TX/RX menu bytes', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x100e, 0x100f, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b]) {
      contents[offset] = 0;
    }

    const samples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1009, raw: 0, structId: 'cwWidth', field: 'width', expected: '0.3kHz' },
      { offset: 0x1009, raw: 1, structId: 'cwWidth', field: 'width', expected: '0.5kHz' },
      { offset: 0x1009, raw: 2, structId: 'cwWidth', field: 'width', expected: '1.0kHz' },
      { offset: 0x1009, raw: 3, structId: 'cwWidth', field: 'width', expected: '1.5kHz' },
      { offset: 0x1009, raw: 4, structId: 'cwWidth', field: 'width', expected: '2.0kHz' },
      { offset: 0x100a, raw: 0, structId: 'amHighCut', field: 'cutoff', expected: '3.0kHz' },
      { offset: 0x100a, raw: 1, structId: 'amHighCut', field: 'cutoff', expected: '4.5kHz' },
      { offset: 0x100a, raw: 2, structId: 'amHighCut', field: 'cutoff', expected: '6.0kHz' },
      { offset: 0x100a, raw: 3, structId: 'amHighCut', field: 'cutoff', expected: '7.5kHz' },
      { offset: 0x100d, raw: 0, structId: 'digitalScanResume', field: 'resume', expected: 'Time' },
      { offset: 0x100d, raw: 1, structId: 'digitalScanResume', field: 'resume', expected: 'Carrier' },
      { offset: 0x100d, raw: 2, structId: 'digitalScanResume', field: 'resume', expected: 'Seek' },
      { offset: 0x100e, raw: 1, structId: 'timeRestart', field: 'seconds', expected: '1' },
      { offset: 0x100e, raw: 5, structId: 'timeRestart', field: 'seconds', expected: '5' },
      { offset: 0x100e, raw: 10, structId: 'timeRestart', field: 'seconds', expected: '10' },
      { offset: 0x100f, raw: 1, structId: 'carrierRestart', field: 'seconds', expected: '1' },
      { offset: 0x100f, raw: 2, structId: 'carrierRestart', field: 'seconds', expected: '2' },
      { offset: 0x100f, raw: 10, structId: 'carrierRestart', field: 'seconds', expected: '10' },
      { offset: 0x1018, raw: 0, structId: 'autoOffset', field: 'enabled', expected: 'false' },
      { offset: 0x1018, raw: 1, structId: 'autoOffset', field: 'enabled', expected: 'true' },
    ];

    for (const sample of samples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const settings = asRecord(decoded.settings);
      expect(String(asRecord(settings[sample.structId])[sample.field])).toBe(sample.expected);

      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
    }

    contents[0x1018] = 1;
    const on = codec.decode({ contents, radioModel: modelId });
    const turnedOff = codec.encode(
      {
        ...on,
        settings: {
          ...on.settings,
          autoOffset: { enabled: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(turnedOff.contents[0x1018]).toBe(0);
    expect(turnedOff.contents[0x38c]).toBe(0xff);
  });

  it('encodes and decodes the measured APRS menu bytes', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x100e, 0x100f, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x1213, 0x1361, 0x1362, 0x1363, 0x1364, 0x1365, 0x1366]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x183b, 0x183b + 35);

    const samples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1361, raw: 0, structId: 'aprsQsyInfoInStatus', field: 'enabled', expected: 'false' },
      { offset: 0x1361, raw: 1, structId: 'aprsQsyInfoInStatus', field: 'enabled', expected: 'true' },
      { offset: 0x1362, raw: 0, structId: 'aprsToneNarrow', field: 'enabled', expected: 'false' },
      { offset: 0x1362, raw: 1, structId: 'aprsToneNarrow', field: 'enabled', expected: 'true' },
      { offset: 0x1363, raw: 0, structId: 'aprsShiftOffset', field: 'enabled', expected: 'false' },
      { offset: 0x1363, raw: 1, structId: 'aprsShiftOffset', field: 'enabled', expected: 'true' },
      { offset: 0x1364, raw: 0, structId: 'aprsQsyLimit', field: 'distance', expected: 'Off' },
      { offset: 0x1364, raw: 1, structId: 'aprsQsyLimit', field: 'distance', expected: '10 mi' },
      { offset: 0x1364, raw: 246, structId: 'aprsQsyLimit', field: 'distance', expected: '2460 mi' },
      { offset: 0x1364, raw: 250, structId: 'aprsQsyLimit', field: 'distance', expected: '2500 mi' },
      { offset: 0x1370, raw: 1, structId: 'aprsSlowRate', field: 'minutes', expected: '1' },
      { offset: 0x1370, raw: 30, structId: 'aprsSlowRate', field: 'minutes', expected: '30' },
      { offset: 0x1370, raw: 100, structId: 'aprsSlowRate', field: 'minutes', expected: '100' },
      { offset: 0x1213, raw: 0, structId: 'aprsWaypointFormat', field: 'format', expected: 'NMEA' },
      { offset: 0x1213, raw: 1, structId: 'aprsWaypointFormat', field: 'format', expected: 'MAGELLAN' },
      { offset: 0x1213, raw: 2, structId: 'aprsWaypointFormat', field: 'format', expected: 'KENWOOD' },
      { offset: 0x1365, raw: 0, structId: 'aprsPositionLimit', field: 'distance', expected: 'Off' },
      { offset: 0x1365, raw: 248, structId: 'aprsPositionLimit', field: 'distance', expected: '2480 mi' },
      { offset: 0x1365, raw: 250, structId: 'aprsPositionLimit', field: 'distance', expected: '2500 mi' },
    ];

    for (const sample of samples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const settings = asRecord(decoded.settings);
      expect(String(asRecord(settings[sample.structId])[sample.field])).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
    }

    const iconField = memoryMap.structs.find((struct) => struct.id === 'aprsIcon')?.fields[0];
    const iconChoices = (iconField?.value as { choices?: Array<{ label: string; value: string }> } | undefined)?.choices ?? [];
    expect(iconField?.ui?.widget).toBe('select');
    expect(iconChoices.length).toBeGreaterThanOrEqual(60);
    expect(iconChoices.find((choice) => choice.label === 'Radio')?.value).toBe('\\Y');
    expect(iconChoices.find((choice) => choice.label === 'RV')?.value).toBe('/R');
    expect(new Set(iconChoices.map((choice) => choice.value)).size).toBe(iconChoices.length);

    contents[0x1367] = '\\'.charCodeAt(0);
    contents[0x1368] = 'Y'.charCodeAt(0);
    const radioIcon = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(radioIcon.settings).aprsIcon).symbol).toBe('\\Y');
    contents[0x1367] = '/'.charCodeAt(0);
    contents[0x1368] = 'R'.charCodeAt(0);
    const rvIcon = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(rvIcon.settings).aprsIcon).symbol).toBe('/R');
    const customIcon = codec.encode(
      {
        ...rvIcon,
        settings: { ...rvIcon.settings, aprsIcon: { symbol: 'Z9' } },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(Buffer.from(customIcon.contents.subarray(0x1367, 0x1369)).toString('ascii')).toBe('Z9');

    for (const choice of iconChoices) {
      const chosen = codec.encode(
        {
          ...rvIcon,
          settings: { ...rvIcon.settings, aprsIcon: { symbol: choice.value } },
        },
        { contents: Uint8Array.from(contents), radioModel: modelId },
      );
      expect(Buffer.from(chosen.contents.subarray(0x1367, 0x1369)).toString('ascii')).toBe(choice.value);
    }

    contents[0x1366] = 0x7f;
    const allFilters = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(allFilters.settings).aprsFilterType).toMatchObject({
      weather: true,
      digipeater: true,
      mobile: true,
      object: true,
      navitra: true,
      oneWay: true,
      others: true,
    });
    const filtered = codec.encode(
      {
        ...allFilters,
        settings: {
          ...allFilters.settings,
          aprsFilterType: {
            weather: true,
            digipeater: true,
            mobile: false,
            object: true,
            navitra: true,
            oneWay: false,
            others: true,
          },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    // Mobile is 0x04 and 1-WAY is 0x20. Both off: 0x7F & ~0x24 = 0x5B.
    expect(filtered.contents[0x1366]).toBe(0x5b);
    contents[0x1366] = 0xff;
    const withHighBit = codec.decode({ contents, radioModel: modelId });
    const keptHighBit = codec.encode(withHighBit, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(keptHighBit.contents[0x1366]).toBe(0xff);

    contents.fill(0, 0x183b, 0x183b + 35);
    const emptyBulletin = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(emptyBulletin.settings).aprsBulletinGroup).codes).toBe('');
    const writtenBulletin = codec.encode(
      {
        ...emptyBulletin,
        settings: { ...emptyBulletin.settings, aprsBulletinGroup: { codes: 'CQ,BLN1' } },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(Buffer.from(writtenBulletin.contents.subarray(0x183b, 0x183b + 7)).toString('ascii')).toBe('CQ,BLN1');
    expect([...writtenBulletin.contents.subarray(0x183b + 7, 0x183b + 35)].every((byte) => byte === 0)).toBe(true);
    expect(writtenBulletin.contents[0x38c]).toBe(0xff);
  });

  it('round-trips each measured TX/RX byte from the latest image diffs', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x100e, 0x100f, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b]) {
      contents[offset] = 0;
    }

    const samples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1000, raw: 0, structId: 'beatShift', field: 'type', expected: 'Type 1' },
      { offset: 0x1000, raw: 7, structId: 'beatShift', field: 'type', expected: 'Type 8' },
      { offset: 0x1002, raw: 0, structId: 'detectOutSelect', field: 'output', expected: 'Off (AF)' },
      { offset: 0x1002, raw: 2, structId: 'detectOutSelect', field: 'output', expected: 'Detect' },
      { offset: 0x1007, raw: 0, structId: 'wxAlert', field: 'enabled', expected: 'false' },
      { offset: 0x1007, raw: 1, structId: 'wxAlert', field: 'enabled', expected: 'true' },
      { offset: 0x1011, raw: 0, structId: 'priorityScan', field: 'enabled', expected: 'false' },
      { offset: 0x1011, raw: 1, structId: 'priorityScan', field: 'enabled', expected: 'true' },
      { offset: 0x1012, raw: 0, structId: 'scanAutoBacklight', field: 'enabled', expected: 'false' },
      { offset: 0x1012, raw: 1, structId: 'scanAutoBacklight', field: 'enabled', expected: 'true' },
      { offset: 0x1013, raw: 0, structId: 'autoWeatherScan', field: 'interval', expected: 'Off' },
      { offset: 0x1013, raw: 1, structId: 'autoWeatherScan', field: 'interval', expected: '15 min' },
      { offset: 0x1013, raw: 2, structId: 'autoWeatherScan', field: 'interval', expected: '30 min' },
      { offset: 0x1013, raw: 3, structId: 'autoWeatherScan', field: 'interval', expected: '60 min' },
      { offset: 0x1019, raw: 0, structId: 'callKey', field: 'mode', expected: 'CALL' },
      { offset: 0x1019, raw: 1, structId: 'callKey', field: 'mode', expected: '1750Hz' },
      { offset: 0x101a, raw: 0, structId: 'tone1750Hold', field: 'enabled', expected: 'false' },
      { offset: 0x101a, raw: 1, structId: 'tone1750Hold', field: 'enabled', expected: 'true' },
      { offset: 0x101b, raw: 0, structId: 'vox', field: 'enabled', expected: 'false' },
      { offset: 0x101b, raw: 1, structId: 'vox', field: 'enabled', expected: 'true' },
      { offset: 0x101c, raw: 0, structId: 'voxGain', field: 'gain', expected: '0' },
      { offset: 0x101c, raw: 9, structId: 'voxGain', field: 'gain', expected: '9' },
      { offset: 0x101d, raw: 0, structId: 'voxDelay', field: 'delay', expected: '250ms' },
      { offset: 0x101d, raw: 3, structId: 'voxDelay', field: 'delay', expected: '1000ms' },
      { offset: 0x101d, raw: 6, structId: 'voxDelay', field: 'delay', expected: '3000ms' },
      { offset: 0x101e, raw: 0, structId: 'txOnBusy', field: 'enabled', expected: 'false' },
      { offset: 0x101e, raw: 1, structId: 'txOnBusy', field: 'enabled', expected: 'true' },
      { offset: 0x101f, raw: 0, structId: 'dtmfSpeed', field: 'speed', expected: '50ms' },
      { offset: 0x101f, raw: 1, structId: 'dtmfSpeed', field: 'speed', expected: '100ms' },
      { offset: 0x101f, raw: 2, structId: 'dtmfSpeed', field: 'speed', expected: '150ms' },
      { offset: 0x1020, raw: 0, structId: 'dtmfPause', field: 'pause', expected: '100ms' },
      { offset: 0x1020, raw: 4, structId: 'dtmfPause', field: 'pause', expected: '1000ms' },
      { offset: 0x1020, raw: 6, structId: 'dtmfPause', field: 'pause', expected: '2000ms' },
      { offset: 0x1021, raw: 0, structId: 'dtmfHold', field: 'enabled', expected: 'false' },
      { offset: 0x1021, raw: 1, structId: 'dtmfHold', field: 'enabled', expected: 'true' },
      { offset: 0x1026, raw: 0, structId: 'cwReverse', field: 'mode', expected: 'Normal' },
      { offset: 0x1026, raw: 1, structId: 'cwReverse', field: 'mode', expected: 'Reverse' },
      { offset: 0x1027, raw: 0, structId: 'qsoLog', field: 'enabled', expected: 'false' },
      { offset: 0x1027, raw: 1, structId: 'qsoLog', field: 'enabled', expected: 'true' },
      { offset: 0x1028, raw: 0x01, structId: 'ledControl', field: 'rx', expected: 'true' },
      { offset: 0x1028, raw: 0x02, structId: 'ledControl', field: 'fmRadio', expected: 'true' },
    ];

    for (const sample of samples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const settings = asRecord(decoded.settings);
      expect(String(asRecord(settings[sample.structId])[sample.field]), `${sample.structId}.${sample.field}`).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expect(encoded.contents[0x38c]).toBe(0xff);
    }

    const menus = new Set(samples.map((sample) => sample.structId));
    expect(menus.size).toBe(18);
  });

  it('encodes and decodes menu 181 LED Control and preserves unknown bits', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);

    const cases = [
      { raw: 0x01, rx: true, fmRadio: false },
      { raw: 0x02, rx: false, fmRadio: true },
      { raw: 0x03, rx: true, fmRadio: true },
    ];

    for (const ledCase of cases) {
      contents[0x1028] = ledCase.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).ledControl)).toMatchObject({
        rx: ledCase.rx,
        fmRadio: ledCase.fmRadio,
      });
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1028]).toBe(ledCase.raw);
    }

    contents[0x1028] = 0xfc;
    const withRx = codec.decode({ contents, radioModel: modelId });
    const encodedRx = codec.encode(
      {
        ...withRx,
        settings: {
          ...withRx.settings,
          ledControl: { rx: true, fmRadio: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(encodedRx.contents[0x1028]).toBe(0xfd);
  });

  it('encodes and decodes measured APRS menus 505 through 509', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x100e, 0x100f, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x120b, 0x120c, 0x120d, 0x120f, 0x1213, 0x1361, 0x1362, 0x1363, 0x1364, 0x1365]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents[0x1209] = 0x3c;
    contents[0x120e] = 0x5a;

    const samples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x120c, raw: 0, structId: 'aprsDataSpeed', field: 'speed', expected: '1200 bps' },
      { offset: 0x120c, raw: 1, structId: 'aprsDataSpeed', field: 'speed', expected: '9600 bps' },
      { offset: 0x120b, raw: 0, structId: 'aprsDataBand', field: 'band', expected: 'Band A' },
      { offset: 0x120b, raw: 1, structId: 'aprsDataBand', field: 'band', expected: 'Band B' },
      { offset: 0x120d, raw: 0, structId: 'aprsDcdSense', field: 'sense', expected: 'Busy' },
      { offset: 0x120d, raw: 1, structId: 'aprsDcdSense', field: 'sense', expected: 'Detect Data' },
      { offset: 0x120d, raw: 2, structId: 'aprsDcdSense', field: 'sense', expected: 'Off' },
      { offset: 0x120f, raw: 0, structId: 'aprsTxDelay', field: 'delay', expected: '100ms' },
      { offset: 0x120f, raw: 1, structId: 'aprsTxDelay', field: 'delay', expected: '150ms' },
      { offset: 0x120f, raw: 2, structId: 'aprsTxDelay', field: 'delay', expected: '200ms' },
      { offset: 0x120f, raw: 3, structId: 'aprsTxDelay', field: 'delay', expected: '300ms' },
      { offset: 0x120f, raw: 4, structId: 'aprsTxDelay', field: 'delay', expected: '400ms' },
      { offset: 0x120f, raw: 5, structId: 'aprsTxDelay', field: 'delay', expected: '500ms' },
      { offset: 0x120f, raw: 6, structId: 'aprsTxDelay', field: 'delay', expected: '750ms' },
      { offset: 0x120f, raw: 7, structId: 'aprsTxDelay', field: 'delay', expected: '1000ms' },
    ];

    for (const sample of samples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const settings = asRecord(decoded.settings);
      expect(String(asRecord(settings[sample.structId])[sample.field]), `${sample.structId}.${sample.field}`).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expect(encoded.contents[0x1209]).toBe(0x3c);
      expect(encoded.contents[0x120e]).toBe(0x5a);
      expect(encoded.contents[0x38c]).toBe(0xff);
    }

    const lockCases: Array<{ raw: number; frequency: boolean; ptt: boolean; aprsKey: boolean }> = [
      { raw: 0xa8, frequency: false, ptt: false, aprsKey: false },
      { raw: 0xa9, frequency: true, ptt: false, aprsKey: false },
      { raw: 0xaa, frequency: false, ptt: true, aprsKey: false },
      { raw: 0xac, frequency: false, ptt: false, aprsKey: true },
      { raw: 0xaf, frequency: true, ptt: true, aprsKey: true },
      { raw: 0xff, frequency: true, ptt: true, aprsKey: true },
    ];

    for (const lockCase of lockCases) {
      contents[0x120a] = lockCase.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsLock)).toMatchObject({
        frequency: lockCase.frequency,
        ptt: lockCase.ptt,
        aprsKey: lockCase.aprsKey,
      });
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x120a]).toBe(lockCase.raw);
      expect(encoded.contents[0x1209]).toBe(0x3c);
      expect(encoded.contents[0x120e]).toBe(0x5a);
    }

    contents[0x120a] = 0xa9;
    const frequencyOnly = codec.decode({ contents, radioModel: modelId });
    const withPtt = codec.encode(
      {
        ...frequencyOnly,
        settings: {
          ...frequencyOnly.settings,
          aprsLock: { frequency: true, ptt: true, aprsKey: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    // Frequency 0x01 and PTT 0x02, with the measured high bits 0xA8 left in place.
    expect(withPtt.contents[0x120a]).toBe(0xab);
    expect(withPtt.contents[0x1209]).toBe(0x3c);
    expect(withPtt.contents[0x120e]).toBe(0x5a);

    const cleared = codec.encode(
      {
        ...frequencyOnly,
        settings: {
          ...frequencyOnly.settings,
          aprsLock: { frequency: false, ptt: false, aprsKey: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(cleared.contents[0x120a]).toBe(0xa8);
  });

  it('encodes and decodes measured APRS beacon menus 510 through 515', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x100e, 0x100f, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x120b, 0x120c, 0x120d, 0x120f, 0x1213, 0x1220, 0x1221, 0x1361, 0x1362, 0x1363, 0x1364, 0x1365, 0x136a, 0x136b, 0x136c, 0x136d]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents[0x038c] = 0x5a;
    contents[0x1369] = 0xa5;

    const samples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x136a, raw: 0, structId: 'aprsBeaconMethod', field: 'method', expected: 'Manual' },
      { offset: 0x136a, raw: 1, structId: 'aprsBeaconMethod', field: 'method', expected: 'PTT' },
      { offset: 0x136a, raw: 2, structId: 'aprsBeaconMethod', field: 'method', expected: 'Auto' },
      { offset: 0x136a, raw: 3, structId: 'aprsBeaconMethod', field: 'method', expected: 'SmartBeaconing' },
      { offset: 0x136b, raw: 0, structId: 'aprsInitialInterval', field: 'interval', expected: '0.2 min' },
      { offset: 0x136b, raw: 1, structId: 'aprsInitialInterval', field: 'interval', expected: '0.5 min' },
      { offset: 0x136b, raw: 2, structId: 'aprsInitialInterval', field: 'interval', expected: '1 min' },
      { offset: 0x136b, raw: 3, structId: 'aprsInitialInterval', field: 'interval', expected: '2 min' },
      { offset: 0x136b, raw: 4, structId: 'aprsInitialInterval', field: 'interval', expected: '3 min' },
      { offset: 0x136b, raw: 5, structId: 'aprsInitialInterval', field: 'interval', expected: '5 min' },
      { offset: 0x136b, raw: 6, structId: 'aprsInitialInterval', field: 'interval', expected: '10 min' },
      { offset: 0x136b, raw: 7, structId: 'aprsInitialInterval', field: 'interval', expected: '20 min' },
      { offset: 0x136b, raw: 8, structId: 'aprsInitialInterval', field: 'interval', expected: '30 min' },
      { offset: 0x136b, raw: 9, structId: 'aprsInitialInterval', field: 'interval', expected: '60 min' },
      { offset: 0x136c, raw: 0, structId: 'aprsDecayAlgorithm', field: 'enabled', expected: 'false' },
      { offset: 0x136c, raw: 1, structId: 'aprsDecayAlgorithm', field: 'enabled', expected: 'true' },
      { offset: 0x136d, raw: 0, structId: 'aprsProportionalPathing', field: 'enabled', expected: 'false' },
      { offset: 0x136d, raw: 1, structId: 'aprsProportionalPathing', field: 'enabled', expected: 'true' },
      { offset: 0x1220, raw: 0, structId: 'aprsBeaconSpeed', field: 'enabled', expected: 'false' },
      { offset: 0x1220, raw: 1, structId: 'aprsBeaconSpeed', field: 'enabled', expected: 'true' },
      { offset: 0x1221, raw: 0, structId: 'aprsBeaconAltitude', field: 'enabled', expected: 'false' },
      { offset: 0x1221, raw: 1, structId: 'aprsBeaconAltitude', field: 'enabled', expected: 'true' },
    ];

    for (const sample of samples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const settings = asRecord(decoded.settings);
      expect(String(asRecord(settings[sample.structId])[sample.field]), `${sample.structId}.${sample.field}`).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expect(encoded.contents[0x038c]).toBe(0x5a);
      expect(encoded.contents[0x1369]).toBe(0xa5);
    }

    contents[0x136b] = 6;
    const tenMinutes = codec.decode({ contents, radioModel: modelId });
    const oneMinute = codec.encode(
      {
        ...tenMinutes,
        settings: {
          ...tenMinutes.settings,
          aprsInitialInterval: { interval: '1 min' },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(oneMinute.contents[0x136b]).toBe(2);
    expect(oneMinute.contents[0x038c]).toBe(0x5a);
    expect(oneMinute.contents[0x1369]).toBe(0xa5);
  });

  it('encodes and decodes APRS SmartBeaconing menus 530 through 535', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [
      0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x100e, 0x100f, 0x1011, 0x1012, 0x1013,
      0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030,
      0x1032, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x120b, 0x120c, 0x120d, 0x120f, 0x1213, 0x1361,
      0x1362, 0x1363, 0x1364, 0x1365, 0x136a, 0x136b, 0x136c, 0x136d, 0x1370, 0x1375,
    ]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents[0x038c] = 0x5a;
    contents[0x1369] = 0xa5;
    contents[0x136d] = 1;
    contents[0x1370] = 30;
    contents[0x1373] = 0x1a;
    contents[0x1374] = 0x3c;

    const samples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x136e, raw: 2, structId: 'aprsLowSpeed', field: 'speed', expected: '2' },
      { offset: 0x136e, raw: 5, structId: 'aprsLowSpeed', field: 'speed', expected: '5' },
      { offset: 0x136e, raw: 30, structId: 'aprsLowSpeed', field: 'speed', expected: '30' },
      { offset: 0x136f, raw: 2, structId: 'aprsHighSpeed', field: 'speed', expected: '2' },
      { offset: 0x136f, raw: 70, structId: 'aprsHighSpeed', field: 'speed', expected: '70' },
      { offset: 0x136f, raw: 90, structId: 'aprsHighSpeed', field: 'speed', expected: '90' },
      { offset: 0x1371, raw: 10, structId: 'aprsFastRate', field: 'seconds', expected: '10' },
      { offset: 0x1371, raw: 110, structId: 'aprsFastRate', field: 'seconds', expected: '110' },
      { offset: 0x1371, raw: 120, structId: 'aprsFastRate', field: 'seconds', expected: '120' },
      { offset: 0x1371, raw: 180, structId: 'aprsFastRate', field: 'seconds', expected: '180' },
      { offset: 0x1372, raw: 5, structId: 'aprsTurnAngle', field: 'degrees', expected: '5' },
      { offset: 0x1372, raw: 28, structId: 'aprsTurnAngle', field: 'degrees', expected: '28' },
      { offset: 0x1372, raw: 40, structId: 'aprsTurnAngle', field: 'degrees', expected: '40' },
      { offset: 0x1372, raw: 90, structId: 'aprsTurnAngle', field: 'degrees', expected: '90' },
      { offset: 0x1373, raw: 1, structId: 'aprsTurnSlope', field: 'slope', expected: '1' },
      { offset: 0x1373, raw: 26, structId: 'aprsTurnSlope', field: 'slope', expected: '26' },
      { offset: 0x1373, raw: 255, structId: 'aprsTurnSlope', field: 'slope', expected: '255' },
      { offset: 0x1374, raw: 5, structId: 'aprsTurnTime', field: 'seconds', expected: '5' },
      { offset: 0x1374, raw: 60, structId: 'aprsTurnTime', field: 'seconds', expected: '60' },
      { offset: 0x1374, raw: 180, structId: 'aprsTurnTime', field: 'seconds', expected: '180' },
    ];

    for (const sample of samples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const settings = asRecord(decoded.settings);
      expect(String(asRecord(settings[sample.structId])[sample.field]), `${sample.structId}.${sample.field}`).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expect(encoded.contents[0x038c]).toBe(0x5a);
      expect(encoded.contents[0x1369]).toBe(0xa5);
    }

    contents[0x136e] = 5;
    contents[0x136f] = 0x46;
    contents[0x1371] = 0x78;
    contents[0x1372] = 0x1c;
    contents[0x1373] = 0x1a;
    contents[0x1374] = 0x3c;
    contents[0x1375] = 0;
    const baseline = codec.decode({ contents, radioModel: modelId });
    const edited = codec.encode(
      {
        ...baseline,
        settings: {
          ...baseline.settings,
          aprsFastRate: { seconds: 110 },
          aprsTurnAngle: { degrees: 40 },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(edited.contents[0x1371]).toBe(110);
    expect(edited.contents[0x1372]).toBe(40);
    expect(edited.contents[0x038c]).toBe(0x5a);
    expect(edited.contents[0x136d]).toBe(1);
    expect(edited.contents[0x136e]).toBe(5);
    expect(edited.contents[0x136f]).toBe(0x46);
    expect(edited.contents[0x1370]).toBe(30);
    expect(edited.contents[0x1373]).toBe(0x1a);
    expect(edited.contents[0x1374]).toBe(0x3c);
    expect(edited.contents[0x1375]).toBe(contents[0x1375]);
  });

  it('groups menu 516 objects for the settings layout', () => {
    const expectedOrder = [
      ['name', 51601],
      ['type', 51602],
      ['method', 51603],
      ['latitudeDegrees', 51604],
      ['latitudeMinutes', 51605],
      ['latitudeFraction', 51606],
      ['latitudeHemisphere', 51607],
      ['longitudeDegrees', 51608],
      ['longitudeMinutes', 51609],
      ['longitudeFraction', 51610],
      ['longitudeHemisphere', 51611],
      ['icon', 51612],
      ['comment', 51613],
    ] as const;

    for (const index of [1, 2, 3]) {
      const struct = memoryMap.structs.find((entry) => entry.id === `aprsObject${index}`);
      expect(struct?.seek).toBe(`0x${(0x1900 + (index - 1) * 0x40).toString(16).toUpperCase()}`);
      expect(struct?.count).toBeUndefined();
      expect(struct?.fields.some((field) => field.id === '_hemisphereHi' && field.value?.kind === 'integer')).toBe(true);
      expect(struct?.fields.some((field) => field.id === '_hemisphereLo' && field.value?.kind === 'integer')).toBe(true);

      const visible = (struct?.fields ?? []).filter((field) => field.ui);
      const byOrder = [...visible].sort((left, right) => (left.ui?.order ?? 0) - (right.ui?.order ?? 0));
      expect(byOrder.map((field) => [field.id, field.ui?.order])).toEqual(expectedOrder.map(([id, order]) => [id, order]));
      expect(byOrder.map((field) => field.ui?.label)).toEqual([
        'Name',
        'Type',
        'Method',
        'Latitude Degrees',
        'Latitude Minutes',
        'Latitude Fraction',
        'Latitude Hemisphere',
        'Longitude Degrees',
        'Longitude Minutes',
        'Longitude Fraction',
        'Longitude Hemisphere',
        'Icon',
        'Comment',
      ]);

      for (const field of visible) {
        expect(field.ui?.record).toEqual({ id: 'aprs-object', index, label: `Object ${index}` });
      }

      expect(visible.find((field) => field.id === 'latitudeFraction')?.ui?.composite).toEqual({
        id: `obj${index}-lat`,
        kind: 'coordinate',
        axis: 'lat',
        part: 'fraction',
        fractionScale: 10000,
        label: 'Latitude',
      });
      expect(visible.find((field) => field.id === 'longitudeDegrees')?.ui?.composite).toEqual({
        id: `obj${index}-lon`,
        kind: 'coordinate',
        axis: 'lon',
        part: 'degrees',
        fractionScale: 10000,
        label: 'Longitude',
      });
      expect(visible.find((field) => field.id === 'latitudeHemisphere')?.ui?.composite).toEqual({
        id: `obj${index}-lat`,
        kind: 'coordinate',
        axis: 'lat',
        part: 'hemisphere',
        fractionScale: 10000,
        label: 'Latitude',
      });
      expect(visible.find((field) => field.id === 'longitudeHemisphere')?.ui?.composite).toEqual({
        id: `obj${index}-lon`,
        kind: 'coordinate',
        axis: 'lon',
        part: 'hemisphere',
        fractionScale: 10000,
        label: 'Longitude',
      });
      expect(visible.find((field) => field.id === 'name')?.ui?.composite).toBeUndefined();
    }
  });

  it('decodes and encodes APRS menu 516 object hemisphere bits', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    for (const sample of [
      { raw: 0x0b, latitudeHemisphere: 'N', longitudeHemisphere: 'W' },
      { raw: 0x0f, latitudeHemisphere: 'S', longitudeHemisphere: 'W' },
      { raw: 0x07, latitudeHemisphere: 'S', longitudeHemisphere: 'E' },
    ]) {
      contents[0x1908] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const object1 = asRecord(asRecord(decoded.settings).aprsObject1);
      expect(object1.latitudeHemisphere).toBe(sample.latitudeHemisphere);
      expect(object1.longitudeHemisphere).toBe(sample.longitudeHemisphere);
    }

    const measured = new Uint8Array(500480).fill(0xff);
    measured[0x1908] = 0x0b;
    const decodedMeasured = codec.decode({ contents: measured, radioModel: modelId });
    const south = codec.encode(
      {
        ...decodedMeasured,
        settings: {
          ...decodedMeasured.settings,
          aprsObject1: {
            ...asRecord(decodedMeasured.settings.aprsObject1),
            latitudeHemisphere: 'S',
          },
        },
      },
      { contents: Uint8Array.from(measured), radioModel: modelId },
    );
    expect(south.contents[0x1908]).toBe(0x0f);

    const east = codec.encode(
      {
        ...decodedMeasured,
        settings: {
          ...decodedMeasured.settings,
          aprsObject1: {
            ...asRecord(decodedMeasured.settings.aprsObject1),
            latitudeHemisphere: 'S',
            longitudeHemisphere: 'E',
          },
        },
      },
      { contents: Uint8Array.from(measured), radioModel: modelId },
    );
    expect(east.contents[0x1908]).toBe(0x07);
    expect(east.contents[0x1908] & 0x03).toBe(0x03);
    expect(east.contents[0x1908] & 0xf0).toBe(0x00);

    measured[0x1908] = 0xa5;
    const decodedHi = codec.decode({ contents: measured, radioModel: modelId });
    const roundTrip = codec.encode(decodedHi, { contents: Uint8Array.from(measured), radioModel: modelId });
    expect(roundTrip.contents[0x1908]).toBe(0xa5);
  });

  it('encodes and decodes measured APRS menu 516 object bytes', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x100e, 0x100f, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x120b, 0x120c, 0x120d, 0x120f, 0x1213, 0x1220, 0x1221, 0x1361, 0x1362, 0x1363, 0x1364, 0x1365, 0x136a, 0x136b, 0x136c, 0x136d]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents.fill(0, 0x1900, 0x19c0);
    contents[0x038c] = 0x5a;
    contents[0x19c0] = 0x5a;
    for (const base of [0x1900, 0x1940, 0x1980]) {
      contents[base + 0x08] = 0x0b;
      contents[base + 0x13] = 0x01;
      contents[base + 0x14] = '/'.charCodeAt(0);
      contents[base + 0x15] = 'E'.charCodeAt(0);
    }
    contents[0x1908] = 0xa5;

    const iconChoices = (memoryMap.structs.find((struct) => struct.id === 'aprsIcon')?.fields[0]?.value as { choices?: Array<{ label: string; value: string }> } | undefined)?.choices ?? [];
    for (const structId of ['aprsObject1', 'aprsObject2', 'aprsObject3']) {
      const objectIcon = memoryMap.structs.find((struct) => struct.id === structId)?.fields.find((field) => field.id === 'icon');
      const objectChoices = (objectIcon?.value as { choices?: Array<{ label: string; value: string }> } | undefined)?.choices ?? [];
      expect(objectChoices, structId).toEqual(iconChoices);
      expect(objectChoices.find((choice) => choice.label === 'Eyeball')?.value).toBe('/E');
      expect(objectChoices.find((choice) => choice.label === 'Satellite')?.value).toBe('\\S');
    }

    const factoryObject = {
      latitudeDegrees: 0,
      latitudeMinutes: 0,
      latitudeFraction: 0,
      latitudeHemisphere: 'N',
      longitudeDegrees: 0,
      longitudeMinutes: 0,
      longitudeFraction: 0,
      longitudeHemisphere: 'W',
      name: '',
      type: 'Live Object',
      method: 'Temp.',
      icon: '/E',
      comment: '',
    };
    const oldObject = codec.decode({ contents, radioModel: modelId });
    const oldSettings = asRecord(oldObject.settings);
    const oldObjects = [1, 2, 3].map((index) => asRecord(oldSettings[`aprsObject${index}`]));
    expect(oldObjects[0]).toMatchObject({ ...factoryObject, latitudeHemisphere: 'S', longitudeHemisphere: 'E' });
    expect(oldObjects[1]).toMatchObject(factoryObject);
    expect(oldObjects[2]).toMatchObject(factoryObject);
    const encodedOld = codec.encode(oldObject, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(encodedOld.contents[0x1908]).toBe(0xa5);
    expect(encodedOld.contents[0x1948]).toBe(0x0b);
    expect(encodedOld.contents[0x1988]).toBe(0x0b);
    expect(encodedOld.contents[0x038c]).toBe(0x5a);
    expect(encodedOld.contents[0x19c0]).toBe(0x5a);
    expect(encodedOld.contents.subarray(0x1900, 0x19c0)).toEqual(contents.subarray(0x1900, 0x19c0));

    const measured = Uint8Array.from(contents);
    const position = [0x1e, 0x0c, 0x48, 0x0d, 0x61, 0x2d, 0x2c, 0x1a];
    position.forEach((byte, index) => {
      measured[0x1900 + index] = byte;
    });
    measured[0x1908] = 0x00;
    Buffer.from('TESTOBJ1', 'ascii').copy(measured, 0x1909);
    measured[0x1911] = 0x00;
    measured[0x1912] = 0x01;
    measured[0x1913] = 0x00;
    measured[0x1914] = '\\'.charCodeAt(0);
    measured[0x1915] = 'S'.charCodeAt(0);
    Buffer.from('ABCD', 'ascii').copy(measured, 0x1916);

    const newObject = codec.decode({ contents: measured, radioModel: modelId });
    const newSettings = asRecord(newObject.settings);
    expect(asRecord(newSettings.aprsObject1)).toMatchObject({
      latitudeDegrees: 30,
      latitudeMinutes: 12,
      latitudeFraction: 3400,
      latitudeHemisphere: 'N',
      longitudeDegrees: 97,
      longitudeMinutes: 45,
      longitudeFraction: 6700,
      longitudeHemisphere: 'E',
      name: 'TESTOBJ1',
      type: 'Killed Object',
      method: 'Off',
      icon: '\\S',
      comment: 'ABCD',
    });
    expect(asRecord(newSettings.aprsObject2)).toMatchObject(factoryObject);
    expect(asRecord(newSettings.aprsObject3)).toMatchObject(factoryObject);
    const encodedNew = codec.encode(newObject, { contents: Uint8Array.from(measured), radioModel: modelId });
    expect(encodedNew.contents[0x1908]).toBe(0x00);
    expect(encodedNew.contents[0x1948]).toBe(0x0b);
    expect(encodedNew.contents[0x1988]).toBe(0x0b);
    expect(encodedNew.contents[0x19c0]).toBe(0x5a);
    expect(encodedNew.contents.subarray(0x1900, 0x19c0)).toEqual(measured.subarray(0x1900, 0x19c0));

    const rewritten = codec.encode(
      {
        ...oldObject,
        settings: {
          ...oldObject.settings,
          aprsObject1: {
            ...oldObjects[0],
            latitudeDegrees: 30,
            latitudeMinutes: 12,
            latitudeFraction: 3400,
            longitudeDegrees: 97,
            longitudeMinutes: 45,
            longitudeFraction: 6700,
            name: 'TESTOBJ1',
            type: 'Killed Object',
            method: 'Off',
            icon: '\\S',
            comment: 'ABCD',
          },
          aprsObject2: oldObjects[1],
          aprsObject3: {
            ...oldObjects[2],
            name: 'OBJ2',
          },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(rewritten.contents[0x1908]).toBe(0xa5);
    expect(rewritten.contents[0x038c]).toBe(0x5a);
    expect(rewritten.contents[0x19c0]).toBe(0x5a);
    expect(rewritten.contents.subarray(0x1940, 0x1980)).toEqual(contents.subarray(0x1940, 0x1980));
    expect(Buffer.from(rewritten.contents.subarray(0x1989, 0x1992)).toString('ascii')).toBe('OBJ2\0\0\0\0\0');
    expect(rewritten.contents[0x1988]).toBe(0x0b);
    expect(rewritten.contents[0x1992]).toBe(0x00);
    expect(rewritten.contents[0x1993]).toBe(0x01);
    expect(Buffer.from(rewritten.contents.subarray(0x1994, 0x1996)).toString('ascii')).toBe('/E');
    expect([...rewritten.contents.subarray(0x1900, 0x1908)]).toEqual(position);
    expect(Buffer.from(rewritten.contents.subarray(0x1909, 0x1912)).toString('ascii')).toBe('TESTOBJ1\0');
    expect(rewritten.contents[0x1912]).toBe(0x01);
    expect(rewritten.contents[0x1913]).toBe(0x00);
    expect(Buffer.from(rewritten.contents.subarray(0x1914, 0x1916)).toString('ascii')).toBe('\\S');
    expect(Buffer.from(rewritten.contents.subarray(0x1916, 0x191a)).toString('ascii')).toBe('ABCD');
    expect([...rewritten.contents.subarray(0x191a, 0x1940)].every((byte) => byte === 0)).toBe(true);

    const inferred: Array<{ offset: number; raw: number; field: string; expected: string }> = [
      { offset: 0x1912, raw: 2, field: 'type', expected: 'Live Item' },
      { offset: 0x1912, raw: 3, field: 'type', expected: 'Killed Item' },
      { offset: 0x1913, raw: 2, field: 'method', expected: 'Auto (15 min)' },
      { offset: 0x1913, raw: 3, field: 'method', expected: 'Auto (30 min)' },
      { offset: 0x1913, raw: 4, field: 'method', expected: 'Auto (60 min)' },
    ];

    for (const sample of inferred) {
      measured[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents: measured, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings)[`aprsObject1`])[sample.field]).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(measured), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expect(encoded.contents[0x1908]).toBe(0x00);
    }
  });

  it('groups menu 503 status texts for the settings layout', () => {
    const bases = [0x1230, 0x1260, 0x1290, 0x12c0, 0x1300];

    for (const index of [1, 2, 3, 4, 5]) {
      const struct = memoryMap.structs.find((entry) => entry.id === `aprsStatusText${index}`);
      expect(struct?.seek).toBe(`0x${bases[index - 1].toString(16).toUpperCase()}`);
      expect(struct?.count).toBeUndefined();

      const visible = (struct?.fields ?? []).filter((field) => field.ui);
      const byOrder = [...visible].sort((left, right) => (left.ui?.order ?? 0) - (right.ui?.order ?? 0));
      expect(byOrder.map((field) => [field.id, field.ui?.order, field.ui?.label])).toEqual([
        ['text', 50301, 'Text'],
        ['txRate', 50302, 'TX Rate'],
      ]);

      for (const field of visible) {
        expect(field.ui?.record).toEqual({ id: 'aprs-status-text', index, label: `Status Text ${index}` });
        expect(field.ui?.menu).toEqual({ number: 503, code: 'Status Text' });
        expect(field.ui?.subgroup).toBe('basic-settings');
        expect(field.ui?.section).toBe('APRS');
      }
    }

    const selected = memoryMap.structs.find((entry) => entry.id === 'aprsStatusText');
    expect(selected?.seek).toBe('0x122F');
    expect(selected?.fields[0]?.ui?.label).toBe('Status Text');
    expect(selected?.fields[0]?.ui?.order).toBe(50300);
    expect(selected?.fields[0]?.ui?.record).toBeUndefined();
    expect(selected?.fields[0]?.ui?.menu).toEqual({ number: 503, code: 'Status Text' });

    const comment = memoryMap.structs.find((entry) => entry.id === 'aprsPositionComment');
    expect(comment?.seek).toBe('0x1222');
    expect(comment?.fields[0]?.ui?.label).toBe('Position Comment');
    expect(comment?.fields[0]?.ui?.order).toBe(50200);
    expect(comment?.fields[0]?.ui?.menu).toEqual({ number: 502, code: 'Position Comment' });
  });

  it('encodes and decodes measured APRS menus 502 and 503', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x120b, 0x120c, 0x120d, 0x120f, 0x1213, 0x1215, 0x1216, 0x1219, 0x121a, 0x121b, 0x1220, 0x1221, 0x1361, 0x1362, 0x1363, 0x1364, 0x1365, 0x136a, 0x136b, 0x136c, 0x136d, 0x1460, 0x14b0, 0x14b1, 0x185e, 0x185f, 0x1869, 0x186a]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents.fill(0, 0x1900, 0x19c0);
    for (const base of [0x1900, 0x1940, 0x1980]) {
      contents[base + 0x08] = 0x0b;
      contents[base + 0x13] = 0x01;
      contents[base + 0x14] = '/'.charCodeAt(0);
      contents[base + 0x15] = 'E'.charCodeAt(0);
    }
    contents[0x038c] = 0x5a;
    contents[0x1223] = 0x44;
    contents[0x122e] = 0x55;
    contents.fill(0xff, 0x12f0, 0x1300);
    const bases = [0x1230, 0x1260, 0x1290, 0x12c0, 0x1300];
    for (const base of bases) {
      contents[base + 0x2b] = 0xa5;
      contents[base + 0x2c] = 0x5a;
      contents[base + 0x2d] = 0x11;
      contents[base + 0x2e] = 0x22;
      contents[base + 0x2f] = 0x33;
    }

    const comments: Array<{ raw: number; expected: string }> = [
      { raw: 0, expected: 'Off Duty' },
      { raw: 1, expected: 'Enroute' },
      { raw: 2, expected: 'In Service' },
      { raw: 3, expected: 'Returning' },
      { raw: 4, expected: 'Committed' },
      { raw: 5, expected: 'Special' },
      { raw: 6, expected: 'Priority' },
      { raw: 7, expected: 'Custom 0' },
      { raw: 8, expected: 'Custom 1' },
      { raw: 9, expected: 'Custom 2' },
      { raw: 10, expected: 'Custom 3' },
      { raw: 11, expected: 'Custom 4' },
      { raw: 12, expected: 'Custom 5' },
      { raw: 13, expected: 'Custom 6' },
      { raw: 14, expected: 'Emergency' },
    ];
    for (const sample of comments) {
      contents[0x1222] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsPositionComment).comment).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1222]).toBe(sample.raw);
      expect(encoded.contents[0x038c]).toBe(0x5a);
      expect(encoded.contents[0x1223]).toBe(0x44);
      expect(encoded.contents[0x12f0]).toBe(0xff);
    }

    const slots = ['Text 1', 'Text 2', 'Text 3', 'Text 4', 'Text 5'];
    for (const [raw, expected] of slots.entries()) {
      contents[0x122f] = raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsStatusText).selected).toBe(expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x122f]).toBe(raw);
      expect(encoded.contents[0x122e]).toBe(0x55);
    }

    const rates = ['Off', '1/1', '1/2', '1/3', '1/4', '1/5', '1/6', '1/7', '1/8'];
    contents[0x1222] = 4;
    contents[0x122f] = 0;
    for (const [raw, expected] of rates.entries()) {
      contents[0x128a] = raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsStatusText2).txRate).toBe(expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x128a]).toBe(raw);
      expect(encoded.contents[0x128a + 1]).toBe(0xa5);
    }

    contents[0x122f] = 1;
    contents[0x125a] = 0;
    contents[0x128a] = 2;
    contents[0x12ba] = 0;
    contents[0x12ea] = 0;
    contents[0x132a] = 4;
    Buffer.from('ABCD', 'ascii').copy(contents, 0x1260);
    Buffer.from('TEST5', 'ascii').copy(contents, 0x1300);

    const measured = codec.decode({ contents, radioModel: modelId });
    const measuredSettings = asRecord(measured.settings);
    expect(asRecord(measuredSettings.aprsPositionComment).comment).toBe('Committed');
    expect(asRecord(measuredSettings.aprsStatusText).selected).toBe('Text 2');
    expect(asRecord(measuredSettings.aprsStatusText1)).toMatchObject({ text: '', txRate: 'Off' });
    expect(asRecord(measuredSettings.aprsStatusText2)).toMatchObject({ text: 'ABCD', txRate: '1/2' });
    expect(asRecord(measuredSettings.aprsStatusText3)).toMatchObject({ text: '', txRate: 'Off' });
    expect(asRecord(measuredSettings.aprsStatusText4)).toMatchObject({ text: '', txRate: 'Off' });
    expect(asRecord(measuredSettings.aprsStatusText5)).toMatchObject({ text: 'TEST5', txRate: '1/4' });

    const unchanged = codec.encode(measured, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(unchanged.contents.subarray(0x1230, 0x1330)).toEqual(contents.subarray(0x1230, 0x1330));
    expect(unchanged.contents[0x038c]).toBe(0x5a);
    expect(unchanged.contents[0x1223]).toBe(0x44);

    const edited = codec.encode(
      {
        ...measured,
        settings: {
          ...measured.settings,
          aprsPositionComment: { comment: 'In Service' },
          aprsStatusText: { selected: 'Text 1' },
          aprsStatusText2: { text: 'AB', txRate: '1/1' },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(edited.contents[0x1222]).toBe(2);
    expect(edited.contents[0x122f]).toBe(0);
    expect(edited.contents[0x1223]).toBe(0x44);
    expect(edited.contents[0x122e]).toBe(0x55);
    expect(Buffer.from(edited.contents.subarray(0x1260, 0x1262)).toString('ascii')).toBe('AB');
    expect([...edited.contents.subarray(0x1262, 0x128a)].every((byte) => byte === 0x00)).toBe(true);
    expect(edited.contents[0x128a]).toBe(1);
    expect([...edited.contents.subarray(0x128b, 0x1290)]).toEqual([0xa5, 0x5a, 0x11, 0x22, 0x33]);
    expect(Buffer.from(edited.contents.subarray(0x1300, 0x1305)).toString('ascii')).toBe('TEST5');
    expect(edited.contents[0x132a]).toBe(4);
    expect([...edited.contents.subarray(0x12f0, 0x1300)].every((byte) => byte === 0xff)).toBe(true);
    expect([...edited.contents.subarray(0x132b, 0x1330)]).toEqual([0xa5, 0x5a, 0x11, 0x22, 0x33]);
    expect(edited.contents[0x038c]).toBe(0x5a);
    expect(edited.contents.subarray(0x1230, 0x125b)).toEqual(contents.subarray(0x1230, 0x125b));
  });

  it('groups menu 504 packet paths for the settings layout', () => {
    const tabs = [
      { id: 'aprsPacketPathNewN', seek: '0x1376', index: 1, label: 'New-N', fields: [['wide11', 50401, 'WIDE1-1'], ['totalHops', 50402, 'Total Hops']] },
      { id: 'aprsPacketPathRelay', seek: '0x1378', index: 2, label: 'Relay', fields: [['relay', 50401, 'RELAY'], ['totalHops', 50402, 'Total Hops']] },
      { id: 'aprsPacketPathRegion', seek: '0x137A', index: 3, label: 'Region', fields: [['abbr', 50401, 'ABBR'], ['totalHops', 50402, 'Total Hops']] },
      { id: 'aprsPacketPathOthers1', seek: '0x1380', index: 4, label: 'Others1', fields: [['path', 50401, 'Path']] },
      { id: 'aprsPacketPathOthers2', seek: '0x13CF', index: 5, label: 'Others2', fields: [['path', 50401, 'Path']] },
      { id: 'aprsPacketPathOthers3', seek: '0x1400', index: 6, label: 'Others3', fields: [['path', 50401, 'Path']] },
    ];

    for (const tab of tabs) {
      const struct = memoryMap.structs.find((entry) => entry.id === tab.id);
      expect(struct?.seek).toBe(tab.seek);
      expect(struct?.count).toBeUndefined();

      const visible = (struct?.fields ?? []).filter((field) => field.ui);
      const byOrder = [...visible].sort((left, right) => (left.ui?.order ?? 0) - (right.ui?.order ?? 0));
      expect(byOrder.map((field) => [field.id, field.ui?.order, field.ui?.label])).toEqual(tab.fields);

      for (const field of visible) {
        expect(field.ui?.record).toEqual({ id: 'aprs-packet-path', index: tab.index, label: tab.label });
        expect(field.ui?.menu).toEqual({ number: 504, code: 'Packet Path' });
        expect(field.ui?.subgroup).toBe('basic-settings');
        expect(field.ui?.section).toBe('APRS');
      }
    }

    const selected = memoryMap.structs.find((entry) => entry.id === 'aprsPacketPath');
    expect(selected?.seek).toBe('0x1375');
    expect(selected?.fields[0]?.ui?.label).toBe('Packet Path');
    expect(selected?.fields[0]?.ui?.order).toBe(50400);
    expect(selected?.fields[0]?.ui?.record).toBeUndefined();
    expect(selected?.fields[0]?.ui?.menu).toEqual({ number: 504, code: 'Packet Path' });

    const others1 = memoryMap.structs.find((entry) => entry.id === 'aprsPacketPathOthers1');
    const others2 = memoryMap.structs.find((entry) => entry.id === 'aprsPacketPathOthers2');
    const others3 = memoryMap.structs.find((entry) => entry.id === 'aprsPacketPathOthers3');
    expect(others1?.fields[0]?.value).toMatchObject({ kind: 'ascii', length: 79, pad: 0 });
    expect(others2?.fields[0]?.value).toMatchObject({ kind: 'ascii', length: 29, pad: 0 });
    expect(others3?.fields[0]?.value).toMatchObject({ kind: 'ascii', length: 29, pad: 0 });
    expect(memoryMap.structs.find((entry) => entry.id === 'aprsPacketPathRelay')?.fields[0]?.value).toEqual({ kind: 'enum', values: ['On', 'Off'] });
  });

  it('encodes and decodes measured APRS menu 504, including inverted RELAY', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x120b, 0x120c, 0x120d, 0x120f, 0x1213, 0x1220, 0x1221, 0x1222, 0x122f, 0x125a, 0x128a, 0x12ba, 0x12ea, 0x132a, 0x1361, 0x1362, 0x1363, 0x1364, 0x1365, 0x136a, 0x136b, 0x136c, 0x136d]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents.fill(0, 0x1900, 0x19c0);
    for (const base of [0x1900, 0x1940, 0x1980]) {
      contents[base + 0x08] = 0x0b;
      contents[base + 0x13] = 0x01;
      contents[base + 0x14] = '/'.charCodeAt(0);
      contents[base + 0x15] = 'E'.charCodeAt(0);
    }
    contents[0x038c] = 0x5a;
    contents[0x1374] = 0x44;
    contents.fill(0xff, 0x13ec, 0x1400);
    contents[0x141d] = 0xff;
    contents[0x1420] = 0xff;

    const types = ['New-N', 'Relay', 'Region', 'Others1', 'Others2', 'Others3'];
    for (const [raw, expected] of types.entries()) {
      contents[0x1375] = raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsPacketPath).type).toBe(expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1375]).toBe(raw);
      expect(encoded.contents[0x1374]).toBe(0x44);
      expect(encoded.contents[0x038c]).toBe(0x5a);
    }

    for (const [raw, expected] of [[0, false], [1, true]] as const) {
      contents[0x1376] = raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsPacketPathNewN).wide11).toBe(expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1376]).toBe(raw);
    }

    const relay = [
      { raw: 0, expected: 'On' },
      { raw: 1, expected: 'Off' },
    ];
    for (const sample of relay) {
      contents[0x1378] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsPacketPathRelay).relay).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1378]).toBe(sample.raw);
    }

    for (const hops of [0, 1, 2, 3, 4, 5, 6, 7]) {
      contents[0x1377] = hops;
      contents[0x1379] = hops;
      contents[0x137f] = hops;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).aprsPacketPathNewN).totalHops).toBe(hops);
      expect(asRecord(asRecord(decoded.settings).aprsPacketPathRelay).totalHops).toBe(hops);
      expect(asRecord(asRecord(decoded.settings).aprsPacketPathRegion).totalHops).toBe(hops);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1377]).toBe(hops);
      expect(encoded.contents[0x1379]).toBe(hops);
      expect(encoded.contents[0x137f]).toBe(hops);
    }

    contents[0x1375] = 2;
    contents[0x1376] = 1;
    contents[0x1377] = 3;
    contents[0x1378] = 1;
    contents[0x1379] = 5;
    contents[0x137f] = 6;
    Buffer.from('TSTRG', 'ascii').copy(contents, 0x137a);
    Buffer.from('TSTP1', 'ascii').copy(contents, 0x1380);
    contents.fill(0, 0x1385, 0x13cf);
    Buffer.from('TSTP2', 'ascii').copy(contents, 0x13cf);
    contents.fill(0, 0x13d4, 0x13ec);
    Buffer.from('TSTP3', 'ascii').copy(contents, 0x1400);
    contents.fill(0, 0x1405, 0x141d);

    const measured = codec.decode({ contents, radioModel: modelId });
    const measuredSettings = asRecord(measured.settings);
    expect(asRecord(measuredSettings.aprsPacketPath).type).toBe('Region');
    expect(asRecord(measuredSettings.aprsPacketPathNewN)).toMatchObject({ wide11: true, totalHops: 3 });
    expect(asRecord(measuredSettings.aprsPacketPathRelay)).toMatchObject({ relay: 'Off', totalHops: 5 });
    expect(asRecord(measuredSettings.aprsPacketPathRegion)).toMatchObject({ abbr: 'TSTRG', totalHops: 6 });
    expect(asRecord(measuredSettings.aprsPacketPathOthers1).path).toBe('TSTP1');
    expect(asRecord(measuredSettings.aprsPacketPathOthers2).path).toBe('TSTP2');
    expect(asRecord(measuredSettings.aprsPacketPathOthers3).path).toBe('TSTP3');

    const unchanged = codec.encode(measured, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(unchanged.contents.subarray(0x1374, 0x1421)).toEqual(contents.subarray(0x1374, 0x1421));
    expect(unchanged.contents[0x038c]).toBe(0x5a);

    const longOthers1 = 'A'.repeat(79);
    const longOthers2 = 'B'.repeat(29);
    const edited = codec.encode(
      {
        ...measured,
        settings: {
          ...measured.settings,
          aprsPacketPath: { type: 'New-N' },
          aprsPacketPathNewN: { wide11: false, totalHops: 2 },
          aprsPacketPathRelay: { relay: 'On', totalHops: 2 },
          aprsPacketPathRegion: { abbr: 'RG', totalHops: 2 },
          aprsPacketPathOthers1: { path: longOthers1 },
          aprsPacketPathOthers2: { path: longOthers2 },
          aprsPacketPathOthers3: { path: '' },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(edited.contents[0x1374]).toBe(0x44);
    expect(edited.contents[0x1375]).toBe(0);
    expect(edited.contents[0x1376]).toBe(0);
    expect(edited.contents[0x1377]).toBe(2);
    expect(edited.contents[0x1378]).toBe(0);
    expect(edited.contents[0x1379]).toBe(2);
    expect(Buffer.from(edited.contents.subarray(0x137a, 0x137c)).toString('ascii')).toBe('RG');
    expect([...edited.contents.subarray(0x137c, 0x137f)].every((byte) => byte === 0x00)).toBe(true);
    expect(edited.contents[0x137f]).toBe(2);
    expect(Buffer.from(edited.contents.subarray(0x1380, 0x13cf)).toString('ascii')).toBe(longOthers1);
    expect(Buffer.from(edited.contents.subarray(0x13cf, 0x13ec)).toString('ascii')).toBe(longOthers2);
    expect([...edited.contents.subarray(0x13ec, 0x1400)].every((byte) => byte === 0xff)).toBe(true);
    expect([...edited.contents.subarray(0x1400, 0x141d)].every((byte) => byte === 0x00)).toBe(true);
    expect(edited.contents[0x141d]).toBe(0xff);
    expect(edited.contents[0x1420]).toBe(0xff);
    expect(edited.contents[0x038c]).toBe(0x5a);
  });

  it('maps APRS menus 541–542 and 560–584 from hardware offsets', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [
      0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x1011, 0x1012, 0x1013,
      0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028,
      0x1030, 0x1031, 0x1032, 0x1a21, 0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1076, 0x1077, 0x107f, 0x1085, 0x1088, 0x1089, 0x108a, 0x108b, 0x120b, 0x120c, 0x120d, 0x120f,
      0x1213, 0x1215, 0x1216, 0x1219, 0x121a, 0x121b, 0x1220, 0x1221, 0x1222, 0x122f, 0x1361, 0x1362, 0x1363,
      0x1364, 0x1365, 0x1366, 0x136a, 0x136b, 0x136c, 0x136d, 0x1375, 0x1460, 0x14b0, 0x14b1, 0x185e, 0x185f,
      0x1869, 0x186a,
    ]) {
      contents[offset] = 0;
    }
    contents.fill(0, 0x1500, 0x1500 + 32);
    contents.fill(0, 0x1760, 0x1760 + 32);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents.fill(0xff, 0x1780, 0x1800);
    const gapSentinels = new Map<number, number>([
      [0x14e4, 0xa5],
      [0x14fe, 0x5a],
      [0x1467, 0x11],
      [0x1217, 0xa5],
      [0x038c, 0x5a],
    ]);
    for (const [gap, value] of gapSentinels) {
      contents[gap] = value;
    }
    contents.fill(0xaa, 0x14e5, 0x14f5);
    contents.fill(0xbb, 0x14ff, 0x1500);

    const userPhrase = memoryMap.structs.find((entry) => entry.id === 'aprsUserPhrase');
    expect(userPhrase?.seek).toBe('0x1500');
    expect(userPhrase?.count).toBe(20);
    expect(userPhrase?.stride).toBe(32);

    const replyMessage = memoryMap.structs.find((entry) => entry.id === 'aprsReplyMessage');
    expect(replyMessage?.fields[0]?.value).toMatchObject({ kind: 'ascii', length: 50 });

    const network = memoryMap.structs.find((entry) => entry.id === 'aprsNetwork');
    expect(network?.fields[1]?.value).toMatchObject({ kind: 'ascii', length: 6 });

    const messageGroup = memoryMap.structs.find((entry) => entry.id === 'aprsMessageGroup');
    expect(messageGroup?.fields[0]?.value).toMatchObject({ kind: 'ascii', length: 59 });

    const vaFreq = memoryMap.structs.find((entry) => entry.id === 'aprsVaFrequency');
    const vaValues = (vaFreq?.fields[0]?.value as { values?: string[] } | undefined)?.values ?? [];
    expect(vaValues).toHaveLength(50);
    expect(vaValues[0]).toBe('67.0 Hz');
    expect(vaValues[12]).toBe('100.0 Hz');
    expect(vaValues[49]).toBe('254.1 Hz');

    const measured: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1214, raw: 6, structId: 'aprsWaypointLength', field: 'length', expected: '6' },
      { offset: 0x1214, raw: 7, structId: 'aprsWaypointLength', field: 'length', expected: '7' },
      { offset: 0x1214, raw: 9, structId: 'aprsWaypointLength', field: 'length', expected: '9' },
      { offset: 0x1215, raw: 0, structId: 'aprsWaypointOutput', field: 'output', expected: 'All' },
      { offset: 0x1215, raw: 1, structId: 'aprsWaypointOutput', field: 'output', expected: 'Local' },
      { offset: 0x1215, raw: 2, structId: 'aprsWaypointOutput', field: 'output', expected: 'Filtered' },
      { offset: 0x14b0, raw: 1, structId: 'aprsAutoReply', field: 'enabled', expected: 'true' },
      { offset: 0x14b1, raw: 1, structId: 'aprsReplyDelay', field: 'delay', expected: '10 sec' },
      { offset: 0x14b1, raw: 4, structId: 'aprsReplyDelay', field: 'delay', expected: '60 sec' },
      { offset: 0x185e, raw: 0, structId: 'aprsRxBeep', field: 'beep', expected: 'All' },
      { offset: 0x185e, raw: 3, structId: 'aprsRxBeep', field: 'beep', expected: 'Message Only' },
      { offset: 0x185e, raw: 4, structId: 'aprsRxBeep', field: 'beep', expected: 'Off' },
      { offset: 0x185f, raw: 1, structId: 'aprsTxBeep', field: 'enabled', expected: 'true' },
      { offset: 0x1869, raw: 2, structId: 'aprsDisplayArea', field: 'area', expected: 'Entire Always' },
      { offset: 0x186a, raw: 0, structId: 'aprsInterruptTime', field: 'time', expected: '3 sec' },
      { offset: 0x186a, raw: 2, structId: 'aprsInterruptTime', field: 'time', expected: '10 sec' },
      { offset: 0x186a, raw: 6, structId: 'aprsInterruptTime', field: 'time', expected: 'Infinite' },
      { offset: 0x1219, raw: 1, structId: 'aprsVoice', field: 'enabled', expected: 'true' },
      { offset: 0x1216, raw: 2, structId: 'aprsPcOutput', field: 'output', expected: 'Waypoints' },
      { offset: 0x1460, raw: 0, structId: 'aprsNetwork', field: 'type', expected: 'APRS[APK004]' },
      { offset: 0x121a, raw: 2, structId: 'aprsVoiceAlert', field: 'mode', expected: 'RX Only' },
      { offset: 0x121b, raw: 12, structId: 'aprsVaFrequency', field: 'frequency', expected: '100.0 Hz' },
      { offset: 0x121b, raw: 0, structId: 'aprsVaFrequency', field: 'frequency', expected: '67.0 Hz' },
      { offset: 0x121b, raw: 49, structId: 'aprsVaFrequency', field: 'frequency', expected: '254.1 Hz' },
    ];

    for (const sample of measured) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field])).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
    }

    const inferred: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1214, raw: 8, structId: 'aprsWaypointLength', field: 'length', expected: '8' },
      { offset: 0x185e, raw: 1, structId: 'aprsRxBeep', field: 'beep', expected: 'All New' },
      { offset: 0x185e, raw: 2, structId: 'aprsRxBeep', field: 'beep', expected: 'Mine' },
      { offset: 0x14b1, raw: 0, structId: 'aprsReplyDelay', field: 'delay', expected: '0 sec' },
      { offset: 0x14b1, raw: 2, structId: 'aprsReplyDelay', field: 'delay', expected: '20 sec' },
      { offset: 0x14b1, raw: 3, structId: 'aprsReplyDelay', field: 'delay', expected: '30 sec' },
      { offset: 0x186a, raw: 1, structId: 'aprsInterruptTime', field: 'time', expected: '5 sec' },
      { offset: 0x186a, raw: 3, structId: 'aprsInterruptTime', field: 'time', expected: '20 sec' },
      { offset: 0x186a, raw: 4, structId: 'aprsInterruptTime', field: 'time', expected: '30 sec' },
      { offset: 0x186a, raw: 5, structId: 'aprsInterruptTime', field: 'time', expected: '60 sec' },
      { offset: 0x121b, raw: 25, structId: 'aprsVaFrequency', field: 'frequency', expected: '156.7 Hz' },
    ];

    for (const sample of inferred) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field])).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
    }

    const emptyPhrases = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asList(emptyPhrases.settings.aprsUserPhrase)[0]).phrase).toBe('');
    expect(asRecord(asList(emptyPhrases.settings.aprsUserPhrase)[19]).phrase).toBe('');

    writeAscii(contents, 0x1500, 'HELLO', 32, 0);
    const shortPhrase = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asList(shortPhrase.settings.aprsUserPhrase)[0]).phrase).toBe('HELLO');
    expect([...contents.subarray(0x1505, 0x1520)].every((byte) => byte === 0)).toBe(true);

    const fullPhrase = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
    writeAscii(contents, 0x1500, fullPhrase, 32, 0);
    const fullDecoded = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asList(fullDecoded.settings.aprsUserPhrase)[0]).phrase).toBe(fullPhrase);
    expect([...contents.subarray(0x1500, 0x1520)].every((byte) => byte !== 0)).toBe(true);

    writeAscii(contents, 0x1500, 'ONE', 32, 0);
    writeAscii(contents, 0x1760, 'TWENTY', 32, 0);
    const editPhrase = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          aprsUserPhrase: [{ phrase: 'EDIT1' }, ...asList(codec.decode({ contents, radioModel: modelId }).settings.aprsUserPhrase).slice(1)],
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(Buffer.from(editPhrase.contents.subarray(0x1500, 0x1505)).toString('ascii')).toBe('EDIT1');
    expect(Buffer.from(editPhrase.contents.subarray(0x1760, 0x1766)).toString('ascii')).toBe('TWENTY');
    expect([...editPhrase.contents.subarray(0x1780, 0x1800)].every((byte) => byte === 0xff)).toBe(true);

    const fifty = 'X'.repeat(50);
    writeAscii(contents, 0x14b2, fifty, 50, 0);
    const msg50 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(msg50.settings).aprsReplyMessage).text).toBe(fifty);
    expect(contents[0x14e4]).toBe(gapSentinels.get(0x14e4));

    writeAscii(contents, 0x14f5, 'W1AW*', 9, 0);
    const replyTo = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(replyTo.settings).aprsReplyTo).callsign).toBe('W1AW*');
    expect(contents[0x14fe]).toBe(gapSentinels.get(0x14fe));

    writeAscii(contents, 0x1461, 'ALTNET', 6, 0);
    contents[0x1460] = 0;
    const aprsType = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          aprsNetwork: { type: 'APRS[APK004]', altnetText: 'ALTNET' },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(aprsType.contents[0x1460]).toBe(0);
    expect(Buffer.from(aprsType.contents.subarray(0x1461, 0x1467)).toString('ascii')).toBe('ALTNET');
    expect(aprsType.contents[0x1467]).toBe(gapSentinels.get(0x1467));

    const altnetEmpty = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          aprsNetwork: { type: 'Altnet', altnetText: '' },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(altnetEmpty.contents[0x1460]).toBe(1);
    expect([...altnetEmpty.contents.subarray(0x1461, 0x1467)].every((byte) => byte === 0)).toBe(true);

    writeAscii(contents, 0x1800, 'ALL,QST,CQ,KWD', 59, 0);
    const msgGroup = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          aprsMessageGroup: { codes: 'ALL,QST,CQ,KWD' },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(Buffer.from(msgGroup.contents.subarray(0x1800, 0x180e)).toString('ascii')).toBe('ALL,QST,CQ,KWD');
    expect(msgGroup.contents[0x183b]).toBe(0);

    const neighborEdit = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          aprsTxBeep: { enabled: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    for (const gap of [0x14e4, 0x14fe, 0x1780, 0x1467, 0x1217, 0x038c] as const) {
      expect(neighborEdit.contents[gap], `gap 0x${gap.toString(16)}`).toBe(contents[gap]);
    }
    expect(neighborEdit.contents[0x1780]).toBe(0xff);
  });

  it('keeps mixed text padding byte-identical when the text is not edited', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    // Scalar menus must already be legal values. 0xFF decodes as the first option and would be rewritten.
    for (const offset of [0x1000, 0x1001, 0x1002, 0x1003, 0x1007, 0x1006, 0x1008, 0x1009, 0x100a, 0x100c, 0x100d, 0x1011, 0x1012, 0x1013, 0x1018, 0x1019, 0x101a, 0x101b, 0x101c, 0x101d, 0x101e, 0x101f, 0x1020, 0x1021, 0x1024, 0x1026, 0x1027, 0x1028, 0x1030, 0x1031, 0x1032, 0x1a21, 0x1040, 0x1041, 0x1060, 0x1061, 0x1062, 0x1063, 0x1064, 0x1065, 0x1066, 0x1067, 0x1071, 0x1072, 0x1073, 0x1074, 0x1075, 0x1076, 0x1077, 0x1078, 0x1079, 0x107f, 0x1084, 0x1085, 0x1086, 0x1087, 0x1088, 0x1089, 0x108a, 0x108b, 0x108c, 0x108e, 0x108f, 0x1090, 0x1091, 0x1100, 0x1101, 0x1102, 0x1103, 0x1104, 0x1105, 0x1106, 0x1108, 0x1110, 0x1111, 0x1112, 0x1113, 0x11c0, 0x120b, 0x120c, 0x120d, 0x120f, 0x1213, 0x1215, 0x1216, 0x1219, 0x121a, 0x121b, 0x1220, 0x1221, 0x1222, 0x122f, 0x125a, 0x128a, 0x12ba, 0x12ea, 0x132a, 0x1361, 0x1362, 0x1363, 0x1364, 0x1365, 0x136a, 0x136b, 0x136c, 0x136d, 0x1375, 0x1376, 0x1378, 0x1460, 0x14b0, 0x14b1, 0x185e, 0x185f, 0x1869, 0x186a]) {
      contents[offset] = 0;
    }
    for (let offset = 0x1068; offset <= 0x1070; offset += 1) {
      contents[offset] = 9;
    }
    contents[0x107a] = 10;
    contents[0x107b] = 11;
    contents[0x107c] = 34;
    contents[0x107d] = 35;
    contents[0x107e] = 36;
    contents[0x1092] = 0;
    contents.fill(0, 0x1367, 0x1369);
    contents.fill(0, 0x1461, 0x1467);
    contents.fill(0, 0x14b2, 0x14e4);
    contents.fill(0, 0x14f5, 0x14fe);
    contents.fill(0, 0x1500, 0x1780);
    contents.fill(0, 0x1800, 0x183b);
    contents.fill(0, 0x183b, 0x183b + 35);
    contents.fill(0, 0x1860, 0x1869);
    for (const base of [0x1900, 0x1940, 0x1980]) {
      contents.fill(0, base + 0x09, base + 0x40);
    }
    primeDigitalMenuScalars(contents);

    const powerOn = Buffer.from('HELLO !!', 'ascii');
    powerOn.copy(contents, 0x10c0);
    contents.fill(0x00, 0x10c0 + powerOn.length, 0x10d0);
    // Trailing spaces sit after a NUL, so decode never sees them. Encode used to write NULs.
    contents[0x10ca] = 0x20;
    contents[0x10cb] = 0x20;

    const callsign = Buffer.from('W1AW', 'ascii');
    callsign.copy(contents, 0x02b1);
    contents.fill(0x20, 0x02b1 + callsign.length, 0x02b9);
    contents[0x02b9] = 'H'.charCodeAt(0);
    contents[0x02ba] = 'T'.charCodeAt(0);
    contents[0x02bb] = 0x20;
    // Space-padded memo with a trailing NUL. Encode used to rewrite this as a space.
    contents[0x02bc] = 0x00;

    const aprsCall = Buffer.from('W1AW', 'ascii');
    aprsCall.copy(contents, 0x1200);
    contents.fill(0x00, 0x1200 + aprsCall.length, 0x1206);
    contents[0x1204] = 0x20;
    contents[0x1206] = '-'.charCodeAt(0);
    contents[0x1207] = '7'.charCodeAt(0);
    contents[0x1208] = 0x00;

    const original = Uint8Array.from(contents);
    const decoded = codec.decode({ contents, radioModel: modelId });
    const settings = asRecord(decoded.settings);

    expect(asRecord(settings.powerOnMessage).message).toBe('HELLO !!');
    expect(asRecord(asList(settings.dstarMyCall)[0])).toMatchObject({ callsign: 'W1AW', memo: 'HT' });
    expect(asRecord(settings.aprsMyCall)).toMatchObject({ callsign: 'W1AW', ssid: '-7' });

    const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });

    expect(encoded.contents[0x10ca]).toBe(0x20);
    expect(encoded.contents[0x10cb]).toBe(0x20);
    expect(encoded.contents[0x02bc]).toBe(0x00);
    expect(encoded.contents[0x1204]).toBe(0x20);
    expect(encoded.contents).toEqual(original);

    const edited = codec.encode(
      {
        ...decoded,
        settings: {
          ...decoded.settings,
          powerOnMessage: { message: 'CQ CQ' },
          dstarMyCall: [{ callsign: 'W1AW', memo: 'MOB' }],
        },
      },
      { contents: Uint8Array.from(original), radioModel: modelId },
    );

    expect(Buffer.from(edited.contents.subarray(0x10c0, 0x10c5)).toString('ascii')).toBe('CQ CQ');
    expect([...edited.contents.subarray(0x10c5, 0x10d0)].every((byte) => byte === 0x00)).toBe(true);
    expect(Buffer.from(edited.contents.subarray(0x02b9, 0x02bd)).toString('ascii')).toBe('MOB ');
    expect(edited.contents[0x02bc]).toBe(0x20);
  });

  it('encodes and decodes measured Configuration menus 901, 904, 911, 915, and 971 through 973', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [0x1060, 0x1061, 0x1062, 0x1063, 0x1067, 0x1071, 0x1072, 0x1088, 0x1089, 0x108a, 0x108b]) {
      contents[offset] = 0;
    }
    for (let offset = 0x1068; offset <= 0x1070; offset += 1) {
      contents[offset] = 9;
    }
    contents[0x038c] = 0x5a;
    const gapOffsets = [0x038c] as const;

    const samples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1061, raw: 3, structId: 'backlightTimer', field: 'seconds', expected: '3' },
      { offset: 0x1061, raw: 10, structId: 'backlightTimer', field: 'seconds', expected: '10' },
      { offset: 0x1061, raw: 60, structId: 'backlightTimer', field: 'seconds', expected: '60' },
      { offset: 0x1061, raw: 4, structId: 'backlightTimer', field: 'seconds', expected: '4' },
      { offset: 0x1061, raw: 59, structId: 'backlightTimer', field: 'seconds', expected: '59' },
      { offset: 0x1063, raw: 0, structId: 'singleBandDisplay', field: 'display', expected: 'Off' },
      { offset: 0x1063, raw: 1, structId: 'singleBandDisplay', field: 'display', expected: 'GPS(Altitude)' },
      { offset: 0x1063, raw: 2, structId: 'singleBandDisplay', field: 'display', expected: 'GPS(GS)' },
      { offset: 0x1063, raw: 3, structId: 'singleBandDisplay', field: 'display', expected: 'Date' },
      { offset: 0x1072, raw: 0, structId: 'beepVolume', field: 'level', expected: 'Level 1' },
      { offset: 0x1072, raw: 4, structId: 'beepVolume', field: 'level', expected: 'Level 5' },
      { offset: 0x1072, raw: 6, structId: 'beepVolume', field: 'level', expected: 'Level 7' },
      { offset: 0x1072, raw: 1, structId: 'beepVolume', field: 'level', expected: 'Level 2' },
      { offset: 0x1072, raw: 2, structId: 'beepVolume', field: 'level', expected: 'Level 3' },
      { offset: 0x1072, raw: 3, structId: 'beepVolume', field: 'level', expected: 'Level 4' },
      { offset: 0x1072, raw: 5, structId: 'beepVolume', field: 'level', expected: 'Level 6' },
      { offset: 0x1089, raw: 0, structId: 'altitudeRain', field: 'unit', expected: 'feet, inch' },
      { offset: 0x1089, raw: 1, structId: 'altitudeRain', field: 'unit', expected: 'm, mm' },
      { offset: 0x108a, raw: 0, structId: 'temperature', field: 'unit', expected: '°F' },
      { offset: 0x108a, raw: 1, structId: 'temperature', field: 'unit', expected: '°C' },
      { offset: 0x108b, raw: 0, structId: 'latLong', field: 'format', expected: "dd°mm.mm'" },
      { offset: 0x108b, raw: 1, structId: 'latLong', field: 'format', expected: "dd°mm'ss.s\"" },
    ];

    for (const sample of samples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field]), sample.structId).toBe(
        sample.expected,
      );
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      for (const offset of gapOffsets) {
        expect(encoded.contents[offset], `gap 0x${offset.toString(16)}`).toBe(0x5a);
      }
    }

    for (const eqSample of [
      { raw: 0x01, rxEq: true, txEqFm: false, txEqDv: false },
      { raw: 0x02, rxEq: false, txEqFm: true, txEqDv: false },
      { raw: 0x04, rxEq: false, txEqFm: false, txEqDv: true },
      { raw: 0x07, rxEq: true, txEqFm: true, txEqDv: true },
    ] as const) {
      contents[0x1067] = eqSample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).txRxEq)).toMatchObject({
        rxEq: eqSample.rxEq,
        txEqFm: eqSample.txEqFm,
        txEqDv: eqSample.txEqDv,
      });
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1067]).toBe(eqSample.raw);
    }

    contents[0x1067] = 0xf8;
    const withHighBits = codec.decode({ contents, radioModel: modelId });
    const encodedOff = codec.encode(withHighBits, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(encodedOff.contents[0x1067]).toBe(0xf8);

    const rxOnly = codec.encode(
      {
        ...withHighBits,
        settings: {
          ...withHighBits.settings,
          txRxEq: { rxEq: true, txEqFm: false, txEqDv: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(rxOnly.contents[0x1067]).toBe(0xf9);
    for (const offset of gapOffsets) {
      expect(rxOnly.contents[offset], `gap 0x${offset.toString(16)}`).toBe(0x5a);
    }
  });

  it('encodes and decodes measured Configuration menus 905 through 984', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (const offset of [
      0x1060, 0x1061, 0x1062, 0x1063, 0x1064, 0x1065, 0x1066, 0x1067, 0x1068, 0x1069, 0x106a, 0x106b, 0x106c, 0x106d, 0x106e,
      0x106f, 0x1070, 0x1071, 0x1072, 0x1073, 0x1074, 0x1075, 0x1076, 0x1077, 0x1078, 0x1079, 0x107a, 0x107b, 0x107c,
      0x107d, 0x107e, 0x107f, 0x1084, 0x1085, 0x1086, 0x1087, 0x1088, 0x1089, 0x108a, 0x108b, 0x108c, 0x108e, 0x108f,
      0x1090, 0x1091, 0x1092,
    ]) {
      contents[offset] = 0;
    }
    const holeOffsets = [0x1083, 0x108d, 0x1093, 0x000b, 0x038c] as const;
    for (const offset of holeOffsets) {
      contents[offset] = 0xa5;
    }

    const balanceLabels = [
      'A:100, B:0',
      'A:100, B:25',
      'A:100, B:50',
      'A:100, B:75',
      'A:100, B:100',
      'B:100, A:75',
      'B:100, A:50',
      'B:100, A:25',
      'B:100, A:0',
      'Operation Band Only',
    ] as const;

    const enumSamples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1064, raw: 0, structId: 'meterType', field: 'type', expected: 'Type 1' },
      { offset: 0x1064, raw: 1, structId: 'meterType', field: 'type', expected: 'Type 2' },
      { offset: 0x1064, raw: 2, structId: 'meterType', field: 'type', expected: 'Type 3' },
      { offset: 0x1065, raw: 0, structId: 'backgroundColor', field: 'color', expected: 'Black' },
      { offset: 0x1065, raw: 1, structId: 'backgroundColor', field: 'color', expected: 'White' },
      { offset: 0x1066, raw: 0, structId: 'audioBalance', field: 'balance', expected: 'A:100, B:0' },
      { offset: 0x1066, raw: 3, structId: 'audioBalance', field: 'balance', expected: 'A:100, B:75' },
      { offset: 0x1066, raw: 4, structId: 'audioBalance', field: 'balance', expected: 'A:100, B:100' },
      { offset: 0x1066, raw: 8, structId: 'audioBalance', field: 'balance', expected: 'B:100, A:0' },
      { offset: 0x1066, raw: 9, structId: 'audioBalance', field: 'balance', expected: 'Operation Band Only' },
      { offset: 0x1073, raw: 0, structId: 'voiceGuidance', field: 'mode', expected: 'Off' },
      { offset: 0x1073, raw: 1, structId: 'voiceGuidance', field: 'mode', expected: 'Manual' },
      { offset: 0x1073, raw: 2, structId: 'voiceGuidance', field: 'mode', expected: 'Auto1' },
      { offset: 0x1073, raw: 3, structId: 'voiceGuidance', field: 'mode', expected: 'Auto2' },
      { offset: 0x1074, raw: 0, structId: 'voiceGuidanceVolume', field: 'level', expected: 'Level 1' },
      { offset: 0x1074, raw: 1, structId: 'voiceGuidanceVolume', field: 'level', expected: 'Level 2' },
      { offset: 0x1074, raw: 2, structId: 'voiceGuidanceVolume', field: 'level', expected: 'Level 3' },
      { offset: 0x1074, raw: 3, structId: 'voiceGuidanceVolume', field: 'level', expected: 'Level 4' },
      { offset: 0x1074, raw: 4, structId: 'voiceGuidanceVolume', field: 'level', expected: 'Level 5' },
      { offset: 0x1074, raw: 5, structId: 'voiceGuidanceVolume', field: 'level', expected: 'Level 6' },
      { offset: 0x1074, raw: 6, structId: 'voiceGuidanceVolume', field: 'level', expected: 'Level 7' },
      { offset: 0x1075, raw: 0, structId: 'usbAudioOutLevel', field: 'level', expected: 'Level 1' },
      { offset: 0x1075, raw: 1, structId: 'usbAudioOutLevel', field: 'level', expected: 'Level 2' },
      { offset: 0x1075, raw: 2, structId: 'usbAudioOutLevel', field: 'level', expected: 'Level 3' },
      { offset: 0x1075, raw: 3, structId: 'usbAudioOutLevel', field: 'level', expected: 'Level 4' },
      { offset: 0x1075, raw: 4, structId: 'usbAudioOutLevel', field: 'level', expected: 'Level 5' },
      { offset: 0x1075, raw: 5, structId: 'usbAudioOutLevel', field: 'level', expected: 'Level 6' },
      { offset: 0x1075, raw: 6, structId: 'usbAudioOutLevel', field: 'level', expected: 'Level 7' },
      { offset: 0x108c, raw: 0, structId: 'gridSquareFormat', field: 'format', expected: 'Maidenhead Grid' },
      { offset: 0x108c, raw: 1, structId: 'gridSquareFormat', field: 'format', expected: 'SAR Grid (CONV)' },
      { offset: 0x108c, raw: 2, structId: 'gridSquareFormat', field: 'format', expected: 'SAR Grid (CELL)' },
      { offset: 0x108e, raw: 0, structId: 'pcOutputGps', field: 'destination', expected: 'USB' },
      { offset: 0x108e, raw: 1, structId: 'pcOutputGps', field: 'destination', expected: 'Bluetooth' },
      { offset: 0x108f, raw: 0, structId: 'pcOutputAprs', field: 'destination', expected: 'USB' },
      { offset: 0x108f, raw: 1, structId: 'pcOutputAprs', field: 'destination', expected: 'Bluetooth' },
      { offset: 0x1090, raw: 0, structId: 'kissInterface', field: 'destination', expected: 'USB' },
      { offset: 0x1090, raw: 1, structId: 'kissInterface', field: 'destination', expected: 'Bluetooth' },
      { offset: 0x1091, raw: 0, structId: 'dvDrInterface', field: 'destination', expected: 'USB' },
      { offset: 0x1091, raw: 1, structId: 'dvDrInterface', field: 'destination', expected: 'Bluetooth' },
    ];

    for (let index = 0; index < balanceLabels.length; index += 1) {
      contents[0x1066] = index;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings).audioBalance).balance)).toBe(balanceLabels[index]!);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1066]).toBe(index);
      for (const hole of holeOffsets) {
        expect(encoded.contents[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
      }
    }

    for (const sample of enumSamples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field]), sample.structId).toBe(
        sample.expected,
      );
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      for (const hole of holeOffsets) {
        expect(encoded.contents[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
      }
    }

    const boolSamples: Array<{ offset: number; structId: string; field: string; raw: number; expected: boolean }> = [
      { offset: 0x1078, structId: 'bluetooth', field: 'enabled', raw: 0, expected: false },
      { offset: 0x1078, structId: 'bluetooth', field: 'enabled', raw: 1, expected: true },
      { offset: 0x1079, structId: 'bluetoothAutoConnect', field: 'enabled', raw: 0, expected: false },
      { offset: 0x1079, structId: 'bluetoothAutoConnect', field: 'enabled', raw: 1, expected: true },
      { offset: 0x1086, structId: 'micKeysLock', field: 'locked', raw: 0, expected: false },
      { offset: 0x1086, structId: 'micKeysLock', field: 'locked', raw: 1, expected: true },
      { offset: 0x1087, structId: 'volumeLock', field: 'locked', raw: 0, expected: false },
      { offset: 0x1087, structId: 'volumeLock', field: 'locked', raw: 1, expected: true },
    ];

    for (const sample of boolSamples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field], sample.structId).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      for (const hole of holeOffsets) {
        expect(encoded.contents[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
      }
    }

    for (const eqSample of [
      { raw: 0x01, keyLock: true, frequencyLock: false },
      { raw: 0x02, keyLock: false, frequencyLock: true },
      { raw: 0x03, keyLock: true, frequencyLock: true },
    ] as const) {
      contents[0x1084] = eqSample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings).keysLockType)).toMatchObject({
        keyLock: eqSample.keyLock,
        frequencyLock: eqSample.frequencyLock,
      });
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1084]).toBe(eqSample.raw);
      for (const hole of holeOffsets) {
        expect(encoded.contents[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
      }
    }

    contents[0x1084] = 0xfc;
    const withHighBits = codec.decode({ contents, radioModel: modelId });
    const encodedOff = codec.encode(withHighBits, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(encodedOff.contents[0x1084]).toBe(0xfc);

    const keyOnly = codec.encode(
      {
        ...withHighBits,
        settings: {
          ...withHighBits.settings,
          keysLockType: { keyLock: true, frequencyLock: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(keyOnly.contents[0x1084]).toBe(0xfd);

    const frequencyOnly = codec.encode(
      {
        ...withHighBits,
        settings: {
          ...withHighBits.settings,
          keysLockType: { keyLock: false, frequencyLock: true },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(frequencyOnly.contents[0x1084]).toBe(0xfe);

    const bothLocks = codec.encode(
      {
        ...withHighBits,
        settings: {
          ...withHighBits.settings,
          keysLockType: { keyLock: true, frequencyLock: true },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(bothLocks.contents[0x1084]).toBe(0xff);
    for (const hole of holeOffsets) {
      expect(bothLocks.contents[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
    }
  });

  it('encodes and decodes measured Configuration menus 912, 913, 940-944, and 990', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });

    const TX_EQ_LABELS = [
      '-9 dB',
      '-8 dB',
      '-7 dB',
      '-6 dB',
      '-5 dB',
      '-4 dB',
      '-3 dB',
      '-2 dB',
      '-1 dB',
      '0 dB',
      '+1 dB',
      '+2 dB',
      '+3 dB',
    ] as const;
    const RX_EQ_LABELS = [
      '-9 dB',
      '-8 dB',
      '-7 dB',
      '-6 dB',
      '-5 dB',
      '-4 dB',
      '-3 dB',
      '-2 dB',
      '-1 dB',
      '0 dB',
      '+1 dB',
      '+2 dB',
      '+3 dB',
      '+4 dB',
      '+5 dB',
      '+6 dB',
      '+7 dB',
      '+8 dB',
      '+9 dB',
    ] as const;
    const PF_TRANSCEIVER_LABELS = [
      'Recording',
      'Voice Message 1',
      'Voice Message 2',
      'Voice Message 3',
      'Voice Message 4',
      'Reserved (0x05)',
      'Voice Guidance',
      'Battery Level',
      'VOX',
      'Group Name',
      'Balance',
      'GPS',
      'Track Log',
      'SQL',
      'SHIFT',
      'STEP',
      'LOW',
      'Key Lock',
      'Lockout',
      'M>V',
      'T.SEL',
      'NEW',
      'Voice Alert',
      'Reserved (0x17)',
      'LCD Brightness',
      'Reserved (0x19)',
      'Reserved (0x1A)',
      'DTMF CH0',
      'EchoLink CH0',
      '1750Hz Tone',
      'M.IN',
    ] as const;
    const PF_MIC_LABELS = [
      'Recording',
      'Voice Message 1',
      'Voice Message 2',
      'Voice Message 3',
      'Voice Message 4',
      'Reserved (0x05)',
      'Voice Guidance',
      'Battery Level',
      'VOX',
      'Group Name',
      'Balance',
      'GPS',
      'Track Log',
      'SQL',
      'SHIFT',
      'STEP',
      'LOW',
      'Key Lock',
      'Lockout',
      'M>V',
      'T.SEL',
      'NEW',
      'Voice Alert',
      'Reserved (0x17)',
      'LCD Brightness',
      'Reserved (0x19)',
      'Reserved (0x1A)',
      'DTMF CH0',
      'EchoLink CH0',
      '1750Hz Tone',
      'Reserved (0x1E)',
      'Screen Capture',
      'MODE',
      'MENU',
      'A/B',
      'VFO',
      'MR',
      'CALL',
      'MSG',
      'LIST',
      'BCON',
      'REV',
      'TONE',
      'Reserved (0x2B)',
      'MHz',
      'MARK',
      'DUAL',
      'APRS',
      'OBJ',
      'ATT',
      'FINE',
      'POS',
      'BAND',
      'MONI',
      'UP',
      'DOWN',
    ] as const;

    expect(TX_EQ_LABELS.length).toBe(13);
    expect(TX_EQ_LABELS[0]).toBe('-9 dB');
    expect(TX_EQ_LABELS[9]).toBe('0 dB');
    expect(TX_EQ_LABELS[12]).toBe('+3 dB');
    expect(RX_EQ_LABELS.length).toBe(19);
    expect(RX_EQ_LABELS[0]).toBe('-9 dB');
    expect(RX_EQ_LABELS[9]).toBe('0 dB');
    expect(RX_EQ_LABELS[18]).toBe('+9 dB');
    expect(PF_TRANSCEIVER_LABELS.length).toBe(31);
    expect(PF_TRANSCEIVER_LABELS[0]).toBe('Recording');
    expect(PF_TRANSCEIVER_LABELS[5]).toBe('Reserved (0x05)');
    expect(PF_TRANSCEIVER_LABELS[10]).toBe('Balance');
    expect(PF_TRANSCEIVER_LABELS[11]).toBe('GPS');
    expect(PF_TRANSCEIVER_LABELS[23]).toBe('Reserved (0x17)');
    expect(PF_TRANSCEIVER_LABELS[25]).toBe('Reserved (0x19)');
    expect(PF_TRANSCEIVER_LABELS[26]).toBe('Reserved (0x1A)');
    expect(PF_TRANSCEIVER_LABELS[30]).toBe('M.IN');
    expect(PF_TRANSCEIVER_LABELS).not.toContain('DOWN');
    expect(PF_MIC_LABELS.length).toBe(56);
    expect(PF_MIC_LABELS[0]).toBe('Recording');
    expect(PF_MIC_LABELS[5]).toBe('Reserved (0x05)');
    expect(PF_MIC_LABELS[23]).toBe('Reserved (0x17)');
    expect(PF_MIC_LABELS[25]).toBe('Reserved (0x19)');
    expect(PF_MIC_LABELS[26]).toBe('Reserved (0x1A)');
    expect(PF_MIC_LABELS[30]).toBe('Reserved (0x1E)');
    expect(PF_MIC_LABELS[34]).toBe('A/B');
    expect(PF_MIC_LABELS[35]).toBe('VFO');
    expect(PF_MIC_LABELS[36]).toBe('MR');
    expect(PF_MIC_LABELS[43]).toBe('Reserved (0x2B)');
    expect(PF_MIC_LABELS[55]).toBe('DOWN');
    expect(PF_MIC_LABELS).not.toContain('M.IN');

    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    for (let offset = 0x1068; offset <= 0x1070; offset += 1) {
      contents[offset] = 9;
    }
    contents[0x1067] = 0;
    contents[0x1091] = 0;
    contents[0x107a] = 10;
    contents[0x107b] = 11;
    contents[0x107c] = 34;
    contents[0x107d] = 35;
    contents[0x107e] = 36;
    contents[0x1092] = 0;

    const holeOffsets = [0x000b, 0x038c, 0x1083, 0x108d, 0x1093] as const;
    for (const hole of holeOffsets) {
      contents[hole] = 0xa5;
    }

    function expectHolesUnchanged(image: Uint8Array): void {
      for (const hole of holeOffsets) {
        expect(image[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
      }
      expect(image[0x1067]).toBe(0);
    }

    const txBands: Array<{ offset: number; field: string }> = [
      { offset: 0x1068, field: 'band04' },
      { offset: 0x1069, field: 'band08' },
      { offset: 0x106a, field: 'band16' },
      { offset: 0x106b, field: 'band32' },
    ];
    const rxBands: Array<{ offset: number; field: string }> = [
      { offset: 0x106c, field: 'band04' },
      { offset: 0x106d, field: 'band08' },
      { offset: 0x106e, field: 'band16' },
      { offset: 0x106f, field: 'band32' },
      { offset: 0x1070, field: 'band64' },
    ];

    for (const band of txBands) {
      for (let raw = 0; raw < TX_EQ_LABELS.length; raw += 1) {
        for (let offset = 0x1068; offset <= 0x106b; offset += 1) {
          contents[offset] = 9;
        }
        contents[band.offset] = raw;
        const decoded = codec.decode({ contents, radioModel: modelId });
        expect(String(asRecord(asRecord(decoded.settings).txEqLevel)[band.field])).toBe(TX_EQ_LABELS[raw]!);
        const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
        expect(encoded.contents[band.offset]).toBe(raw);
        for (const other of txBands) {
          if (other.offset !== band.offset) {
            expect(encoded.contents[other.offset]).toBe(9);
          }
        }
        expectHolesUnchanged(encoded.contents);
      }
    }

    for (const band of rxBands) {
      for (let raw = 0; raw < RX_EQ_LABELS.length; raw += 1) {
        for (let offset = 0x106c; offset <= 0x1070; offset += 1) {
          contents[offset] = 9;
        }
        contents[band.offset] = raw;
        const decoded = codec.decode({ contents, radioModel: modelId });
        expect(String(asRecord(asRecord(decoded.settings).rxEqLevel)[band.field])).toBe(RX_EQ_LABELS[raw]!);
        const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
        expect(encoded.contents[band.offset]).toBe(raw);
        for (const other of rxBands) {
          if (other.offset !== band.offset) {
            expect(encoded.contents[other.offset]).toBe(9);
          }
        }
        expectHolesUnchanged(encoded.contents);
      }
    }

    const transceiverKeys: Array<{ offset: number; structId: string }> = [
      { offset: 0x107a, structId: 'pf1Key' },
      { offset: 0x107b, structId: 'pf2Key' },
    ];
    for (const key of transceiverKeys) {
      for (let raw = 0; raw < PF_TRANSCEIVER_LABELS.length; raw += 1) {
        contents[key.offset] = raw;
        const decoded = codec.decode({ contents, radioModel: modelId });
        expect(String(asRecord(asRecord(decoded.settings)[key.structId]).function)).toBe(PF_TRANSCEIVER_LABELS[raw]!);
        const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
        expect(encoded.contents[key.offset]).toBe(raw);
        expectHolesUnchanged(encoded.contents);
        expect(encoded.contents[0x1091]).toBe(0);
      }
    }

    const micKeys: Array<{ offset: number; structId: string }> = [
      { offset: 0x107c, structId: 'pf1Mic' },
      { offset: 0x107d, structId: 'pf2Mic' },
      { offset: 0x107e, structId: 'pf3Mic' },
    ];
    for (const key of micKeys) {
      for (let raw = 0; raw < PF_MIC_LABELS.length; raw += 1) {
        contents[key.offset] = raw;
        const decoded = codec.decode({ contents, radioModel: modelId });
        expect(String(asRecord(asRecord(decoded.settings)[key.structId]).function)).toBe(PF_MIC_LABELS[raw]!);
        const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
        expect(encoded.contents[key.offset]).toBe(raw);
        expectHolesUnchanged(encoded.contents);
        expect(encoded.contents[0x1091]).toBe(0);
      }
    }

    for (const sample of [
      { raw: 0, expected: 'English' },
      { raw: 1, expected: 'Japanese' },
    ] as const) {
      contents[0x1092] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings).language).language)).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1092]).toBe(sample.raw);
      expectHolesUnchanged(encoded.contents);
      expect(encoded.contents[0x1091]).toBe(0);
    }
  });

  it('encodes and decodes measured Digital menus 610 through 645', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    contents.fill(0x20, 0x14800, 0x14800 + 30 * 16);
    primeDigitalMenuScalars(contents);
    contents[0x038c] = 0x5a;
    contents[0x0309] = 0xa5;

    const boolSamples: Array<{ offset: number; structId: string; raw: number; expected: boolean }> = [
      { offset: 0x1a00, structId: 'dstarDirectReply', raw: 0, expected: false },
      { offset: 0x1a00, structId: 'dstarDirectReply', raw: 1, expected: true },
      { offset: 0x1a04, structId: 'dstarRxAfc', raw: 0, expected: false },
      { offset: 0x1a04, structId: 'dstarRxAfc', raw: 1, expected: true },
      { offset: 0x1a05, structId: 'dstarFmAutoDetect', raw: 0, expected: false },
      { offset: 0x1a05, structId: 'dstarFmAutoDetect', raw: 1, expected: true },
      { offset: 0x1a0a, structId: 'dstarGpsInfoInFrame', raw: 0, expected: false },
      { offset: 0x1a0a, structId: 'dstarGpsInfoInFrame', raw: 1, expected: true },
      { offset: 0x1a12, structId: 'dstarStandbyBeep', raw: 0, expected: false },
      { offset: 0x1a12, structId: 'dstarStandbyBeep', raw: 1, expected: true },
    ];

    for (const sample of boolSamples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(asRecord(decoded.settings)[sample.structId]).enabled, sample.structId).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expect(encoded.contents[0x038c]).toBe(0x5a);
    }

    const enumSamples: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1a01, raw: 0, structId: 'dstarAutoReplyTiming', field: 'timing', expected: 'Immediate' },
      { offset: 0x1a01, raw: 2, structId: 'dstarAutoReplyTiming', field: 'timing', expected: '10 sec' },
      { offset: 0x1a01, raw: 1, structId: 'dstarAutoReplyTiming', field: 'timing', expected: '5 sec' },
      { offset: 0x1a02, raw: 0, structId: 'dstarDataTxEndTiming', field: 'timing', expected: 'Off' },
      { offset: 0x1a02, raw: 3, structId: 'dstarDataTxEndTiming', field: 'timing', expected: '1.5 sec' },
      { offset: 0x1a06, raw: 0, structId: 'dstarDataFrameOutput', field: 'output', expected: 'All' },
      { offset: 0x1a06, raw: 2, structId: 'dstarDataFrameOutput', field: 'output', expected: 'DATA Mode' },
      { offset: 0x1a0c, raw: 0, structId: 'dstarAutoTx', field: 'interval', expected: 'Off' },
      { offset: 0x1a0c, raw: 3, structId: 'dstarAutoTx', field: 'interval', expected: '1 min' },
      { offset: 0x1a0d, raw: 1, structId: 'dstarDisplayMethod', field: 'method', expected: 'All' },
      { offset: 0x1a0d, raw: 3, structId: 'dstarDisplayMethod', field: 'method', expected: 'My Station Only' },
      { offset: 0x1a0e, raw: 0, structId: 'dstarSingleDisplaySize', field: 'size', expected: 'Half' },
      { offset: 0x1a0e, raw: 1, structId: 'dstarSingleDisplaySize', field: 'size', expected: 'Entire' },
      { offset: 0x1a0f, raw: 0, structId: 'dstarDualDisplaySize', field: 'size', expected: 'Half' },
      { offset: 0x1a0f, raw: 1, structId: 'dstarDualDisplaySize', field: 'size', expected: 'Entire' },
      { offset: 0x1a10, raw: 3, structId: 'dstarDisplayHoldTime', field: 'hold', expected: '10 sec' },
      { offset: 0x1a10, raw: 5, structId: 'dstarDisplayHoldTime', field: 'hold', expected: '30 sec' },
      { offset: 0x1a11, raw: 0, structId: 'dstarCallsignAnnounce', field: 'announce', expected: 'Off' },
      { offset: 0x1a11, raw: 4, structId: 'dstarCallsignAnnounce', field: 'announce', expected: 'All' },
      { offset: 0x02b0, raw: 0, structId: 'dstarMyCallSelect', field: 'registration', expected: 'Registration 1' },
      { offset: 0x02b0, raw: 5, structId: 'dstarMyCallSelect', field: 'registration', expected: 'Registration 6' },
      { offset: 0x1a60, raw: 0, structId: 'dstarTxMessage', field: 'selected', expected: 'Off' },
      { offset: 0x1a60, raw: 1, structId: 'dstarTxMessage', field: 'selected', expected: 'Message 1' },
    ];

    for (const sample of enumSamples) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field])).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
    }

    contents[0x1a03] = 0x19;
    const vol25 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(vol25.settings).dstarEmrVolume).level).toBe(25);
    contents[0x1a03] = 0x1e;
    const vol30 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(vol30.settings).dstarEmrVolume).level).toBe(30);
    contents[0x1a03] = 1;
    const vol1 = codec.decode({ contents, radioModel: modelId });
    const vol50 = codec.encode(
      { ...vol1, settings: { ...vol1.settings, dstarEmrVolume: { level: 50 } } },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(vol50.contents[0x1a03]).toBe(50);

    writeAscii(contents, 0x02b1, 'W1AW', 8, 0x20);
    contents[0x02b9] = 'H'.charCodeAt(0);
    contents[0x02ba] = 'T'.charCodeAt(0);
    contents[0x02bb] = 0x20;
    contents[0x02bc] = 0x00;
    const slot1 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asList(slot1.settings.dstarMyCall)[0])).toMatchObject({ callsign: 'W1AW', memo: 'HT' });
    const slot1RoundTrip = codec.encode(slot1, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(slot1RoundTrip.contents[0x02bc]).toBe(0x00);

    writeAscii(contents, 0x02bd, 'K5FAR', 8, 0x20);
    const slot2 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asList(slot2.settings.dstarMyCall)[1]).callsign).toBe('K5FAR');
    const zeroSlots = codec.encode(slot2, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect([...zeroSlots.contents.subarray(0x02c9, 0x02f9)].every((byte) => byte === 0)).toBe(true);

    writeAscii(contents, 0x1a61, 'CQ', 20, 0);
    const txMsg = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asList(txMsg.settings.dstarTxMessageText)[0]).text).toBe('CQ');
    expect([...contents.subarray(0x1a63, 0x1a75)].every((byte) => byte === 0)).toBe(true);

    contents[0x1a0b] = 0x01;
    const gpgga = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(gpgga.settings).dstarSentence).gpgga).toBe(true);
    contents[0x1a0b] = 0x10;
    const gprmc = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(gprmc.settings).dstarSentence).gprmc).toBe(true);

    contents[0x1a0b] = 0xd1;
    const withReserved = codec.decode({ contents, radioModel: modelId });
    const keptReserved = codec.encode(withReserved, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(keptReserved.contents[0x1a0b]).toBe(0xd1);

    const toggled = codec.encode(
      {
        ...withReserved,
        settings: {
          ...withReserved.settings,
          dstarSentence: {
            gpgga: true,
            gpgll: true,
            gpgsa: false,
            gpgsv: false,
            gprmc: true,
            gpvtg: false,
          },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(toggled.contents[0x1a0b]).toBe(0xd3);

    const clearedGga = codec.encode(
      {
        ...withReserved,
        settings: {
          ...withReserved.settings,
          dstarSentence: {
            gpgga: false,
            gpgll: true,
            gpgsa: false,
            gpgsv: false,
            gprmc: true,
            gpvtg: false,
          },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(clearedGga.contents[0x1a0b]).toBe(0xd2);

    contents[0x1a0b] = 0xff;
    const allBits = codec.decode({ contents, radioModel: modelId });
    const keptAll = codec.encode(allBits, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(keptAll.contents[0x1a0b]).toBe(0xff);

  // Manual allows at most four sentences; the map does not enforce that limit on write.
    for (const mask of [0x02, 0x04, 0x08, 0x20, 0x3f] as const) {
      contents[0x1a0b] = mask;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[0x1a0b]).toBe(mask);
    }

    const gapOffsets = [0x1a07, 0x1a08, 0x1a09, 0x1a13, 0x1a5f, 0x02f9, 0x1ac5, 0x0309, 0x038c] as const;
    for (const gap of gapOffsets) {
      contents[gap] = 0xa5;
    }
    primeDigitalMenuScalars(contents);
    for (const gap of gapOffsets) {
      contents[gap] = 0xa5;
    }
    contents[0x1a04] = 1;
    const gapEdit = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          dstarRxAfc: { enabled: false },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    for (const gap of gapOffsets) {
      expect(gapEdit.contents[gap], `gap 0x${gap.toString(16)}`).toBe(0xa5);
    }
  });

  it('groups menu 401 My Position records for the settings layout', () => {
    const expectedOrder = [
      ['name', 40101],
      ['latitudeDegrees', 40104],
      ['latitudeMinutes', 40105],
      ['latitudeFraction', 40106],
      ['latitudeHemisphere', 40107],
      ['longitudeDegrees', 40108],
      ['longitudeMinutes', 40109],
      ['longitudeFraction', 40110],
      ['longitudeHemisphere', 40111],
      ['altitudeMeters', 40120],
    ] as const;

    for (const index of [1, 2, 3, 4, 5]) {
      const struct = memoryMap.structs.find((entry) => entry.id === `myPosition${index}`);
      expect(struct?.seek).toBe(`0x${(0x1120 + (index - 1) * 0x20).toString(16).toUpperCase()}`);
      expect(struct?.count).toBeUndefined();
      expect(struct?.fields.some((field) => field.id === '_hemisphereHi' && field.value?.kind === 'integer')).toBe(true);
      expect(struct?.fields.some((field) => field.id === '_hemisphereLo' && field.value?.kind === 'integer')).toBe(true);

      const visible = (struct?.fields ?? []).filter((field) => field.ui);
      const byOrder = [...visible].sort((left, right) => (left.ui?.order ?? 0) - (right.ui?.order ?? 0));
      expect(byOrder.map((field) => [field.id, field.ui?.order])).toEqual(expectedOrder.map(([id, order]) => [id, order]));
      for (const field of visible) {
        expect(field.ui?.record).toEqual({ id: 'gps-my-position', index, label: `My Position ${index}` });
      }
      expect(visible.find((field) => field.id === 'latitudeHemisphere')?.ui?.composite).toEqual({
        id: `mypos${index}-lat`,
        kind: 'coordinate',
        axis: 'lat',
        part: 'hemisphere',
        fractionScale: 10000,
        label: 'Latitude',
      });
      expect(visible.find((field) => field.id === 'longitudeHemisphere')?.ui?.composite).toEqual({
        id: `mypos${index}-lon`,
        kind: 'coordinate',
        axis: 'lon',
        part: 'hemisphere',
        fractionScale: 10000,
        label: 'Longitude',
      });
    }

    const selector = memoryMap.structs.find((entry) => entry.id === 'myPosition');
    expect(selector?.seek).toBe('0x11C0');
    expect(selector?.fields.every((field) => !field.ui?.record)).toBe(true);
  });

  it('decodes and encodes GPS menu 401 My Position hemisphere bits', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    for (const sample of [
      { raw: 0x0b, latitudeHemisphere: 'N', longitudeHemisphere: 'W' },
      { raw: 0x0f, latitudeHemisphere: 'S', longitudeHemisphere: 'W' },
      { raw: 0x07, latitudeHemisphere: 'S', longitudeHemisphere: 'E' },
    ]) {
      contents[0x112c] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const record = asRecord(asRecord(decoded.settings).myPosition1);
      expect(record.latitudeHemisphere).toBe(sample.latitudeHemisphere);
      expect(record.longitudeHemisphere).toBe(sample.longitudeHemisphere);
    }

    const measured = new Uint8Array(500480).fill(0xff);
    measured[0x112c] = 0x0b;
    const decodedMeasured = codec.decode({ contents: measured, radioModel: modelId });
    const south = codec.encode(
      {
        ...decodedMeasured,
        settings: {
          ...decodedMeasured.settings,
          myPosition1: {
            ...asRecord(decodedMeasured.settings.myPosition1),
            latitudeHemisphere: 'S',
          },
        },
      },
      { contents: Uint8Array.from(measured), radioModel: modelId },
    );
    expect(south.contents[0x112c]).toBe(0x0f);

    const east = codec.encode(
      {
        ...decodedMeasured,
        settings: {
          ...decodedMeasured.settings,
          myPosition1: {
            ...asRecord(decodedMeasured.settings.myPosition1),
            latitudeHemisphere: 'S',
            longitudeHemisphere: 'E',
          },
        },
      },
      { contents: Uint8Array.from(measured), radioModel: modelId },
    );
    expect(east.contents[0x112c]).toBe(0x07);
    expect(east.contents[0x112c] & 0x03).toBe(0x03);
    expect(east.contents[0x112c] & 0xf0).toBe(0x00);

    measured[0x112c] = 0xa5;
    const decodedHi = codec.decode({ contents: measured, radioModel: modelId });
    const roundTrip = codec.encode(decodedHi, { contents: Uint8Array.from(measured), radioModel: modelId });
    expect(roundTrip.contents[0x112c]).toBe(0xa5);
  });

  it('decodes and encodes measured GPS menu 400-414 bytes', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(500480).fill(0xff);
    for (const gap of [0x1107, 0x1109, 0x110a, 0x110b, 0x110c, 0x110d, 0x110e, 0x110f, 0x1114, 0x1115, 0x1116, 0x1117, 0x1118, 0x1119, 0x111a, 0x111b] as const) {
      contents[gap] = 0xa5;
    }
    contents[0x1102] = 0;
    contents[0x1104] = 0;
    const position = [0x31, 0x01, 0x00, 0x00, 0x1e, 0x0c, 0x48, 0x0d, 0x61, 0x38, 0x78, 0x1e];
    position.forEach((byte, index) => {
      contents[0x1120 + index] = byte;
    });
    contents[0x112c] = 0x0b;
    contents[0x112d] = 0x5a;
    Buffer.from('TEST', 'ascii').copy(contents, 0x112e);
    contents.fill(0, 0x1132, 0x1136);
    contents.fill(0xff, 0x1136, 0x1140);
    contents[0x1105] = 0x11;
    contents[0x1110] = 0x0a;
    contents[0x1111] = 0;
    contents[0x1112] = 0x01;
    contents[0x1113] = 0;

    for (const sample of [
      { raw: 0x0b, latitudeHemisphere: 'N', longitudeHemisphere: 'W' },
      { raw: 0x0f, latitudeHemisphere: 'S', longitudeHemisphere: 'W' },
      { raw: 0x07, latitudeHemisphere: 'S', longitudeHemisphere: 'E' },
    ]) {
      contents[0x112c] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      const record = asRecord(asRecord(decoded.settings).myPosition1);
      expect(record.latitudeHemisphere).toBe(sample.latitudeHemisphere);
      expect(record.longitudeHemisphere).toBe(sample.longitudeHemisphere);
    }

    const measured = Uint8Array.from(contents);
    measured[0x112c] = 0x0b;
    const decodedMeasured = codec.decode({ contents: measured, radioModel: modelId });
    expect(asRecord(asRecord(decodedMeasured.settings).myPosition1)).toMatchObject({
      altitudeMeters: 305,
      latitudeDegrees: 30,
      latitudeMinutes: 12,
      latitudeFraction: 3400,
      latitudeHemisphere: 'N',
      longitudeDegrees: 97,
      longitudeMinutes: 56,
      longitudeFraction: 7800,
      longitudeHemisphere: 'W',
      name: 'TEST',
    });

    const encodedNew = codec.encode(decodedMeasured, { contents: Uint8Array.from(measured), radioModel: modelId });
    expect([...encodedNew.contents.subarray(0x1120, 0x112c)]).toEqual(position);
    expect(encodedNew.contents[0x112c]).toBe(0x0b);
    expect(Buffer.from(encodedNew.contents.subarray(0x112e, 0x1136)).toString('ascii')).toBe('TEST\0\0\0\0');

    measured[0x112c] = 0xa5;
    const decodedHi = codec.decode({ contents: measured, radioModel: modelId });
    const roundTrip = codec.encode(decodedHi, { contents: Uint8Array.from(measured), radioModel: modelId });
    expect(roundTrip.contents[0x112c]).toBe(0xa5);

    const gpsScalars: Array<{ offset: number; raw: number; structId: string; field: string; expected: string }> = [
      { offset: 0x1100, raw: 0, structId: 'builtInGps', field: 'enabled', expected: 'false' },
      { offset: 0x1100, raw: 1, structId: 'builtInGps', field: 'enabled', expected: 'true' },
      { offset: 0x1101, raw: 0, structId: 'positionAmbiguity', field: 'mode', expected: 'Off' },
      { offset: 0x1101, raw: 1, structId: 'positionAmbiguity', field: 'mode', expected: '1-Digit' },
      { offset: 0x1101, raw: 2, structId: 'positionAmbiguity', field: 'mode', expected: '2-Digit' },
      { offset: 0x1101, raw: 3, structId: 'positionAmbiguity', field: 'mode', expected: '3-Digit' },
      { offset: 0x1101, raw: 4, structId: 'positionAmbiguity', field: 'mode', expected: '4-Digit' },
      { offset: 0x1103, raw: 0, structId: 'gpsBatterySaver', field: 'saver', expected: 'Off' },
      { offset: 0x1103, raw: 1, structId: 'gpsBatterySaver', field: 'saver', expected: '1 min' },
      { offset: 0x1103, raw: 2, structId: 'gpsBatterySaver', field: 'saver', expected: '2 min' },
      { offset: 0x1103, raw: 3, structId: 'gpsBatterySaver', field: 'saver', expected: '4 min' },
      { offset: 0x1103, raw: 4, structId: 'gpsBatterySaver', field: 'saver', expected: '8 min' },
      { offset: 0x1103, raw: 5, structId: 'gpsBatterySaver', field: 'saver', expected: 'Auto' },
      { offset: 0x11c0, raw: 0, structId: 'myPosition', field: 'source', expected: 'My Position 1' },
      { offset: 0x11c0, raw: 1, structId: 'myPosition', field: 'source', expected: 'My Position 2' },
      { offset: 0x11c0, raw: 2, structId: 'myPosition', field: 'source', expected: 'My Position 3' },
      { offset: 0x11c0, raw: 3, structId: 'myPosition', field: 'source', expected: 'My Position 4' },
      { offset: 0x11c0, raw: 4, structId: 'myPosition', field: 'source', expected: 'My Position 5' },
      { offset: 0x11c0, raw: 5, structId: 'myPosition', field: 'source', expected: 'GPS' },
      { offset: 0x1106, raw: 0, structId: 'trackLog', field: 'enabled', expected: 'false' },
      { offset: 0x1106, raw: 1, structId: 'trackLog', field: 'enabled', expected: 'true' },
      { offset: 0x1108, raw: 0, structId: 'trackLogRecordMethod', field: 'method', expected: 'Time' },
      { offset: 0x1108, raw: 1, structId: 'trackLogRecordMethod', field: 'method', expected: 'Distance' },
      { offset: 0x1108, raw: 2, structId: 'trackLogRecordMethod', field: 'method', expected: 'Beacon' },
    ];

    for (const sample of gpsScalars) {
      contents[sample.offset] = sample.raw;
      const settings = asRecord(codec.decode({ contents, radioModel: modelId }).settings);
      expect(String(asRecord(settings[sample.structId])[sample.field])).toBe(sample.expected);
    }

    expect(asRecord(asRecord(codec.decode({ contents, radioModel: modelId }).settings).gpsSentence)).toMatchObject({
      gpgga: true,
      gpgll: false,
      gpgsa: false,
      gpgsv: false,
      gprmc: true,
      gpvtg: false,
    });

    contents[0x1105] = 0xd1;
    const withReserved = codec.decode({ contents, radioModel: modelId });
    expect(codec.encode(withReserved, { contents: Uint8Array.from(contents), radioModel: modelId }).contents[0x1105]).toBe(0xd1);
    const gllOn = codec.encode(
      {
        ...withReserved,
        settings: {
          ...withReserved.settings,
          gpsSentence: {
            ...asRecord(withReserved.settings.gpsSentence),
            gpgll: true,
          },
        },
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );
    expect(gllOn.contents[0x1105]).toBe(0xd3);

  // Record-level reserved bytes and post-name filler stay unmapped on encode.
    contents[0x1122] = 0x5a;
    contents[0x1123] = 0x5a;
    contents[0x112d] = 0x5a;
    const beforeHoles = Uint8Array.from(contents);
    const renamed = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          myPosition1: {
            ...asRecord(codec.decode({ contents, radioModel: modelId }).settings.myPosition1),
            name: 'ALTNAME',
          },
        },
      },
      { contents: beforeHoles, radioModel: modelId },
    );
    expect(renamed.contents[0x1122]).toBe(0x5a);
    expect(renamed.contents[0x1123]).toBe(0x5a);
    expect(renamed.contents[0x112d]).toBe(0x5a);
    for (const offset of [0x1136, 0x1137, 0x1138, 0x1139, 0x113a, 0x113b, 0x113c, 0x113d, 0x113e, 0x113f] as const) {
      expect(renamed.contents[offset]).toBe(0xff);
    }

    contents[0x1110] = 0x02;
    contents[0x1111] = 0x00;
    const interval2 = codec.decode({ contents, radioModel: modelId });
    expect(codec.encode(interval2, { contents: Uint8Array.from(contents), radioModel: modelId }).contents.subarray(0x1110, 0x1112)).toEqual(
      Uint8Array.from([0x02, 0x00]),
    );
    contents[0x1110] = 0xf1;
    contents[0x1111] = 0x03;
    const interval1009 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(interval1009.settings).trackLogInterval).seconds).toBe(1009);
    expect(codec.encode(interval1009, { contents: Uint8Array.from(contents), radioModel: modelId }).contents.subarray(0x1110, 0x1112)).toEqual(
      Uint8Array.from([0xf1, 0x03]),
    );
    contents[0x1110] = 0x08;
    contents[0x1111] = 0x07;
    const interval1800 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(interval1800.settings).trackLogInterval).seconds).toBe(1800);
    expect(codec.encode(interval1800, { contents: Uint8Array.from(contents), radioModel: modelId }).contents.subarray(0x1110, 0x1112)).toEqual(
      Uint8Array.from([0x08, 0x07]),
    );

    contents[0x1112] = 0xf4;
    contents[0x1113] = 0x01;
    const distance500 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(distance500.settings).trackLogDistance).hundredths).toBe(500);
    expect(codec.encode(distance500, { contents: Uint8Array.from(contents), radioModel: modelId }).contents.subarray(0x1112, 0x1114)).toEqual(
      Uint8Array.from([0xf4, 0x01]),
    );
    contents[0x1112] = 0xe7;
    contents[0x1113] = 0x03;
    const distance999 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(asRecord(distance999.settings).trackLogDistance).hundredths).toBe(999);
    expect(codec.encode(distance999, { contents: Uint8Array.from(contents), radioModel: modelId }).contents.subarray(0x1112, 0x1114)).toEqual(
      Uint8Array.from([0xe7, 0x03]),
    );

    for (const base of [0x1140, 0x1160, 0x1180, 0x11a0]) {
      contents.fill(0, base, base + 0x16);
      contents[base + 0x0c] = 0x0b;
    }
    const strideRoundTrip = codec.encode(codec.decode({ contents, radioModel: modelId }), { contents: Uint8Array.from(contents), radioModel: modelId });
    for (const base of [0x1140, 0x1160, 0x1180, 0x11a0]) {
      expect(strideRoundTrip.contents[base + 0x0c]).toBe(0x0b);
    }

    const gapOffsets = [0x1107, 0x1109, 0x110a, 0x110b, 0x110c, 0x110d, 0x110e, 0x110f] as const;
    for (const gap of gapOffsets) {
      contents[gap] = 0xa5;
    }
    const gapBase = Uint8Array.from(contents);
    const builtInOn = codec.encode(
      {
        ...codec.decode({ contents, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents, radioModel: modelId }).settings,
          builtInGps: { enabled: true },
        },
      },
      { contents: gapBase, radioModel: modelId },
    );
    expect(builtInOn.contents[0x1100]).toBe(1);
    for (const gap of gapOffsets) {
      expect(builtInOn.contents[gap], `gap 0x${gap.toString(16)}`).toBe(0xa5);
    }
    for (const gap of [0x1114, 0x1115, 0x1116, 0x1117, 0x1118] as const) {
      expect(
        codec.encode(codec.decode({ contents, radioModel: modelId }), { contents: Uint8Array.from(contents), radioModel: modelId }).contents[gap],
      ).toBe(0xa5);
    }
  });

  it('encodes and decodes measured GPS menus 403 and 405', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const holeOffsets = [
      0x1107, 0x1109, 0x110a, 0x110b, 0x110c, 0x110d, 0x110e, 0x110f, 0x1114, 0x1115, 0x1116, 0x1117, 0x1118, 0x1119,
      0x111a, 0x111b,
    ] as const;
    const contents = new Uint8Array(500480).fill(0xff);
    for (const hole of holeOffsets) {
      contents[hole] = 0xa5;
    }
    contents[0x1103] = 0x05;
    contents[0x1104] = 0x01;

    function expectHolesUnchanged(image: Uint8Array): void {
      for (const hole of holeOffsets) {
        expect(image[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
      }
    }

    for (const sample of [
      { offset: 0x1102, raw: 0x00, structId: 'gpsOperatingMode', field: 'mode', expected: 'Normal' },
      { offset: 0x1102, raw: 0x01, structId: 'gpsOperatingMode', field: 'mode', expected: 'GPS Receiver' },
      { offset: 0x1104, raw: 0x00, structId: 'gpsPcOutput', field: 'enabled', expected: 'false' },
      { offset: 0x1104, raw: 0x01, structId: 'gpsPcOutput', field: 'enabled', expected: 'true' },
    ] as const) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field])).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expectHolesUnchanged(encoded.contents);
    }

    const base403 = Uint8Array.from(contents);
    base403[0x1102] = 0x00;
    base403[0x1103] = 0x05;
    base403[0x1104] = 0x01;
    const receiver = codec.encode(
      {
        ...codec.decode({ contents: base403, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents: base403, radioModel: modelId }).settings,
          gpsOperatingMode: { mode: 'GPS Receiver' },
        },
      },
      { contents: Uint8Array.from(base403), radioModel: modelId },
    );
    expect(receiver.contents[0x1102]).toBe(0x01);
    expect(receiver.contents[0x1103]).toBe(0x05);
    expect(receiver.contents[0x1104]).toBe(0x01);
    expectHolesUnchanged(receiver.contents);

    const base405 = Uint8Array.from(contents);
    base405[0x1102] = 0x01;
    base405[0x1103] = 0x05;
    base405[0x1104] = 0x00;
    const pcOn = codec.encode(
      {
        ...codec.decode({ contents: base405, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents: base405, radioModel: modelId }).settings,
          gpsPcOutput: { enabled: true },
        },
      },
      { contents: Uint8Array.from(base405), radioModel: modelId },
    );
    expect(pcOn.contents[0x1104]).toBe(0x01);
    expect(pcOn.contents[0x1102]).toBe(0x01);
    expect(pcOn.contents[0x1103]).toBe(0x05);
    expectHolesUnchanged(pcOn.contents);
  });

  it('encodes and decodes measured menus 100 and 203', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(bufferSize(memoryConfig)).fill(0xff);
    contents.fill(0xa5, 0x0768, 0x0770);

    writeLittleEndian32(contents, 0x0750, 136_000_000);
    writeLittleEndian32(contents, 0x0754, 174_000_000);
    writeLittleEndian32(contents, 0x0758, 216_000_000);
    writeLittleEndian32(contents, 0x075c, 260_000_000);
    writeLittleEndian32(contents, 0x0760, 410_000_000);
    writeLittleEndian32(contents, 0x0764, 470_000_000);

    const limitsDecoded = codec.decode({ contents, radioModel: modelId });
    const limits = asList(limitsDecoded.settings.programmableVfoLimits);
    expect(asRecord(limits[0]).lowerLimitHz).toBe(136_000_000);
    expect(asRecord(limits[0]).upperLimitHz).toBe(174_000_000);
    expect(asRecord(limits[1]).lowerLimitHz).toBe(216_000_000);
    expect(asRecord(limits[1]).upperLimitHz).toBe(260_000_000);
    expect(asRecord(limits[2]).lowerLimitHz).toBe(410_000_000);
    expect(asRecord(limits[2]).upperLimitHz).toBe(470_000_000);

    limitsDecoded.settings.programmableVfoLimits = [
      { lowerLimitHz: 137_000_000, upperLimitHz: 173_000_000 },
      { lowerLimitHz: 216_000_000, upperLimitHz: 260_000_000 },
      { lowerLimitHz: 411_000_000, upperLimitHz: 469_000_000 },
    ];
    const limitsEncoded = codec.encode(limitsDecoded, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(limitsEncoded.contents[0x0750]).toBe(0x40);
    expect(limitsEncoded.contents[0x0751]).toBe(0x74);
    expect(limitsEncoded.contents[0x0752]).toBe(0x2a);
    expect(limitsEncoded.contents[0x0753]).toBe(0x08);
    expect(limitsEncoded.contents[0x0754]).toBe(0x40);
    expect(limitsEncoded.contents[0x0755]).toBe(0xc5);
    expect(limitsEncoded.contents[0x0756]).toBe(0x4f);
    expect(limitsEncoded.contents[0x0757]).toBe(0x0a);
    expect(limitsEncoded.contents.subarray(0x0758, 0x0760)).toEqual(contents.subarray(0x0758, 0x0760));
    expect(limitsEncoded.contents[0x0760]).toBe(0xc0);
    expect(limitsEncoded.contents[0x0761]).toBe(0x5c);
    expect(limitsEncoded.contents[0x0762]).toBe(0x7f);
    expect(limitsEncoded.contents[0x0763]).toBe(0x18);
    expect(limitsEncoded.contents[0x0764]).toBe(0x40);
    expect(limitsEncoded.contents[0x0765]).toBe(0x5f);
    expect(limitsEncoded.contents[0x0766]).toBe(0xf4);
    expect(limitsEncoded.contents[0x0767]).toBe(0x1b);
    expect(limitsEncoded.contents.subarray(0x0768, 0x0770)).toEqual(contents.subarray(0x0768, 0x0770));

    const linkContents = Uint8Array.from(limitsEncoded.contents);
    linkContents[0x10a0] = 0x01;
    linkContents[0x10a1] = 0x05;
    const linkDecoded = codec.decode({ contents: linkContents, radioModel: modelId });
    const links = asList(linkDecoded.settings.groupLink);
    expect(asRecord(links[0]).group).toBe(1);
    expect(asRecord(links[1]).group).toBe(5);
    expect(links[2]).toBeNull();

    const clearedLink = codec.encode(
      {
        ...linkDecoded,
        settings: {
          ...linkDecoded.settings,
          groupLink: links.map((item, index) => (index === 0 ? null : item)),
        },
      },
      { contents: Uint8Array.from(linkContents), radioModel: modelId },
    );
    expect(clearedLink.contents[0x10a0]).toBe(0xff);
    expect(clearedLink.contents[0x10a1]).toBe(0x05);
    expect(clearedLink.contents[0x10be]).toBe(0xff);
    expect(codec.decode({ contents: clearedLink.contents, radioModel: modelId }).settings.groupLink[0]).toBeNull();
  });

  it('encodes and decodes measured FM menus 700, 701, and 710', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const autoMuteStruct = memoryMap.structs.find((entry) => entry.id === 'fmAutoMuteReturnTime');
    const autoMuteSeconds = autoMuteStruct?.fields.find((field) => field.id === 'seconds');
    expect(autoMuteSeconds?.value).toMatchObject({ kind: 'integer', min: 1, max: 10 });

    const holeOffsets = [
      0x1033, 0x1034, 0x1035, 0x1036, 0x1037, 0x1038, 0x1039, 0x103a, 0x103b, 0x103c, 0x103d, 0x103e, 0x103f, 0x1042,
      0x039e, 0x039f, 0x03a0, 0x03a1, 0x03a2, 0x03a3,
    ] as const;
    const contents = new Uint8Array(500480).fill(0xff);
    for (const hole of holeOffsets) {
      contents[hole] = 0xa5;
    }
    contents[0x1041] = 0x03;

    function expectHolesUnchanged(image: Uint8Array): void {
      for (const hole of holeOffsets) {
        expect(image[hole], `hole 0x${hole.toString(16)}`).toBe(0xa5);
      }
    }

    function seedFmRecordPads(base: number): void {
      contents[base + 0x15] = 0xa5;
      contents[base + 0x16] = 0xa5;
      contents[base + 0x17] = 0xa5;
    }

    function expectFmUsedPads(image: Uint8Array, base: number): void {
      expect(image[base + 0x15], `pad 0x${(base + 0x15).toString(16)}`).toBe(0xa5);
      expect(image[base + 0x16], `pad 0x${(base + 0x16).toString(16)}`).toBe(0xa5);
      expect(image[base + 0x17], `pad 0x${(base + 0x17).toString(16)}`).toBe(0xa5);
    }

    function seedFm0Used(): void {
      const base = 0x04cd00;
      contents[base + 0] = 0xa0;
      contents[base + 1] = 0x4c;
      contents[base + 2] = 0x40;
      contents[base + 3] = 0x05;
      contents[base + 4] = 0x00;
      writeAscii(contents, base + 0x05, 'TEST0', 16, 0);
      seedFmRecordPads(base);
    }

    for (const sample of [
      { offset: 0x1040, raw: 0x00, structId: 'fmRadioMode', field: 'enabled', expected: 'false' },
      { offset: 0x1040, raw: 0x01, structId: 'fmRadioMode', field: 'enabled', expected: 'true' },
      { offset: 0x1041, raw: 0x01, structId: 'fmAutoMuteReturnTime', field: 'seconds', expected: '1' },
      { offset: 0x1041, raw: 0x03, structId: 'fmAutoMuteReturnTime', field: 'seconds', expected: '3' },
      { offset: 0x1041, raw: 0x0a, structId: 'fmAutoMuteReturnTime', field: 'seconds', expected: '10' },
    ] as const) {
      contents[sample.offset] = sample.raw;
      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(String(asRecord(asRecord(decoded.settings)[sample.structId])[sample.field])).toBe(sample.expected);
      const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
      expect(encoded.contents[sample.offset]).toBe(sample.raw);
      expectHolesUnchanged(encoded.contents);
    }

    const base700 = Uint8Array.from(contents);
    base700[0x1040] = 0x00;
    base700[0x1041] = 0x0a;
    const modeOn = codec.encode(
      {
        ...codec.decode({ contents: base700, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents: base700, radioModel: modelId }).settings,
          fmRadioMode: { enabled: true },
        },
      },
      { contents: Uint8Array.from(base700), radioModel: modelId },
    );
    expect(modeOn.contents[0x1040]).toBe(0x01);
    expect(modeOn.contents[0x1041]).toBe(0x0a);
    expectHolesUnchanged(modeOn.contents);

    const base701 = Uint8Array.from(contents);
    base701[0x1040] = 0x01;
    base701[0x1041] = 0x05;
    const muteTime = codec.encode(
      {
        ...codec.decode({ contents: base701, radioModel: modelId }),
        settings: {
          ...codec.decode({ contents: base701, radioModel: modelId }).settings,
          fmAutoMuteReturnTime: { seconds: 7 },
        },
      },
      { contents: Uint8Array.from(base701), radioModel: modelId },
    );
    expect(muteTime.contents[0x1041]).toBe(0x07);
    expect(muteTime.contents[0x1040]).toBe(0x01);
    expectHolesUnchanged(muteTime.contents);

    seedFm0Used();
    const fm1Base = 0x04cd00 + 24;
    contents[fm1Base + 0] = 0xe0;
    contents[fm1Base + 1] = 0xa9;
    contents[fm1Base + 2] = 0x06;
    contents[fm1Base + 3] = 0x06;
    contents[fm1Base + 4] = 0x00;
    writeAscii(contents, fm1Base + 0x05, 'TEST1', 16, 0);
    seedFmRecordPads(fm1Base);

    const fm9Base = 0x04cd00 + 9 * 24;
    contents[fm9Base + 0] = 0x60;
    contents[fm9Base + 1] = 0x6c;
    contents[fm9Base + 2] = 0x6e;
    contents[fm9Base + 3] = 0x06;
    contents[fm9Base + 4] = 0x00;
    writeAscii(contents, fm9Base + 0x05, 'ABCDEFGHIJKLMNOP', 16, 0);
    seedFmRecordPads(fm9Base);

    const fm2Base = 0x04cd00 + 2 * 24;
    contents.fill(0xff, fm2Base, fm2Base + 5);
    contents.fill(0x00, fm2Base + 5, fm2Base + 21);
    contents.fill(0xff, fm2Base + 21, fm2Base + 24);
    const emptyFm2 = Uint8Array.from(contents.subarray(fm2Base, fm2Base + 24));

    const measured = codec.decode({ contents, radioModel: modelId });
    const list = asList(measured.settings.fmRadioList);
    expect(asRecord(list[0]).freq).toBe(88_100_000);
    expect(asRecord(list[0]).name).toBe('TEST0');
    expect(asRecord(list[1]).freq).toBe(101_100_000);
    expect(asRecord(list[1]).name).toBe('TEST1');
    expect(asRecord(list[9]).freq).toBe(107_900_000);
    expect(asRecord(list[9]).name).toBe('ABCDEFGHIJKLMNOP');
    expect(list[2]).toBeNull();

    const roundTrip = codec.encode(measured, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(roundTrip.contents.subarray(0x04cd00, 0x04cd00 + 24)).toEqual(contents.subarray(0x04cd00, 0x04cd00 + 24));
    expect(roundTrip.contents.subarray(fm1Base, fm1Base + 24)).toEqual(contents.subarray(fm1Base, fm1Base + 24));
    expect(roundTrip.contents.subarray(fm9Base, fm9Base + 24)).toEqual(contents.subarray(fm9Base, fm9Base + 24));
    expect(roundTrip.contents.subarray(fm2Base, fm2Base + 24)).toEqual(emptyFm2);
    expectFmUsedPads(roundTrip.contents, 0x04cd00);
    expectFmUsedPads(roundTrip.contents, fm1Base);
    expectFmUsedPads(roundTrip.contents, fm9Base);
    expectHolesUnchanged(roundTrip.contents);

    const clearBase = Uint8Array.from(roundTrip.contents);
    clearBase[0x04cd00 + 0x15] = 0xff;
    clearBase[0x04cd00 + 0x16] = 0xff;
    clearBase[0x04cd00 + 0x17] = 0xff;

    const cleared = codec.encode(
      {
        ...measured,
        settings: {
          ...measured.settings,
          fmRadioList: list.map((item, index) =>
            index === 0 ? { freq: 0xffff_ffff, used: 0xff, name: '' } : item,
          ),
        },
      },
      { contents: clearBase, radioModel: modelId },
    );
    const emptyRecord = cleared.contents.subarray(0x04cd00, 0x04cd00 + 24);
    expect([...emptyRecord]).toEqual([
      0xff, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0xff, 0xff, 0xff,
    ]);
    expect(codec.decode({ contents: cleared.contents, radioModel: modelId }).settings.fmRadioList[0]).toBeNull();
    expectHolesUnchanged(cleared.contents);

    const longNameTrip = codec.encode(
      {
        ...measured,
        settings: {
          ...measured.settings,
          fmRadioList: list.map((item, index) =>
            index === 0 && item && typeof item === 'object'
              ? { ...(item as Record<string, unknown>), name: 'ABCDEFGHIJKLMNOPQ' }
              : item,
          ),
        },
      },
      { contents: Uint8Array.from(roundTrip.contents), radioModel: modelId },
    );
    expect(
      asRecord(asList(codec.decode({ contents: longNameTrip.contents, radioModel: modelId }).settings.fmRadioList)[0])
        .name,
    ).toBe('ABCDEFGHIJKLMNOP');
    expectFmUsedPads(longNameTrip.contents, 0x04cd00);
    expectHolesUnchanged(longNameTrip.contents);
  });
});
