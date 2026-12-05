import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

function harness() {
  let routeCheck: (() => void) | undefined;
  const disconnect = vi.fn(); const clearPoll = vi.fn();
  const sendMessage = vi.fn().mockResolvedValue({ accepted: true });
  const runtime: { id: string | undefined; sendMessage: typeof sendMessage } = { id: "scout-test", sendMessage };
  const context: Record<string, unknown> = {
    chrome: { runtime }, URL,
    document: { removeEventListener() {} }, window: { addEventListener() {}, removeEventListener() {} },
    location: { href: "https://modernatx.wd1.myworkdayjobs.com/job/test/apply" },
    setInterval: (callback: () => void) => { routeCheck = callback; return 7; }, clearInterval: clearPoll,
    setTimeout: (callback: () => void) => { callback(); return 8; }, clearTimeout() {},
    __scoutWorkdaySession: { startedAt: 1, observer: { disconnect }, stopRouteObservation: () => undefined },
  };
  const source = readFileSync(resolve("extension/ats.js"), "utf8").replace(
    "globalThis.ScoutFormHelper = Object.freeze({",
    "globalThis.ScoutFormHelper = Object.freeze({ sendRuntimeMessage, observeApplicationRoutes, wait, recordWorkdayUserEdit, stopWorkdaySession,",
  );
  runInNewContext(source, context);
  const helper = context.ScoutFormHelper as {
    sendRuntimeMessage(message: unknown): Promise<unknown>;
    observeApplicationRoutes(listener: (url: string) => void): () => void;
    wait(milliseconds: number): Promise<void>;
    recordWorkdayUserEdit(session: { userEditedKeys: Set<string> }, key: string): void;
    stopWorkdaySession(notify?: boolean): { stopped: boolean };
    fillWorkdayStep(payload: unknown): Promise<unknown>;
  };
  return { helper, context, runtime, disconnect, clearPoll, routeCheck: () => routeCheck?.() };
}

describe("extension reload lifecycle", () => {
  it.each(["synchronous", "rejected promise"])("catches an invalidated context from a %s message and stops the old session", async mode => {
    const fixture = harness();
    const error = new Error("Extension context invalidated.");
    if (mode === "synchronous") fixture.runtime.sendMessage.mockImplementation(() => { throw error; });
    else fixture.runtime.sendMessage.mockRejectedValue(error);
    await expect(fixture.helper.sendRuntimeMessage({ type: "scout.workdayStepResult" })).resolves.toBeUndefined();
    expect(fixture.disconnect).toHaveBeenCalledOnce();
    expect(fixture.context.__scoutWorkdaySession).toBeNull();
    await expect(fixture.helper.fillWorkdayStep({})).rejects.toThrow("Scout was reloaded");
    expect(fixture.runtime.sendMessage).toHaveBeenCalledOnce();
  });

  it("disconnects the old observer and route polling after runtime identity is invalidated", async () => {
    const fixture = harness(); const routeChanged = vi.fn();
    fixture.helper.observeApplicationRoutes(routeChanged);
    fixture.runtime.id = undefined;
    fixture.routeCheck();
    expect(fixture.disconnect).toHaveBeenCalledOnce();
    expect(fixture.clearPoll).toHaveBeenCalledWith(7);
    expect(routeChanged).not.toHaveBeenCalled();
    expect(fixture.runtime.sendMessage).not.toHaveBeenCalled();
    await expect(fixture.helper.wait(1)).rejects.toThrow("Refresh this application");
  });

  it("contains a rejected route notification and clears its poll on the next invalidation check", async () => {
    const fixture = harness(); const routeChanged = vi.fn();
    fixture.runtime.sendMessage.mockRejectedValue(new Error("Extension context invalidated."));
    fixture.helper.observeApplicationRoutes(routeChanged);
    (fixture.context.location as { href: string }).href = "https://modernatx.wd1.myworkdayjobs.com/job/test/step/2";
    fixture.routeCheck();
    expect(routeChanged).toHaveBeenCalledOnce();

    await vi.waitFor(() => expect(fixture.disconnect).toHaveBeenCalledOnce());
    fixture.routeCheck();
    expect(fixture.clearPoll).toHaveBeenCalledWith(7);
    expect(fixture.disconnect).toHaveBeenCalledOnce();
    await expect(fixture.helper.wait(1)).rejects.toThrow("Scout was reloaded");
  });

  it("keeps healthy message responses available and permits normal delayed work", async () => {
    const fixture = harness();
    await expect(fixture.helper.sendRuntimeMessage({ type: "scout.workdayStepResult" })).resolves.toEqual({ accepted: true });
    await expect(fixture.helper.wait(1)).resolves.toBeUndefined();
    expect(fixture.disconnect).not.toHaveBeenCalled();
  });

  it.each(["trusted edit callback", "session stop callback"])("contains a synchronous invalidated API getter in the %s", async mode => {
    const fixture = harness();
    Object.defineProperty(fixture.runtime, "sendMessage", {
      configurable: true,
      get() { throw new Error("Extension context invalidated."); },
    });

    if (mode === "trusted edit callback") {
      const session = { userEditedKeys: new Set<string>() };
      expect(() => fixture.helper.recordWorkdayUserEdit(session, "field")).not.toThrow();
      expect(session.userEditedKeys.has("field")).toBe(true);
    } else {
      expect(() => fixture.helper.stopWorkdaySession(true)).not.toThrow();
      expect(fixture.context.__scoutWorkdaySession).toBeNull();
      expect(fixture.disconnect).toHaveBeenCalledOnce();
    }

    await expect(fixture.helper.wait(1)).rejects.toThrow("Scout was reloaded");
  });
});
