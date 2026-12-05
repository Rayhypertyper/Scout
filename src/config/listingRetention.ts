export const PERSONAL_LISTING_RETENTION_MS = 7 * 24 * 60 * 60_000;

export function listingRetentionEnabled(): boolean {
  return process.env.SCOUT_EXPIRE_UNAPPLIED_LISTINGS === "1";
}
