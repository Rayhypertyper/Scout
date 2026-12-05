import { describe, expect, it, vi } from "vitest";
import { collectInternListFeed } from "../src/crawler/internListFeed.js";

const page = (total: number, ids: string[]) => ({ success: true, result: { total, jobList: ids.map((jobId) => ({ jobId })) } });

describe("recovered Intern List API inventories", () => {
  it("takes a bulk snapshot and uses its current total when the feed changed after probing", async () => {
    const request = vi.fn().mockResolvedValueOnce(page(3, ["a"])).mockResolvedValueOnce(page(2, ["a", "b"]));
    const result = await collectInternListFeed(request);
    expect(result).toMatchObject({ total: 2, complete: true, requests: 2, totalsObserved: [3, 2] });
    expect(request.mock.calls).toEqual([[0, 1], [0, 3]]);
  });

  it("advances capped responses by actual rows until it exhausts the inventory", async () => {
    const request = vi.fn().mockResolvedValueOnce(page(5, ["a"]))
      .mockResolvedValueOnce(page(5, ["a", "b"]))
      .mockResolvedValueOnce(page(5, ["c", "d"]))
      .mockResolvedValueOnce(page(5, ["e"]));
    const result = await collectInternListFeed(request);
    expect(result).toMatchObject({ total: 5, complete: true, rawRows: 5 });
    expect(request.mock.calls).toEqual([[0, 1], [0, 5], [2, 1_000], [4, 1_000]]);
  });

  it("does not mistake duplicated rows for complete coverage", async () => {
    const request = vi.fn().mockResolvedValueOnce(page(3, ["a"])).mockResolvedValueOnce(page(3, ["a", "a", "b"])).mockResolvedValueOnce(page(3, []));
    expect(await collectInternListFeed(request)).toMatchObject({ total: 3, complete: false, rawRows: 3, jobs: [{ jobId: "a" }, { jobId: "b" }] });
  });

  it("stops at a configured row bound and rejects malformed API envelopes", async () => {
    const request = vi.fn().mockResolvedValueOnce(page(5, ["a"])).mockResolvedValueOnce(page(5, ["a", "b"]));
    expect(await collectInternListFeed(request, 2)).toMatchObject({ complete: false, requests: 2 });
    await expect(collectInternListFeed(async () => ({ success: false }))).rejects.toThrow("Invalid Intern List API response envelope");
  });

  it("supports empty feeds without inventing a job", async () => {
    expect(await collectInternListFeed(async () => page(0, []))).toMatchObject({ total: 0, jobs: [], requests: 1, complete: true });
  });
});
