import type { ColumnConfig, WorkerRequest, WorkerResponse, InitDone, LayoutDone } from "./types.ts";

type Pending<T> = { resolve: (v: T) => void; reject: (e: Error) => void };

// Distributive Omit preserves the discriminated union when stripping `id`.
type RequestBody = WorkerRequest extends infer R
  ? R extends { id: number }
    ? Omit<R, "id">
    : never
  : never;

export class Measure {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending<unknown>>();

  constructor() {
    this.worker = new Worker(new URL("./measure.worker.ts", import.meta.url), { type: "module" });
    this.worker.addEventListener("message", (e) => this.onMessage(e.data as WorkerResponse));
  }

  init(bibleUrl: string): Promise<InitDone> {
    return this.send<InitDone>({ type: "init", bibleUrl });
  }

  layout(config: ColumnConfig): Promise<LayoutDone> {
    return this.send<LayoutDone>({ type: "layout", config });
  }

  private send<T>(req: RequestBody): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ ...req, id });
    });
  }

  private onMessage(msg: WorkerResponse): void {
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.type === "error") p.reject(new Error(msg.message));
    else p.resolve(msg);
  }
}
