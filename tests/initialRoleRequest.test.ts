import { describe, expect, it, vi } from "vitest";
import { createInitialRoleRequest, initialRolesPath } from "../public/app/initial-roles.js";

describe("early live role requests", () => {
  const href = "/jobs?view=all&tab=canada&status=open&sort=posted&season=all#roles";
  const path = "/api/roles?tab=canada&status=open&sort=recent&limit=100&offset=0&view=all";

  it("starts the explicit newest-role query before the app and reuses its response", async () => {
    expect(initialRolesPath(href)).toBe(path);
    const response = new Response("{}");
    const transport = vi.fn<typeof fetch>().mockResolvedValue(response);
    const loader = createInitialRoleRequest(transport);
    loader.prime(initialRolesPath(href));
    expect(transport).toHaveBeenCalledOnce();
    expect(await loader.fetch(path)).toBe(response);
    expect(transport).toHaveBeenCalledOnce();
  });

  it.each([href.replace("view=all", "view=matches"), href.replace("#roles", "#applications")])(
    "leaves account views to the app: %s", (url) => {
      expect(initialRolesPath(url)).toBeNull();
    },
  );


  it("primes a bare Canada entry with the exact default filters", () => {
    expect(initialRolesPath("/jobs?view=all")).toBe("/api/roles?tab=canada&status=open&sort=recent&limit=100&offset=0&view=all&season=summer&season=unknown");
  });

  it.each(["main", "summer", "fall", "winter", "internship", "quant", "non-intern"])("primes discovery order for %s even with an old posting sort", (tab) => {
    expect(initialRolesPath(`/jobs?view=all&tab=${tab}&sort=posted`)).toContain(`tab=${tab}&status=open&sort=recent&limit=100`);
  });

  it("aborts a mismatched preload and fetches the user's current filters", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    const loader = createInitialRoleRequest(transport);
    loader.prime(path);
    await loader.fetch(`${path}&q=changed`);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("cancels a shared request when navigation supersedes it", async () => {
    let signal: AbortSignal | null | undefined;
    const transport = vi.fn<typeof fetch>((_path, options) => {
      signal = options?.signal;
      return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    });
    const loader = createInitialRoleRequest(transport);
    loader.prime(path);
    const controller = new AbortController();
    const pending = loader.fetch(path, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(signal?.aborted).toBe(true);
  });
});
