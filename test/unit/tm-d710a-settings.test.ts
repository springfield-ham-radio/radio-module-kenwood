import { type RadioMemoryConfig, type RadioMemoryMap, type RadioModelId } from '@springfield/ham-radio-api';
import { collectMemoryMapUiFields, collectMemoryMapUiGroups, createMemoryMapCodec, SchemaValidator } from '@springfield/ham-radio-utils';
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

function writeAscii(contents: Uint8Array, offset: number, text: string, length: number, pad = 0xff): void {
  for (let index = 0; index < length; index += 1) {
    contents[offset + index] = index < text.length ? (text.codePointAt(index) ?? pad) : pad;
  }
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

  it('groups PF keys and key locks into separate subgroups in menu order', () => {
    const { memoryMap } = loadTmD710a();
    const keys = collectMemoryMapUiGroups(memoryMap).find((group) => group.id === 'keys');
    const pfKeys = keys?.groups.find((group) => group.id === 'pf-keys');
    const locks = keys?.groups.find((group) => group.id === 'locks');

    expect(keys?.groups.map((group) => ({ id: group.id, label: group.label }))).toEqual([
      { id: 'pf-keys', label: 'PF Keys' },
      { id: 'locks', label: 'Key Locks' },
    ]);
    expect([...new Set(pfKeys?.fields.map((field) => field.fieldId))]).toEqual(['pf1key', 'pf2key', 'micpf1', 'micpf2', 'micpf3', 'micpf4']);
    expect(pfKeys?.fields.filter((field) => field.arrayIndex === 0).map((field) => field.ui.menu?.number)).toEqual([507, 508, 509, 510, 511, 512]);
    expect([...new Set(locks?.fields.map((field) => field.fieldId))]).toEqual(['pnlklk', 'miclck']);
    expect(locks?.fields.filter((field) => field.fieldId === 'pnlklk' || field.arrayIndex === 0).map((field) => field.path)).toEqual(['block1.pnlklk', 'pm0.0.miclck']);
  });

  it('splits programmable memory fields into three basic subgroups', () => {
    const { memoryMap } = loadTmD710a();
    const basic = collectMemoryMapUiGroups(memoryMap).find((group) => group.id === 'basic');
    const profiles = basic?.groups.find((group) => group.id === 'profiles');
    const pmGroupNames = basic?.groups.find((group) => group.id === 'pm-group-names');
    const pmListNames = basic?.groups.find((group) => group.id === 'pm-list-names');

    expect(basic?.groups.map((group) => ({ id: group.id, label: group.label }))).toEqual([
      { id: 'password', label: 'Password' },
      { id: 'profiles', label: 'Programmable Memories' },
      { id: 'pm-group-names', label: 'PM Group Names' },
      { id: 'pm-list-names', label: 'PM List Names' },
    ]);
    expect(profiles?.fields.map((field) => field.path)).toEqual(['block1.pmrecall', 'mcpComment.comment']);
    expect(pmGroupNames?.fields.map((field) => field.path)).toEqual(['pmNames.0.pmname', 'pmNames.1.pmname', 'pmNames.2.pmname', 'pmNames.3.pmname', 'pmNames.4.pmname']);
    expect(pmGroupNames?.fields.map((field) => field.ui.label)).toEqual(['PM group name 1', 'PM group name 2', 'PM group name 3', 'PM group name 4', 'PM group name 5']);
    expect(pmListNames?.fields.map((field) => field.path)).toEqual(['pmListNames.0.name', 'pmListNames.1.name', 'pmListNames.2.name', 'pmListNames.3.name', 'pmListNames.4.name']);
    expect(pmListNames?.fields.map((field) => field.ui.label)).toEqual(['PM list name 1', 'PM list name 2', 'PM list name 3', 'PM list name 4', 'PM list name 5']);
  });

  it('labels settings structs for the Driver tab and leaves channel structs unlabeled', () => {
    const { memoryMap } = loadTmD710a();
    const expectedLabels = {
      block1: 'Radio settings',
      pm0A: 'PM · A side',
      pm0B: 'PM · B side',
      pm0Control: 'PM · control',
      powerOn: 'PM · power-on message',
      pm0Memory: 'PM · memory group link',
      pm0: 'PM · programmable-memory settings',
      pm0Bands: 'PM · band masks',
      vfos: 'VFOs',
      progvfo: 'VFO limits',
      dtmfCodes: 'DTMF codes',
      dtmfNames: 'DTMF names',
      repeaterId: 'Repeater ID',
      pmNames: 'PM names',
      pmListNames: 'PM list names',
      mcpComment: 'MCP comment',
      aprs: 'APRS · my callsign',
      aprsStatus: 'APRS · status text',
      aprsMsgGroup: 'APRS · message groups',
      aprsComment: 'APRS comment',
      skyCommand: 'Sky Command',
    } as const;
    const structs = Object.fromEntries(memoryMap.structs.map((struct) => [struct.id, struct]));

    expect(Object.keys(expectedLabels)).toHaveLength(21);
    for (const [id, label] of Object.entries(expectedLabels)) {
      expect(structs[id]?.ui?.label).toBe(label);
    }
    expect(structs.pmListNames?.ui?.group).toBe('other');
    for (const id of ['flags', 'channels', 'names'] as const) {
      expect(structs[id]?.ui).toBeUndefined();
    }

    const result = new SchemaValidator().validateMemoryMap(memoryMap);
    expect(result.valid, result.errors?.join('; ')).toBe(true);
    expect(result.errors).toBeUndefined();
  });

  it('maps Menu 600 callsign-with-SSID, Menu 601 TX DELAY at 0x810F, and Menu 608 status text', () => {
    const { memoryMap, memoryConfig, modelId } = loadTmD710a();
    const aprs = memoryMap.structs.find((struct) => struct.id === 'aprs');
    const mycall = aprs?.fields.find((field) => field.id === 'mycall');
    const txdelay = aprs?.fields.find((field) => field.id === 'txdelay');
    const reserved8109 = aprs?.fields.find((field) => field.id === '_unk8109');
    const aprsStatus = memoryMap.structs.find((struct) => struct.id === 'aprsStatus');
    const uiFields = collectMemoryMapUiFields(memoryMap);

    expect(aprs?.seek).toBe('0x8100');
    expect(mycall?.value).toMatchObject({ kind: 'ascii', length: 9, pad: 0 });
    expect(mycall?.ui?.menu).toEqual({ number: 600, code: 'MY CALL' });
    expect(mycall?.ui?.description).toMatch(/-SSID/);
    expect(mycall?.ui?.description).toMatch(/KF5UFJ-1/);
    expect(reserved8109).toMatchObject({ reserved: true, value: { kind: 'ascii', length: 6 } });
    expect(aprs?.fields.some((field) => field.id === 'ssid')).toBe(false);
    expect(txdelay?.value).toEqual({
      kind: 'enum',
      values: ['100 ms', '150 ms', '200 ms', '300 ms', '400 ms', '500 ms', '750 ms', '1000 ms'],
    });
    expect(txdelay?.ui?.menu).toEqual({ number: 601, code: 'TX DELAY' });
    expect(aprsStatus?.seek).toBe('0x8314');
    expect(aprsStatus?.fields.find((field) => field.id === 'enabled')?.ui?.menu).toEqual({ number: 608, code: 'STATUS TEXT' });
    expect(aprsStatus?.fields.find((field) => field.id === 'text')?.ui?.menu).toEqual({ number: 608, code: 'STATUS TEXT' });
    expect(uiFields.some((field) => field.structId === 'aprsComment' || field.path.includes('aprsComment'))).toBe(false);

    const codec = createMemoryMapCodec({
      radioModel: modelId,
      memoryMap,
      memoryConfig,
      logger: new MockLogLayer(),
    });
    const contents = new Uint8Array(bufferSize(memoryConfig)).fill(0xff);
    writeAscii(contents, 0x8100, 'KF5UFJ-1', 9, 0);
    contents[0x810f] = 2;
    writeAscii(contents, 0x8540, 'HELLO !!', 8, 0);

    const decoded200 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(decoded200.settings.aprs).mycall).toBe('KF5UFJ-1');
    expect(asRecord(decoded200.settings.aprs).txdelay).toBe('200 ms');
    expect(asRecord(decoded200.settings.aprs).ssid).toBeUndefined();
    expect(asRecord(decoded200.settings.aprsComment).comment).toBeUndefined();

    contents[0x810f] = 5;
    const decoded500 = codec.decode({ contents, radioModel: modelId });
    expect(asRecord(decoded500.settings.aprs).txdelay).toBe('500 ms');

    const encoded = codec.encode(
      {
        channels: decoded500.channels,
        settings: {
          ...decoded500.settings,
          aprsComment: { comment: 'CLOBBER!' },
        },
      },
      { contents, radioModel: modelId },
    );
    expect(String.fromCharCode(...encoded.contents.slice(0x8540, 0x8548))).toBe('HELLO !!');
  });
});
