import { demoActive, demoRequest, loadDemo } from "@/demo/demo";
import type { Analysis, Batch, Job, Page, RequirementRow } from "@/lib/types";

const settle = async (id: number) => {
  for (;;) {
    const j = await demoRequest<Job>("GET", `/jobs/${id}`);
    if (j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 200));
  }
};

describe("offline demo", () => {
  beforeEach(loadDemo);

  it("only holds synthetic, simulated data", async () => {
    expect(demoActive()).toBe(true);
    const projects = await demoRequest<any[]>("GET", "/projects");
    expect(projects.every((p) => p.is_demo)).toBe(true);
    expect((await demoRequest<any>("GET", "/config")).demo_mode).toBe(true);
  });

  it("searches and filters lists", async () => {
    const all = await demoRequest<Page<RequirementRow>>("GET", "/requirements?project_id=1");
    const some = await demoRequest<Page<RequirementRow>>("GET", "/requirements?project_id=1&q=refund");
    expect(some.total).toBeGreaterThan(0);
    expect(some.total).toBeLessThan(all.total);
    expect(some.items.every((r) => /refund/i.test(r.name))).toBe(true);
  });

  it("shows AI results only after the visitor runs them", async () => {
    const reqs = (await demoRequest<Page<RequirementRow>>("GET", "/requirements?project_id=1&include_summary=false")).items;
    const id = reqs[1].id;
    expect(await demoRequest<Analysis[]>("GET", `/requirements/${id}/analyses`)).toEqual([]);
    const job = await demoRequest<Job>("POST", `/requirements/${id}/analyses`);
    expect(job.status).toBe("running");
    expect((await settle(job.id)).error).toBeNull();
    const [a] = await demoRequest<Analysis[]>("GET", `/requirements/${id}/analyses`);
    expect(a.is_simulated).toBe(true);

    const gen = await settle((await demoRequest<Job>("POST", "/generation", { requirement_ids: [id] })).id);
    const batch = await demoRequest<Batch>("GET", `/generation/batches/${gen.result.batch_id}`);
    expect(batch.requirement_ids).toContain(id);
    expect(batch.drafts.length).toBeGreaterThan(0);

    await demoRequest("PUT", `/drafts/${batch.drafts[0].id}`, { status: "approved" });
    expect((await demoRequest<Batch>("GET", `/generation/batches/${batch.id}`)).drafts[0].status).toBe("approved");
  }, 15000);

  it("refuses anything that would leave the browser", async () => {
    for (const p of ["/submissions/test-cases", "/incident-drafts/1/submit", "/sync/jobs"])
      await expect(demoRequest("POST", p, {})).rejects.toMatchObject({ status: 403, code: "demo" });
  });
});
