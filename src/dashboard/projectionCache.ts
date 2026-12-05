/** Cache derived values by their complete input revision, including rejected rows. */
export class RevisionedProjectionCache<T> {
  private readonly entries = new Map<string, { revision: string; value: T }>();

  public constructor(private readonly maxEntries: number) {}

  public resolve(key: string, revision: string, project: () => T): T {
    const cached = this.entries.get(key);
    if (cached?.revision === revision) return cached.value;
    const value = project();
    this.entries.delete(key);
    this.entries.set(key, { revision, value });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return value;
  }
}
