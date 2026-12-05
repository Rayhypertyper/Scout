/** The endpoint is active transport; standalone API source configurations stay retired. */
export const RETIRED_JOBRIGHT_LIST_URL = "https://swan-api.jobright.ai/swan/mini-sites/list";

export const RETIRED_INTERN_LIST_MESSAGE = "Standalone Jobright mini-sites API source URLs are retired. Configure https://www.intern-list.com/; its adapter retrieves the active category API with the required POST body and public HTML fallback.";

/** API URLs lack a category POST body and must not be configured as crawl sources. */
export function isRetiredInternListSource(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/^www\./u, "");
    return host === "swan-api.jobright.ai" && url.pathname.startsWith("/swan/mini-sites/list");
  } catch {
    return false;
  }
}
