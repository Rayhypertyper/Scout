import type { Internship } from "../domain/schemas.js";
import { redactSensitiveUrl } from "../utils/url.js";

export function sanitizeInternshipForExport(internship: Internship): Internship {
  return {
    ...internship,
    applicationUrl: redactSensitiveUrl(internship.applicationUrl),
    postingUrl: redactSensitiveUrl(internship.postingUrl),
    sourceUrl: redactSensitiveUrl(internship.sourceUrl),
    sources: internship.sources.map(redactSensitiveUrl),
  };
}
