import { writeSummary } from "./support/report";

/** Merges every worker's page records into findings.json and summary.md. */
export default function globalTeardown(): void {
  const { pages, errors, warnings, file } = writeSummary();
  console.log(`\nUI audit: ${pages} page views; distinct problems: ${errors} errors, ${warnings} warnings.\nReport: ${file}\n`);
}
