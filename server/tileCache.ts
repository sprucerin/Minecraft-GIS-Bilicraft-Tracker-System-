export type TileImage = { bytes: Buffer; mime: string };
type Entry = { image?: TileImage; expires: number };
type Job = { result: Promise<TileImage>; callers: number };

export function missingTile() {
  return Object.assign(Error("当前位置没有瓦片"), { status: 404 });
}

// Limit compressed payload and entry count independently. Even a region consisting
// entirely of missing tiles cannot fill memory with negative cache keys.
export class TileCache {
  private entries = new Map<string, Entry>();
  private jobs = new Map<string, Job>();
  private waiting: (() => void)[] = [];
  private active = 0;
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private merged = 0;
  private errors = 0;
  private started = 0;
  private duration = 0;
  private version = 0;
  private limit: number;
  private capacity: number;
  private concurrency: number;

  constructor(limit = 128 * 1024 ** 2, capacity = 16384, concurrency = 12) {
    this.limit = limit;
    this.capacity = capacity;
    this.concurrency = concurrency;
  }
  clear() {
    this.version++;
    this.entries.clear();
    this.jobs.clear();
    this.bytes = 0;
  }
  report() {
    return { bytes: this.bytes, limit: this.limit, entries: this.entries.size,
      hits: this.hits, misses: this.misses, merged: this.merged, errors: this.errors,
      active: this.active, queued: this.waiting.length,
      meanMs: this.started ? this.duration / this.started : null };
  }
  private put(key: string, image?: TileImage, ttl = image ? 300000 : 60000) {
    const size = image?.bytes.length ?? 0;
    if (size > this.limit) return;
    this.bytes -= this.entries.get(key)?.image?.bytes.length ?? 0;
    this.entries.delete(key);
    this.entries.set(key, { image, expires: Date.now() + ttl });
    this.bytes += size;
    while (this.bytes > this.limit || this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value!;
      this.bytes -= this.entries.get(oldest)?.image?.bytes.length ?? 0;
      this.entries.delete(oldest);
    }
  }
  async get(key: string, load: () => Promise<TileImage>, signal?: AbortSignal, report?:(hit:boolean)=>void): Promise<TileImage> {
    signal?.throwIfAborted();
    const old = this.entries.get(key);
    if (old && old.expires > Date.now()) {
      report?.(true);
      this.hits++;
      this.entries.delete(key);
      this.entries.set(key, old);
      if (!old.image) throw missingTile();
      return old.image;
    }
    report?.(false);
    let job = this.jobs.get(key);
    if (job) this.merged++;
    else {
      if (this.waiting.length >= 256) throw Object.assign(Error("地图请求过多"), {status: 503});
      this.misses++;
      const version = this.version;
      const result = this.schedule(async () => {
        if (!job?.callers || version !== this.version) throw Error("地图请求已取消");
        const start = performance.now();
        try {
          const image = await load();
          if (version === this.version) this.put(key, image);
          return image;
        } catch (error) {
          const empty = (error as {status?:number}).status === 404;
          if (!empty) this.errors++;
          if (version === this.version) {
            if (old?.image) {
              this.put(key, old.image, 30000);
              return old.image;
            }
            if (empty) this.put(key);
          }
          throw error;
        } finally {
          this.duration += performance.now() - start;
          this.started++;
        }
      }).finally(() => {
        if (this.jobs.get(key) === job) this.jobs.delete(key);
      });
      job = { result, callers: 0 };
      this.jobs.set(key, job);
    }
    job.callers++;
    const detach = () => { job.callers--; };
    signal?.addEventListener("abort", detach, {once:true});
    try {
      return await job.result;
    } finally {
      signal?.removeEventListener("abort", detach);
    }
  }
  private async schedule(load: () => Promise<TileImage>) {
    if (this.active >= this.concurrency) await new Promise<void>(ready => this.waiting.push(ready));
    else this.active++;
    try {
      return await Promise.resolve().then(load);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}
