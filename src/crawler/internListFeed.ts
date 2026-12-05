export interface InternListJobProperties {
  title?: unknown;
  company?: unknown;
  location?: unknown;
  salary?: unknown;
  workModel?: unknown;
  industry?: unknown;
  companySize?: unknown;
  qualifications?: unknown;
  expLevel?: unknown;
  jobFunction?: unknown;
  h1bSponsored?: unknown;
  isNewGrad?: unknown;
  roleType?: unknown;
  hireTime?: unknown;
  graduateTime?: unknown;
}

export interface InternListJobRecord {
  jobId?: unknown;
  tabCategory?: unknown;
  properties?: InternListJobProperties;
  postedAt?: unknown;
}

export interface InternListPage {
  total: number;
  jobList: InternListJobRecord[];
}

export function parseInternListResponse(value: unknown): InternListPage | null {
  if (!value || typeof value !== "object") return null;
  const response = value as { success?: unknown; result?: unknown };
  if (response.success !== true || !response.result || typeof response.result !== "object") return null;
  const result = response.result as { total?: unknown; jobList?: unknown };
  if (!Number.isInteger(result.total) || Number(result.total) < 0 || !Array.isArray(result.jobList)) return null;
  const jobList = result.jobList.filter((job): job is InternListJobRecord => Boolean(job && typeof job === "object"));
  return { total: Number(result.total), jobList };
}


export interface InternListFeedInventory {
  total: number;
  jobs: InternListJobRecord[];
  requests: number;
  rawRows: number;
  invalidRows: number;
  complete: boolean;
  totalsObserved: number[];
}

/** A complete bulk response gives one snapshot; bounded offsets handle API row caps. */
export async function collectInternListFeed(
  request: (position: number, count: number) => Promise<unknown>,
  maxRows = 94_000,
): Promise<InternListFeedInventory> {
  const jobs = new Map<string, InternListJobRecord>();
  const totalsObserved: number[] = [];
  let requests = 0;
  let rawRows = 0;
  let invalidRows = 0;
  const fetchPage = async (position: number, count: number): Promise<InternListPage> => {
    const page = parseInternListResponse(await request(position, count));
    requests += 1;
    if (!page) throw new Error("Invalid Intern List API response envelope.");
    totalsObserved.push(page.total);
    return page;
  };
  const add = (page: InternListPage): void => {
    rawRows += page.jobList.length;
    for (const job of page.jobList) {
      if (typeof job.jobId !== "string" || !job.jobId.trim()) { invalidRows += 1; continue; }
      jobs.set(job.jobId, job);
    }
  };
  const probe = await fetchPage(0, 1);
  let page = probe.total > 1 ? await fetchPage(0, Math.min(probe.total, maxRows)) : probe;
  let total = page.total;
  add(page);
  let position = page.jobList.length;
  // Offset advances by actual rows, since the server may cap the requested count.
  for (let offsetPages = 0; jobs.size < total && position < maxRows && offsetPages < 128; offsetPages += 1) {
    if (page.jobList.length === 0) break;
    page = await fetchPage(position, Math.min(1_000, maxRows - position));
    total = page.total;
    add(page);
    position += page.jobList.length;
  }
  return { total, jobs: [...jobs.values()], requests, rawRows, invalidRows,
    complete: jobs.size === total && invalidRows === 0, totalsObserved };
}
