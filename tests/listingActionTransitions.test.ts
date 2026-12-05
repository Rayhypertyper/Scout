import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

import { deferred } from "./helpers/deferred.js";

const appSource = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const controllerSource = readFileSync(new URL("../public/app/listing-action-controller.js", import.meta.url), "utf8").replace(/^export /gm, "");
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const role = { listingType: "internship", listingId: "one", id: "one", company: "Labs", title: "Intern" };
const input = { ...role, action: "applied" };
const key = "internship:one";

function harness(implementation: "dashboard" | "controller") {
  const save = vi.fn(async () => ({ appliedRoleCount: 1 }));
  const remove = vi.fn(async () => ({ appliedRoleCount: 0 }));
  const state = {
    items: [role], data: { appliedRoleCount: 0 }, activeView: "roles", selectedRoleKey: null,
    pendingActions: new Set<string>(), actionRequests: new Map(), undoingActions: new Set<string>(),
    optimisticallyHiddenListings: new Set<string>(), undoStack: [], notifications: [],
  };
  const toast = vi.fn();
  const context = createContext({
    state, URLSearchParams, clearListingSnapshots: vi.fn(), invalidateRoleListingState: vi.fn(),
    isRoleFeedView: () => state.activeView === "roles", isSavedRoleView: () => false,
    listingKey: (type: string, id: string) => `${type}:${id}`,
    roleKey: (item: typeof role) => `${item.listingType}:${item.listingId}`,
    readFilters: () => ({}), roleFiltersKey: () => "same-filters",
    renderChrome: vi.fn(), renderRoles: vi.fn(), showToast: toast,
    insertRoleForUndo: (items: typeof role[], item: typeof role) => items.some((row) => row.id === item.id) ? items : [item, ...items],
    applyListingActionCounts: (data: object, payload: object) => ({ ...data, ...payload }),
    ensureRolesLoaded: vi.fn(async () => null),
    authClient: { fetchWithCsrf: (_path: string, options: { method: string }) => options.method === "DELETE" ? remove() : save() },
    readJsonResponse: (value: unknown) => value,
    api: { saveAction: save, undoAction: remove },
  });
  if (implementation === "dashboard") {
    runInContext(appSource.slice(appSource.indexOf("function rememberListingAction("), appSource.indexOf("function wait(milliseconds)")), context);
    runInContext(`globalThis.actions = {
      save: (input) => saveListingAction({ dataset: { listingType: input.listingType, listingId: input.listingId,
        listingAction: input.action, listingCompany: input.company, listingTitle: input.title } }),
      undo: undoLastListingAction,
      hidden: (key) => state.optimisticallyHiddenListings.has(key),
      hasUndo: () => state.undoStack.length > 0,
    };`, context);
  } else {
    runInContext(`${controllerSource}
      const controller = createListingActionController({ api, getData: () => state.data, getItems: () => state.items,
        getFiltersKey: () => "same-filters", roleKey, isRoleFeedView, isSavedRoleView,
        applyOptimisticCounts: (_action, delta) => { state.data.appliedRoleCount += delta; },
        applyPayload: (payload) => { Object.assign(state.data, payload); }, invalidate: invalidateRoleListingState,
        removeRole: (key) => { state.items = state.items.filter(item => roleKey(item) !== key); },
        restoreRole: (item) => { state.items = insertRoleForUndo(state.items, item); return true; },
        removeNotifications: () => {}, ensureRolesLoaded, showToast,
      });
      globalThis.actions = { save: controller.save, undo: controller.undoLast, hidden: controller.isHidden, hasUndo: controller.hasUndo };`, context);
  }
  const actions = runInContext("actions", context) as {
    save: (value: typeof input) => Promise<unknown>; undo: () => void; hidden: (key: string) => boolean; hasUndo: () => boolean;
  };
  return { state, save, remove, actions, toast };
}

describe.each(["dashboard", "controller"] as const)("%s listing action transitions", (implementation) => {
  it("locks a restored listing through undo of an already-completed save", async () => {
    const app = harness(implementation);
    await app.actions.save(input);
    const deletion = deferred<{ appliedRoleCount: number }>();
    app.remove.mockImplementationOnce(() => deletion.promise);
    app.actions.undo();
    expect(app.actions.hidden(key)).toBe(false);
    expect(app.state.items).toEqual([role]);
    await app.actions.save(input);
    expect(app.save).toHaveBeenCalledTimes(1);
    expect(app.toast).toHaveBeenLastCalledWith("Restoring this role… Wait for undo to finish before making another decision.");
    deletion.resolve({ appliedRoleCount: 0 });
    await tick();
    await app.actions.save(input);
    expect(app.save).toHaveBeenCalledTimes(2);
  });

  it("serializes undo behind a pending save and does not re-hide the restored row", async () => {
    const app = harness(implementation);
    const saving = deferred<{ appliedRoleCount: number }>();
    app.save.mockImplementationOnce(() => saving.promise);
    const pending = app.actions.save(input);
    app.actions.undo();
    expect(app.remove).not.toHaveBeenCalled();
    expect(app.state.data.appliedRoleCount).toBe(0);
    saving.resolve({ appliedRoleCount: 1 });
    await pending;
    await tick();
    expect(app.remove).toHaveBeenCalledOnce();
    expect(app.actions.hidden(key)).toBe(false);
    expect(app.state.data.appliedRoleCount).toBe(0);
  });

  it("restores retryable undo bookkeeping after navigation when DELETE fails", async () => {
    const app = harness(implementation);
    await app.actions.save(input);
    app.state.activeView = "analytics";
    app.remove.mockRejectedValueOnce(new Error("Undo unavailable"));
    app.actions.undo();
    await tick();
    expect(app.actions.hidden(key)).toBe(true);
    expect(app.actions.hasUndo()).toBe(true);
    expect(app.state.data.appliedRoleCount).toBe(1);
    expect(app.toast).toHaveBeenLastCalledWith("Undo unavailable");
    app.actions.undo();
    await tick();
    expect(app.remove).toHaveBeenCalledTimes(2);
    expect(app.actions.hidden(key)).toBe(false);
    expect(app.state.data.appliedRoleCount).toBe(0);
  });
});
