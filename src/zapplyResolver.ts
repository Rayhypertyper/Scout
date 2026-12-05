import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { internshipContentHash } from "./classification/analyzeJob.js";
import { providerJobIdentityKeys } from "./deduplication/deduplicate.js";
import { readListingDestinations, resolveOpaqueApplicationRedirect } from "./deduplication/destinations.js";
import { InternshipSchema } from "./domain/schemas.js";
import { isZapplyApplicationUrl, normalizedJobUrl } from "./utils/url.js";

/** Promote exact cached destinations without changing listing IDs, status,
 * observation dates, or application history. Keep old decision aliases too. */
export function promoteStoredZapplyDestinations(database: DatabaseSync): { listings: number; actions: number } {
  const destinations = readListingDestinations(database);
  const replace = (value: string | null): string | null => value && isZapplyApplicationUrl(value)
    ? destinations.get(normalizedJobUrl(value)) ?? value : value;
  let listings = 0;
  let actions = 0;
  database.exec("BEGIN IMMEDIATE");
  try {
    const rows = database.prepare(`SELECT id, payload_json FROM internships
      WHERE application_url LIKE '%zapply.%' OR posting_url LIKE '%zapply.%'
        OR CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.qualificationDetails.applicationUrl') END LIKE '%zapply.%'`)
      .all() as unknown as Array<{ id: string; payload_json: string }>;
    const update = database.prepare(`UPDATE internships SET application_url = @applicationUrl,
      posting_url = @postingUrl, payload_json = @payload, content_hash = @contentHash,
      canonical_url = @canonicalPostingUrl, canonical_application_url = @canonicalApplicationUrl,
      canonical_posting_url = @canonicalPostingUrl, provider_identity = @providerIdentity WHERE id = @id`);
    for (const row of rows) {
      let payload: unknown;
      try { payload = JSON.parse(row.payload_json); } catch { continue; }
      const parsed = InternshipSchema.safeParse(payload);
      if (!parsed.success) continue;
      const prior = parsed.data;
      const applicationUrl = replace(prior.applicationUrl)!;
      const postingUrl = replace(prior.postingUrl)!;
      const nestedUrl = replace(prior.qualificationDetails.applicationUrl);
      if (applicationUrl === prior.applicationUrl && postingUrl === prior.postingUrl
        && nestedUrl === prior.qualificationDetails.applicationUrl) continue;
      const job = { ...prior, applicationUrl, postingUrl,
        qualificationDetails: { ...prior.qualificationDetails, applicationUrl: nestedUrl } };
      update.run({ id: row.id, applicationUrl, postingUrl, payload: JSON.stringify(job),
        contentHash: internshipContentHash(job), canonicalApplicationUrl: normalizedJobUrl(applicationUrl),
        canonicalPostingUrl: normalizedJobUrl(postingUrl), providerIdentity: providerJobIdentityKeys(job)[0] ?? null });
      listings += 1;
    }
    for (const table of ["listing_actions", "user_listing_actions"] as const) {
      if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue;
      const rows = database.prepare(`SELECT rowid, application_url, posting_url FROM ${table}
        WHERE application_url LIKE '%zapply.%' OR posting_url LIKE '%zapply.%'`)
        .all() as unknown as Array<{ rowid: number; application_url: string | null; posting_url: string | null }>;
      const update = database.prepare(`UPDATE ${table} SET application_url = ?, posting_url = ? WHERE rowid = ?`);
      for (const row of rows) {
        const application = replace(row.application_url);
        const posting = replace(row.posting_url);
        if (application === row.application_url && posting === row.posting_url) continue;
        update.run(application, posting, row.rowid);
        actions += 1;
      }
      const identityTable = table === "listing_actions" ? "listing_action_identities" : "user_listing_action_identities";
      if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(identityTable)) continue;
      const identities = database.prepare(`SELECT rowid, identity_key FROM ${identityTable} WHERE identity_key LIKE 'url:%zapply.%'`)
        .all() as unknown as Array<{ rowid: number; identity_key: string }>;
      const columns = table === "listing_actions" ? "listing_key" : "user_id, listing_key";
      const insert = database.prepare(`INSERT OR IGNORE INTO ${identityTable} (${columns}, identity_key, direct_job_ids_json)
        SELECT ${columns}, ?, direct_job_ids_json FROM ${identityTable} WHERE rowid = ?`);
      for (const identity of identities) {
        const original = identity.identity_key.slice(4);
        const destination = replace(original);
        if (destination && destination !== original) insert.run(`url:${normalizedJobUrl(destination)}`, identity.rowid);
      }
    }
    database.exec("COMMIT");
    return { listings, actions };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    database: { type: "string", default: "output/live/internships.db" },
    concurrency: { type: "string", default: "4" },
    output: { type: "string" },
  } });
  const concurrency = Number(values.concurrency);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error("concurrency must be between 1 and 8");
  const databasePath = resolve(values.database);
  const reportPath = resolve(values.output ?? `${dirname(databasePath)}/zapply-resolution-${Date.now()}.json`);
  await mkdir(dirname(reportPath), { recursive: true });
  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA busy_timeout = 30000");
  try {
    await backup(database, `${reportPath}.backup.db`);
    const urls = new Set<string>();
    for (const table of ["internships", "listing_actions", "user_listing_actions"] as const) {
      if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) continue;
      const rows = database.prepare(`SELECT application_url, posting_url FROM ${table}
        WHERE application_url LIKE '%zapply.%' OR posting_url LIKE '%zapply.%'`)
        .all() as unknown as Array<{ application_url: string | null; posting_url: string | null }>;
      for (const row of rows) for (const url of [row.application_url, row.posting_url]) {
        if (url && isZapplyApplicationUrl(url)) urls.add(normalizedJobUrl(url));
      }
    }
    const pending = [...urls];
    const results: Array<{ source: string; destination: string | null }> = [];
    let next = 0;
    console.log(`Resolving ${pending.length} distinct Zapply application links; backup saved.`);
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (next < pending.length) {
        const source = pending[next++]!;
        const target = await resolveOpaqueApplicationRedirect(source, databasePath);
        results.push({ source, destination: target === source ? null : target });
        if (results.length % 100 === 0) console.log(`Checked ${results.length}/${pending.length}; recovered ${results.filter((result) => result.destination).length}.`);
      }
    }));
    const promoted = promoteStoredZapplyDestinations(database);
    const report = { checkedAt: new Date().toISOString(), resolved: results.filter((result) => result.destination).length,
      unresolved: results.filter((result) => !result.destination).length, ...promoted, results };
    await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ ...report, results: undefined, reportPath }));
  } finally { database.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
}
