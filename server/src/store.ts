import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dirs } from './config.ts';
import { emit } from './events.ts';
import type { Clip, Job, Sequence, Technique, VideoSource } from '../../shared/types.ts';

export const newId = (prefix = '') => prefix + crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').toLowerCase();
export const now = () => new Date().toISOString();

type Name = 'techniques' | 'sources' | 'clips' | 'sequences' | 'jobs';

/** A small JSON-file collection: everything in memory, written atomically on change. */
class Collection<T extends { id: string }> {
  private items = new Map<string, T>();
  private file: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(private name: Name) {
    this.file = path.join(dirs.db, `${name}.json`);
    try {
      const arr: T[] = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const it of arr) this.items.set(it.id, it);
    } catch {}
  }

  all(): T[] {
    return [...this.items.values()];
  }
  get(id: string): T | undefined {
    return this.items.get(id);
  }
  must(id: string): T {
    const v = this.items.get(id);
    if (!v) throw Object.assign(new Error(`${this.name}: ${id} not found`), { status: 404 });
    return v;
  }
  put(item: T): T {
    this.items.set(item.id, item);
    this.persist();
    if (this.name !== 'jobs') emit({ type: 'changed', collection: this.name, id: item.id });
    return item;
  }
  update(id: string, fn: (v: T) => void): T {
    const v = this.must(id);
    fn(v);
    if ('updatedAt' in v) (v as any).updatedAt = now();
    return this.put(v);
  }
  delete(id: string) {
    this.items.delete(id);
    this.persist();
    if (this.name !== 'jobs') emit({ type: 'changed', collection: this.name, id });
  }
  private persist() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 50);
  }
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.all(), null, 1));
    fs.renameSync(tmp, this.file);
  }
}

export const db = {
  techniques: new Collection<Technique>('techniques'),
  sources: new Collection<VideoSource>('sources'),
  clips: new Collection<Clip>('clips'),
  sequences: new Collection<Sequence>('sequences'),
  jobs: new Collection<Job>('jobs'),
};

export function flushAll() {
  for (const c of Object.values(db)) c.flush();
}
