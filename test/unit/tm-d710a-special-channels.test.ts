import {
  Frequency,
  type RadioMemoryConfig,
  type RadioMemoryMap,
  type RadioModelId,
  RadioToneType,
} from '@springfield/ham-radio-api';
import {
  createMemoryMapCodec,
  memoryMapChannelRecordCount,
  memoryMapRegularChannelCapacity,
  memoryMapSpecialChannelLabel,
  memoryMapSpecialsConsistencyErrors,
} from '@springfield/ham-radio-utils';
import { MockLogLayer } from 'loglayer';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const rootDirectory = join(dirname(fileURLToPath(import.meta.url)), '../..');

const specialLabels = [
  'L0',
  'U0',
  'L1',
  'U1',
  'L2',
  'U2',
  'L3',
  'U3',
  'L4',
  'U4',
  'L5',
  'U5',
  'L6',
  'U6',
  'L7',
  'U7',
  'L8',
  'U8',
  'L9',
  'U9',
  'WX1',
  'WX2',
  'WX3',
  'WX4',
  'WX5',
  'WX6',
  'WX7',
  'WX8',
  'WX9',
  'WX10',
] as const;

function loadTmD710a() {
  const memoryMap = JSON.parse(
    readFileSync(join(rootDirectory, 'src/shared/memory-maps/tm-d710a-settings.json'), 'utf8'),
  ) as RadioMemoryMap;
  const radioConfig = JSON.parse(readFileSync(join(rootDirectory, 'configs/kenwood-tm-d710a.json'), 'utf8')) as {
    version: string;
    minApiVersion: string;
    memoryConfig: RadioMemoryConfig;
    id: { model: string };
  };

  return {
    memoryMap,
    memoryConfig: radioConfig.memoryConfig,
    modelId: radioConfig.id.model as RadioModelId,
    version: radioConfig.version,
    minApiVersion: radioConfig.minApiVersion,
  };
}

function bufferSize(memoryConfig: RadioMemoryConfig): number {
  return Math.max(...Object.values(memoryConfig.segments).map((segment) => segment.endAddress)) + 1;
}

function channelRecordOffset(index: number): number {
  return 0x1700 + index * 16;
}

function writeLittleEndian32(contents: Uint8Array, offset: number, hz: number): void {
  contents[offset] = hz & 0xff;
  contents[offset + 1] = (hz >> 8) & 0xff;
  contents[offset + 2] = (hz >> 16) & 0xff;
  contents[offset + 3] = (hz >> 24) & 0xff;
}

function writeSpecialRecord(
  contents: Uint8Array,
  index: number,
  record: { freq: number; name: string; band: number },
): void {
  const memoryOffset = channelRecordOffset(index);
  writeLittleEndian32(contents, memoryOffset, record.freq);
  contents[memoryOffset + 4] = 0;
  contents[memoryOffset + 5] = 0;
  contents[memoryOffset + 6] = 0;
  contents[memoryOffset + 7] = 8;
  contents[memoryOffset + 8] = 8;
  contents[memoryOffset + 9] = 0;
  writeLittleEndian32(contents, memoryOffset + 10, 0);
  contents[0x0e00 + index * 2] = record.band;
  contents[0x0e00 + index * 2 + 1] = 0;

  const nameOffset = index >= 1020 ? 0x77e0 + (index - 1020) * 8 : 0x5800 + index * 8;
  const padded = record.name.padEnd(8, ' ');
  for (let nameIndex = 0; nameIndex < 8; nameIndex += 1) {
    contents[nameOffset + nameIndex] = padded.charCodeAt(nameIndex);
  }
}

describe('TM-D710A special channels', () => {
  const { memoryMap, memoryConfig, modelId, version, minApiVersion } = loadTmD710a();

  it('bumps the driver for special channel metadata', () => {
    expect(version).toBe('1.19.0');
    expect(minApiVersion).toBe('18.11.0');
  });

  it('validates specials metadata against ham-radio-utils', () => {
    expect(memoryMapSpecialsConsistencyErrors(memoryMap)).toEqual([]);
    expect(memoryMapChannelRecordCount(memoryMap)).toBe(1030);
    expect(memoryMapRegularChannelCapacity(memoryMap)).toBe(1000);
    expect(memoryMap.channelBindings?.specials?.start).toBe(1000);
    expect(memoryMap.channelBindings?.specials?.labels).toHaveLength(30);
  });

  it('maps L0, U9, WX1, and WX10 labels from start 1000', () => {
    expect(memoryMap.channelBindings!.specials!.labels).toEqual([...specialLabels]);
    expect(memoryMapSpecialChannelLabel(memoryMap, 1000)).toBe('L0');
    expect(memoryMapSpecialChannelLabel(memoryMap, 1019)).toBe('U9');
    expect(memoryMapSpecialChannelLabel(memoryMap, 1020)).toBe('WX1');
    expect(memoryMapSpecialChannelLabel(memoryMap, 1029)).toBe('WX10');
    expect(memoryMapSpecialChannelLabel(memoryMap, 999)).toBeUndefined();
    expect(memoryMapSpecialChannelLabel(memoryMap, 1030)).toBeUndefined();
  });

  it('decodes L0, U9, WX1, and WX10 from the scan-pair and weather addresses', () => {
    expect(channelRecordOffset(1000)).toBe(0x5580);
    expect(channelRecordOffset(1019)).toBe(0x5580 + 32 * 9 + 16);
    expect(channelRecordOffset(1020)).toBe(0x56c0);
    expect(channelRecordOffset(1029)).toBe(0x5750);
    expect(0x5800 + 1020 * 8).toBe(0x77e0);

    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(bufferSize(memoryConfig)).fill(0xff);

    writeSpecialRecord(contents, 1000, { freq: 144_200_000, name: 'L0', band: 5 });
    writeSpecialRecord(contents, 1019, { freq: 440_000_000, name: 'U9', band: 8 });
    writeSpecialRecord(contents, 1020, { freq: 162_550_000, name: 'WX1', band: 5 });
    writeSpecialRecord(contents, 1029, { freq: 162_400_000, name: 'WX10', band: 5 });

    const callBytes = Uint8Array.from(contents.subarray(0x5760, 0x5780));
    const decoded = codec.decode({ contents, radioModel: modelId });
    const byNumber = new Map(decoded.channels.map((entry) => [entry.channelNumber, entry]));

    expect(byNumber.get(1000)?.radioChannel).toMatchObject({ receiveFrequency: 144_200_000, name: 'L0' });
    expect(byNumber.get(1019)?.radioChannel).toMatchObject({ receiveFrequency: 440_000_000, name: 'U9' });
    expect(byNumber.get(1020)?.radioChannel).toMatchObject({ receiveFrequency: 162_550_000, name: 'WX1' });
    expect(byNumber.get(1029)?.radioChannel).toMatchObject({ receiveFrequency: 162_400_000, name: 'WX10' });
    expect(decoded.channels.some((entry) => entry.channelNumber === 1030 || entry.channelNumber === 1031)).toBe(false);

    const encoded = codec.encode(decoded, { contents: Uint8Array.from(contents), radioModel: modelId });
    expect(encoded.contents.subarray(0x5760, 0x5780)).toEqual(callBytes);
    expect(encoded.contents.subarray(channelRecordOffset(1000), channelRecordOffset(1000) + 4)).toEqual(
      Uint8Array.from([144_200_000 & 0xff, (144_200_000 >> 8) & 0xff, (144_200_000 >> 16) & 0xff, (144_200_000 >> 24) & 0xff]),
    );
  });

  it('keeps an empty special slot on the original bytes through encode', () => {
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(bufferSize(memoryConfig)).fill(0xff);
    const before = Uint8Array.from(contents.subarray(channelRecordOffset(1001), channelRecordOffset(1001) + 16));

    const decoded = codec.decode({ contents, radioModel: modelId });
    expect(decoded.channels.some((entry) => entry.channelNumber === 1001)).toBe(false);

    const encoded = codec.encode(
      {
        channels: [
          {
            channelNumber: 0,
            radioChannel: {
              name: 'LOCAL',
              receiveFrequency: Frequency(146_520_000),
              receiveTone: { tone: 0, type: RadioToneType.CTCSS },
              transmitFrequency: Frequency(146_520_000),
              transmitTone: { tone: 0, type: RadioToneType.CTCSS },
            },
            settings: { mode: 'FM', duplex: '' },
          },
        ],
        settings: decoded.settings,
      },
      { contents: Uint8Array.from(contents), radioModel: modelId },
    );

    expect(encoded.contents.subarray(channelRecordOffset(1001), channelRecordOffset(1001) + 16)).toEqual(before);
  });
});
