import { type RadioMemoryConfig, type RadioMemoryMap, type RadioModelId } from '@springfield/ham-radio-api';
import { collectMemoryMapUiFields, createMemoryMapCodec, SchemaValidator } from '@springfield/ham-radio-utils';
import { MockLogLayer } from 'loglayer';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const rootDirectory = join(dirname(fileURLToPath(import.meta.url)), '../..');
const pmStructIds = ['pm0A', 'pm0B', 'pm0Control', 'powerOn', 'pm0Memory', 'pm0', 'pm0Bands'] as const;
const pmSlots = ['PM0 (OFF)', 'PM1', 'PM2', 'PM3', 'PM4', 'PM5'] as const;

function loadTmD710a() {
  const memoryMap = JSON.parse(readFileSync(join(rootDirectory, 'src/shared/memory-maps/tm-d710a-settings.json'), 'utf8')) as RadioMemoryMap;
  const radioConfig = JSON.parse(readFileSync(join(rootDirectory, 'configs/kenwood-tm-d710a.json'), 'utf8')) as {
    memoryConfig: RadioMemoryConfig;
    id: { model: string };
  };

  return {
    memoryMap,
    memoryConfig: radioConfig.memoryConfig,
    modelId: radioConfig.id.model as RadioModelId,
  };
}

function bufferSize(memoryConfig: RadioMemoryConfig): number {
  return Math.max(...Object.values(memoryConfig.segments).map((segment) => segment.endAddress)) + 1;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

describe('TM-D710A settings memory map', () => {
  it('passes validateMemoryMap', () => {
    const { memoryMap } = loadTmD710a();
    const result = new SchemaValidator().validateMemoryMap(memoryMap);

    expect(result.valid, result.errors?.join('; ')).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('tags PM struct UI fields with profileId and keeps un-suffixed labels', () => {
    const { memoryMap } = loadTmD710a();
    const fields = collectMemoryMapUiFields(memoryMap);
    const profiled = fields.filter((field) => (pmStructIds as readonly string[]).includes(field.structId));
    const pf1key = profiled.filter((field) => field.fieldId === 'pf1key');

    expect(profiled.length).toBeGreaterThan(0);
    expect(profiled.every((field) => field.profileId === 'pm')).toBe(true);
    expect(pf1key.map((field) => field.path)).toEqual(['pm0.0.pf1key', 'pm0.1.pf1key', 'pm0.2.pf1key', 'pm0.3.pf1key', 'pm0.4.pf1key', 'pm0.5.pf1key']);
    expect(pf1key.map((field) => field.ui.label)).toEqual(['Front panel PF1', 'Front panel PF1', 'Front panel PF1', 'Front panel PF1', 'Front panel PF1', 'Front panel PF1']);
    expect(profiled.every((field) => !/ \d+$/.test(field.ui.label))).toBe(true);
  });

  it('decodes and encodes block1.pmrecall across PM0 (OFF) through PM5', () => {
    const { memoryMap, memoryConfig, modelId } = loadTmD710a();
    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });

    for (const [index, label] of pmSlots.entries()) {
      const contents = new Uint8Array(bufferSize(memoryConfig)).fill(0xff);
      contents[0x0016] = index;

      const decoded = codec.decode({ contents, radioModel: modelId });
      expect(asRecord(decoded.settings.block1).pmrecall).toBe(label);

      const encoded = codec.encode(
        {
          channels: decoded.channels,
          settings: {
            ...decoded.settings,
            block1: { ...asRecord(decoded.settings.block1), pmrecall: label },
          },
        },
        { contents, radioModel: modelId },
      );

      expect(encoded.contents[0x0016]).toBe(index);
    }
  });
});
