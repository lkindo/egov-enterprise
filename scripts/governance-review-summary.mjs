#!/usr/bin/env node
import { readFileSync } from 'node:fs';
const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
if (report.authority !== 'governance-review-report-not-runtime-certification' || report.errors.length) {
  throw new Error('invalid governance review report');
}
// Only controlled counters/status are displayed; raw evidence is never interpolated into Markdown.
const { total, overdue, dueSoon, entries } = report.maintenance;
const counts = [total, overdue, dueSoon];
let urlSummary = '';
if (report.product === 'online' && report.urlState?.applicability === 'online-source') {
  const due = entries.filter(entry => ['overdue', 'due-soon'].includes(entry.freshness));
  const scheduled = source => due.filter(entry => entry.source === source).length;
  const { unapprovedItems, unapprovedRecords, opaqueRecords } = report.urlState;
  counts.push(unapprovedItems, unapprovedRecords, opaqueRecords);
  urlSummary = `URL schedules (overdue or due within 30 days) — census records ${scheduled('config/ui-url-state-census.json')}, `
    + `approval classes ${scheduled('config/ui-url-state-approval.json')}.\n\n`
    + `All URL records — ${unapprovedItems} unapproved items in ${unapprovedRecords} records, ${opaqueRecords} opaque records. `
    + 'See `urlState.unapprovedByClass` in the JSON report.\n\n';
} else if (report.product !== 'migration-tool' || report.urlState?.applicability !== 'not-applicable') {
  throw new Error('invalid URL review scope');
}
if (!counts.every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('invalid review counts');
process.stdout.write(`Governance review: **${overdue > 0 ? 'REVIEW REQUIRED' : 'SCHEDULED'}**\n\n`
  + `Tracked schedules: ${total}; overdue: **${overdue}**; due within 30 days: ${dueSoon}.\n\n`
  + urlSummary
  + `E2E duration remeasurement: **${report.performanceEvidence?.freshness === 'overdue' ? 'REQUIRED' : 'SCHEDULED / NOT APPLICABLE'}**.\n\n`
  + 'Calendar status does not certify code or institution deployment readiness. See the JSON artifact for unresolved scope and evidence.\n');
