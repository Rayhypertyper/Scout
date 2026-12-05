export function safeUrl(value: unknown): string;
export function isJobBoardUrl(value: unknown): boolean;
export interface ApplicationLinkRole {
  applicationUrl?: unknown;
  postingUrl?: unknown;
  qualificationDetails?: { applicationUrl?: unknown } | null;
  sourceUrl?: unknown;
  sources?: unknown;
  company?: unknown;
  title?: unknown;
}
export function applicationLink(role: ApplicationLinkRole): { url: string; isSearch: boolean };
