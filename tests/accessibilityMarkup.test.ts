import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

function source(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("accessibility contracts", () => {
  it("keeps the public surfaces keyboard-ready and zoom-friendly", () => {
    for (const path of [
      "public/landing.html",
      "public/auth/auth.html",
      "public/onboarding/onboarding.html",
      "public/index.html",
    ]) {
      const html = source(path);
      expect(html).toMatch(/<html\s+lang="[^"]+"/);
      expect(html).toContain('name="viewport" content="width=device-width, initial-scale=1"');
      expect(html).toContain('class="skip-link"');
    }
  });

  it("announces the dynamic landing demonstrations without making their decoration interactive", () => {
    const html = source("public/landing.html");
    const script = source("public/landing.js");
    expect(html).toContain('data-filter-summary aria-live="polite"');
    expect(html).toContain('<p class="sr-only" aria-live="polite" aria-atomic="true" data-handoff-announcer>');
    expect(html).toContain('<span class="fragment-intake-pulse" data-fragment-pulse aria-hidden="true"></span>');
    expect(html).toContain('<div class="ledger-heading" aria-hidden="true">');
    expect(script).toContain("handoffAnnouncer.textContent = `Showing ${");
    expect(script).toContain('accessibleText.className = "sr-only"');
    expect(script).toContain('visualText.setAttribute("aria-hidden", "true")');
    expect(script).toContain('window.matchMedia?.("(prefers-reduced-motion: reduce)")');
  });

  it("keeps authentication errors and requests perceivable", () => {
    const html = source("public/auth/auth.html");
    const script = source("public/auth/auth-page.js");
    expect(html).toContain('role="alert"');
    expect(html).toContain('role="status" aria-live="polite"');
    expect(script).toContain('field.removeAttribute("aria-invalid")');
    expect(script).toContain('button.setAttribute("aria-busy", "true")');
    expect(script).toContain("form.querySelector('[aria-invalid=\"true\"]')?.focus()");
  });

  it("keeps the onboarding combobox on one documented active-descendant model", () => {
    const script = source("public/onboarding/multi-select.js");
    expect(script).toContain('input.setAttribute("role", "combobox")');
    expect(script).toContain('input.setAttribute("aria-autocomplete", "list")');
    expect(script).toContain('input.setAttribute("aria-controls", list.id)');
    expect(script).toContain('list.setAttribute("role", "listbox")');
    expect(script).toContain('input.setAttribute("aria-activedescendant"');
    expect(script).toContain('optionNode.setAttribute("role", "option")');
    expect(script).toContain('optionNode.setAttribute("aria-selected"');
    expect(script).not.toContain('list.addEventListener("keydown"');
  });

  it("keeps custom dashboard selects keyboard-operable on touch layouts", () => {
    const script = source("public/themed-select.js");
    const css = source("public/themed-select.css");
    expect(script).toContain('const optionButton = document.createElement(select.multiple ? "label" : "button")');
    expect(script).toContain('optionButton.setAttribute("role", "option")');
    expect(script).toContain('optionButton.addEventListener("keydown"');
    expect(script).toContain('if (event.key === "ArrowDown")');
    expect(script).toContain('trigger.setAttribute("aria-label", selectLabel(select))');
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.themed-select-trigger,\s*\.themed-select-option \{\s*min-height: 44px;/);
    expect(css).toContain(".filter-select > .themed-select .themed-select-trigger,");
  });

  it("keeps visible focus and reduced-motion safeguards on every shipped surface", () => {
    for (const path of [
      "public/landing.css",
      "public/auth/auth.css",
      "public/onboarding/onboarding.css",
      "public/styles.css",
      "public/redesign.css",
      "public/themed-select.css",
    ]) {
      const css = source(path);
      expect(css).toMatch(/focus-visible/);
      expect(css).toContain("prefers-reduced-motion");
    }
  });

  it("covers rerender, loading, focus, and mobile contracts in the jobs app", () => {
    const html = source("public/index.html");
    const script = source("public/app.js");
    const css = source("public/redesign.css");
    expect(html).toContain('<kbd id="search-hotkey">⌘K</kbd>');
    expect(html).toContain('role="tabpanel" aria-labelledby="canada-tab"');
    expect(html).toContain('<aside id="role-detail-panel" class="role-detail-panel" hidden tabindex="-1" aria-labelledby="role-detail-title">');
    expect(html).toContain('<h2 id="results-heading" class="sr-only">Open roles</h2>');
    expect(script).toContain('role="alert"');
    expect(script).toContain('aria-controls="role-detail-panel"');
    expect(script).toContain("if (restoreFocus && state.roleDetailReturnFocus?.isConnected) state.roleDetailReturnFocus.focus();");
    expect(script).toContain("if (restoreFocus && state.menuReturnFocus?.isConnected) state.menuReturnFocus.focus();");
    expect(script).toContain('$("#role-list")?.setAttribute("aria-busy", String(state.loading || state.loadingMore))');
    expect(script).toContain('button.setAttribute("aria-busy", "true")');
    expect(css).toContain(".role-view-link,");
    expect(css).toContain(".dashboard-crawl-actions .quick-crawl-button,");
    expect(css).toContain(":where(a, button, input, select, summary):focus-visible");
    expect(css).toContain(".global-search:focus-within");
  });
});
