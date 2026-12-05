import { describe, expect, it } from 'vitest';
import { createDefaultState } from './defaultState';
import { applyPinBackup, parsePinBackup, serializePinBackup } from './pinBackup';

const group = { id: 'links', name: 'links', order: 1 };
const pin = { id: 'one', label: 'one', url: 'https://example.com/', categoryId: group.id, order: 0 };

describe('pin backups', () => {
  it('rejects a whole backup when one record is unsafe or inconsistent', () => {
    for (const invalidPin of [
      { ...pin, id: 'two', url: 'javascript:alert(1)' },
      { ...pin, id: 'two', categoryId: 'missing' },
      { ...pin, id: ' one ' },
    ]) {
      expect(() => parsePinBackup(serializePinBackup({ groups: [group], pins: [pin, invalidPin] }))).toThrow();
    }
  });

  it('keeps current records on ID collisions and adds separately pinned URLs', () => {
    const current = {
      ...createDefaultState(),
      groups: [{ ...group, name: 'renamed locally', order: 0 }],
      pins: [{ ...pin, label: 'edited locally' }],
    };
    const backup = parsePinBackup(serializePinBackup({
      groups: [group],
      pins: [pin, { ...pin, id: 'two' }],
    }));
    const merged = applyPinBackup(current, backup, 'merge');
    expect(merged.groups[0]).toBe(current.groups[0]);
    expect(merged.pins).toEqual([current.pins[0], { ...pin, id: 'two', order: 1 }]);
    expect(applyPinBackup(merged, backup, 'merge')).toEqual(merged);
  });

  it('keeps preferences and drops category suggestions for groups removed by Replace', () => {
    const current = {
      ...createDefaultState(),
      pins: [pin],
      knownDomainCategories: { 'example.com': group.id, 'other.example': 'uncategorized' },
      preferences: { ...createDefaultState().preferences, customFont: 'Iosevka' },
    };
    const backup = parsePinBackup(serializePinBackup({ groups: [], pins: [] }));
    const replaced = applyPinBackup(current, backup, 'replace');
    expect(replaced.groups).toEqual(createDefaultState().groups);
    expect(replaced.pins).toEqual([]);
    expect(replaced.knownDomainCategories).toEqual({ 'other.example': 'uncategorized' });
    expect(replaced.preferences).toEqual(current.preferences);
  });
});
