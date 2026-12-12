// Match only the same parts that were read or written together. Exporting a single pin
// must not rename its assembly. These hints live outside saved projects and undo.
type FileHint = { name: string; ids: Set<string> };
export class StepNames<T extends { id: string }> {
  private singles = new WeakMap<object, FileHint>();
  private groups = new WeakMap<object, FileHint>();
  private key: (part: T) => object;

  constructor(key: (part: T) => object) {
    this.key = key;
  }

  remember(parts: readonly T[], path: string): void {
    if (!/\.(?:step|stp)$/i.test(path)) return;
    const hint = { name: path.split(/[\\/]/).pop()!, ids: new Set(parts.map(part => part.id)) };
    const cache = parts.length === 1 ? this.singles : this.groups;
    for (const part of parts) cache.set(this.key(part), hint);
  }

  lookup(parts: readonly T[]): string | undefined {
    if (!parts.length) return;
    const cache = parts.length === 1 ? this.singles : this.groups;
    const hint = cache.get(this.key(parts[0]!));
    if (hint?.ids.size === parts.length && parts.every(part => hint.ids.has(part.id) && cache.get(this.key(part)) === hint)) {
      return hint.name;
    }
  }
}
