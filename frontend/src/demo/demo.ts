/**
 * Offline demo. When no backend can be reached, the website plays back responses recorded from the
 * real API in demo mode (synthetic data, simulated AI; see backend/scripts/record_demo.py).
 * Edits live in memory until the page is reloaded. Nothing is ever sent anywhere.
 */
import { ApiError } from "@/lib/errors";
import type { Draft, Job } from "@/lib/types";

interface Recording {
  projectId: number;
  get: Record<string, any>;
  runs: { analysis: Record<string, number>; generation: Record<string, number> };
}

const JOB_MS = 2600;
let rec: Recording | null = null;
/** Requirements whose AI run the visitor has started. Results stay hidden until then. */
let analysed = new Set<number>();
let generated = new Set<number>();
let started: Record<number, number> = {};

export async function loadDemo(): Promise<void> {
  // A copy, so edits never touch the imported module
  rec = structuredClone((await import("./recording.json")).default) as unknown as Recording;
  const first = Object.keys(rec.runs.analysis).map(Number)[0];
  analysed = new Set([first]);
  generated = new Set([first]);
  started = {};
}
export const demoActive = () => rec !== null;

const readOnly = () => new ApiError(403, "This is a demo with made-up data, so that step is switched off. Run your own Saige QA to use it.", "demo");

function page(all: any[], q: URLSearchParams) {
  const term = q.get("q")?.toLowerCase();
  const skip = new Set(["project_id", "q", "page", "page_size", "limit", "include_summary"]);
  const items = all.filter((row) => {
    if (term && !`${row.name} ${row.external_id}`.toLowerCase().includes(term)) return false;
    if (q.get("include_summary") === "false" && row.is_summary) return false;
    // Only filter on fields the row really has
    return [...q].every(([k, v]) => skip.has(k) || !(k in row) || String(row[k]) === v);
  });
  return { items, total: items.length, page: 1, page_size: Number(q.get("page_size") ?? 50) };
}

function job(id: number): Job {
  const j: Job = rec!.get[`/jobs/${id}`];
  if (!j) throw new ApiError(404, "Job not found");
  const t = started[id];
  const done = !t || Date.now() - t >= JOB_MS;
  return done ? j : { ...j, status: "running", progress: Math.round(((Date.now() - t) / JOB_MS) * 90), result: {}, finished_at: null };
}

const finished = (id: number) => !started[id] || Date.now() - started[id] >= JOB_MS;
const run = (id: number) => {
  started[id] = Date.now();
  return job(id);
};

function read(path: string, q: URLSearchParams): any {
  const { get, runs } = rec!;
  let m: RegExpMatchArray | null;
  if (["/requirements", "/test-cases", "/test-sets", "/incidents"].includes(path)) return page(get[path].items, q);
  if ((m = path.match(/^\/jobs\/(\d+)$/))) return job(+m[1]);
  if ((m = path.match(/^\/requirements\/(\d+)\/analyses$/))) return analysed.has(+m[1]) && finished(runs.analysis[m[1]]) ? get[path] ?? [] : [];
  if ((m = path.match(/^\/requirements\/(\d+)$/)) && get[path]) return analysed.has(+m[1]) ? get[path] : { ...get[path], analyses: [] };
  if (path === "/generation/batches") {
    const rid = Number(q.get("requirement_id"));
    return get[path].filter((b: any) => b.requirement_ids.some((r: number) => generated.has(r) && finished(runs.generation[r])) && (!rid || b.requirement_ids.includes(rid)));
  }
  if (path === "/search") {
    const term = (q.get("q") ?? "").toLowerCase();
    return ([["/requirements", "requirement", "RQ"], ["/test-cases", "test_case", "TC"], ["/test-sets", "test_set", "TX"], ["/incidents", "incident", "IN"]] as const).flatMap(([p, kind, prefix]) =>
      get[p].items.filter((r: any) => r.name.toLowerCase().includes(term) || r.external_id === term.split(":").pop())
        .slice(0, 8).map((r: any) => ({ kind, id: r.id, external_id: r.external_id, label: `${prefix}:${r.external_id}`, name: r.name })));
  }
  if (path in get) return get[path];
  throw new ApiError(404, "Not part of the demo");
}

function write(method: string, path: string, body: any): any {
  const { get, runs } = rec!;
  let m: RegExpMatchArray | null;
  if (method === "POST" && path === "/projects/demo/seed") return get["/projects"][0];
  if (method === "POST" && path === "/auth/logout") return { ok: true };
  if (method === "POST" && (m = path.match(/^\/requirements\/(\d+)\/analyses$/)) && runs.analysis[m[1]]) {
    analysed.add(+m[1]);
    return run(runs.analysis[m[1]]);
  }
  if (method === "POST" && path === "/generation" && runs.generation[body?.requirement_ids?.[0]]) {
    const rid = body.requirement_ids[0];
    generated.add(rid);
    return run(runs.generation[rid]);
  }
  if (method === "POST" && (m = path.match(/^\/analyses\/(\d+)\/approve$/))) {
    for (const list of Object.entries(get).filter(([k]) => k.endsWith("/analyses")).map(([, v]) => v))
      for (const a of list) if (a.id === +m[1]) return Object.assign(a, { status: "approved", approved_at: new Date().toISOString() });
  }
  if (method === "PUT" && (m = path.match(/^\/drafts\/(\d+)$/))) {
    for (const [k, b] of Object.entries(get)) {
      if (!/^\/generation\/batches\/\d+$/.test(k)) continue;
      const d = (b.drafts as Draft[]).find((x) => x.id === +m![1]);
      if (d) return Object.assign(d, body, body.content ? { is_edited: true } : {});
    }
  }
  throw readOnly();
}

export async function demoRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  await new Promise((r) => setTimeout(r, 120)); // long enough for loading states to look natural
  const [p, qs = ""] = path.split("?");
  const out = method === "GET" ? read(p, new URLSearchParams(qs)) : write(method, p, body);
  return structuredClone(out) as T;
}
