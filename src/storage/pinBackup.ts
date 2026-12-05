import { UNCATEGORIZED_GROUP_ID, type Group, type NewTabState, type Pin } from '../types/state';
import { normalizeGroupName, normalizeLabel, sortGroups, sortPins } from '../utils/pins';
import { normalizeHttpUrl } from '../utils/url';
import { normalizeState } from './stateStorage';

const FORMAT = 'new-tab-pins';
const VERSION = 1;
export const MAX_PIN_BACKUP_BYTES = 10 * 1024 * 1024;

export type PinBackup = Pick<NewTabState, 'groups' | 'pins'>;
export type PinImportMode = 'merge' | 'replace';

export function serializePinBackup({ groups, pins }: PinBackup): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, groups, pins });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readId(value: unknown, ids: Set<string>, item: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`A ${item} is missing an ID.`);
  }
  const id = value.trim();
  if (ids.has(id)) {
    throw new Error(`The backup contains duplicate ${item} IDs.`);
  }
  ids.add(id);
  return id;
}

export function parsePinBackup(contents: string): PinBackup {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error('This file is not valid JSON.');
  }

  if (!isRecord(value) || value.format !== FORMAT) {
    throw new Error('Choose a New Tab pin backup.');
  }
  if (value.version !== VERSION) {
    throw new Error('This pin backup version is unsupported.');
  }
  if (!Array.isArray(value.groups) || !Array.isArray(value.pins)) {
    throw new Error('The backup must contain groups and pins.');
  }

  const groupIds = new Set<string>();
  const groups = value.groups.map((group: unknown): Group => {
    if (!isRecord(group) || typeof group.name !== 'string' || !normalizeGroupName(group.name)
      || typeof group.order !== 'number' || !Number.isFinite(group.order)) {
      throw new Error('The backup contains an invalid group.');
    }
    return { id: readId(group.id, groupIds, 'group'), name: normalizeGroupName(group.name), order: group.order };
  });

  const pinIds = new Set<string>();
  const pins = value.pins.map((pin: unknown): Pin => {
    if (!isRecord(pin) || typeof pin.label !== 'string' || !normalizeLabel(pin.label)
      || typeof pin.order !== 'number' || !Number.isFinite(pin.order)) {
      throw new Error('The backup contains an invalid pin.');
    }
    const url = typeof pin.url === 'string' && pin.url.length <= 2048 ? normalizeHttpUrl(pin.url) : null;
    if (!url || url.length > 2048) {
      throw new Error('The backup contains an invalid pin URL.');
    }
    const categoryId = typeof pin.categoryId === 'string' ? pin.categoryId.trim() : '';
    if (!groupIds.has(categoryId) && categoryId !== UNCATEGORIZED_GROUP_ID) {
      throw new Error('A pin references a missing group.');
    }
    return { id: readId(pin.id, pinIds, 'pin'), label: normalizeLabel(pin.label), url, categoryId, order: pin.order };
  });

  const normalized = normalizeState({ groups, pins });
  return { groups: normalized.groups, pins: normalized.pins };
}

export function applyPinBackup(current: NewTabState, backup: PinBackup, mode: PinImportMode): NewTabState {
  if (mode === 'replace') {
    return normalizeState({ ...current, ...backup });
  }

  const groupIds = new Set(current.groups.map(({ id }) => id));
  const addedGroups = sortGroups(backup.groups).filter(({ id }) => !groupIds.has(id));
  const groups = [...current.groups, ...addedGroups.map((group, index) => ({
    ...group, order: current.groups.length + index,
  }))];

  const pinIds = new Set(current.pins.map(({ id }) => id));
  const nextOrders = new Map<string, number>();
  for (const pin of current.pins) {
    nextOrders.set(pin.categoryId, Math.max(nextOrders.get(pin.categoryId) ?? 0, pin.order + 1));
  }
  const addedPins = sortPins(backup.pins).filter(({ id }) => !pinIds.has(id)).map((pin) => {
    const order = nextOrders.get(pin.categoryId) ?? 0;
    nextOrders.set(pin.categoryId, order + 1);
    return { ...pin, order };
  });
  return { ...current, groups, pins: [...current.pins, ...addedPins] };
}
