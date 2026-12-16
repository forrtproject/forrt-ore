export interface LocalEntry { message: string; source: string; approved: boolean; note?: string }
export interface LocalState {
  reviewer: string;
  entries: Record<string, LocalEntry>;
  sent?: Record<string, string>;
  sendFailed?: string;
}

const emptyState = (): LocalState => ({ reviewer: "", entries: {} });

function parse(raw: string | null): LocalState {
  try {
    const state = JSON.parse(raw ?? "") as LocalState;
    return { ...emptyState(), ...state, entries: state.entries ?? {} };
  } catch {
    return emptyState();
  }
}

function mergeRecord<T>(base: Record<string, T> = {}, mine: Record<string, T> = {}, stored: Record<string, T> = {}): Record<string, T> {
  const out = { ...stored };
  for (const id of new Set([...Object.keys(base), ...Object.keys(mine)])) {
    if (JSON.stringify(base[id]) === JSON.stringify(mine[id])) continue;
    if (id in mine) out[id] = mine[id]; else delete out[id];
  }
  return out;
}

export function mergeStates(base: LocalState, mine: LocalState, stored: LocalState): LocalState {
  return {
    reviewer: mine.reviewer !== base.reviewer ? mine.reviewer : stored.reviewer,
    entries: mergeRecord(base.entries, mine.entries, stored.entries),
    sent: mergeRecord(base.sent, mine.sent, stored.sent),
    sendFailed: mine.sendFailed !== base.sendFailed ? mine.sendFailed : stored.sendFailed,
  };
}

export class ReviewStore {
  private base = emptyState();

  constructor(private readonly key: string, private readonly storage: () => Storage = () => localStorage) {}

  load(): LocalState {
    try { this.base = parse(this.storage().getItem(this.key)); } catch { this.base = emptyState(); }
    return structuredClone(this.base);
  }

  save(mine: LocalState): LocalState | null {
    try {
      const merged = mergeStates(this.base, mine, parse(this.storage().getItem(this.key)));
      const raw = JSON.stringify(merged);
      this.storage().setItem(this.key, raw);
      if (this.storage().getItem(this.key) !== raw) return null;
      this.base = structuredClone(merged);
      return merged;
    } catch {
      return null;
    }
  }
}
