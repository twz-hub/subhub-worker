import type { AuditChainVerificationReport } from './audit-chain';
import type { AuditExportEvidenceReport } from './audit-export-evidence';
import type { AuditRetentionIntegrity } from './audit-retention-integrity';
import { PublicError, sha256, textEncoder } from './util';

export interface AuditExportIntegrityReport {
  version: 1;
  scope: 'admin_audit_export_integrity_report';
  generatedAt: number;
  integrity: 'verified' | 'partial' | 'invalid';
  checks: {
    rawAuditEvidence: AuditExportEvidenceReport & { retentionPolicy: {
      revision: number;
      maxAgeDays: number;
      retentionMs: number;
      degraded: boolean;
    } };
    auditChain: AuditChainVerificationReport;
    retentionLedger: AuditRetentionIntegrity;
  };
}

export type AuditExportIntegrityReportFormat = 'json' | 'ndjson' | 'csv';
const MAX_TIMESTAMP = 8_640_000_000_000_000;

export function buildAuditExportIntegrityReport(rawAuditEvidence: AuditExportIntegrityReport['checks']['rawAuditEvidence'],
  auditChain: AuditChainVerificationReport, retentionLedger: AuditRetentionIntegrity, nowMs = Date.now()): AuditExportIntegrityReport {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > MAX_TIMESTAMP || !rawAuditEvidence || rawAuditEvidence.scope !== 'admin_audit_export_evidence' ||
      !auditChain || !['verified', 'partial', 'invalid'].includes(auditChain.integrity) || !retentionLedger ||
      !['empty', 'unsealed', 'verified', 'invalid'].includes(retentionLedger.integrity)) {
    throw new PublicError('审计完整性报表输入无效');
  }
  const statuses = [rawAuditEvidence.integrity, auditChain.integrity,
    retentionLedger.integrity === 'verified' ? 'verified' : retentionLedger.integrity === 'invalid' ? 'invalid' : 'partial'];
  const integrity = statuses.includes('invalid') ? 'invalid' : statuses.includes('partial') ? 'partial' : 'verified';
  return { version: 1, scope: 'admin_audit_export_integrity_report', generatedAt: nowMs, integrity,
    checks: { rawAuditEvidence: structuredClone(rawAuditEvidence), auditChain: structuredClone(auditChain),
      retentionLedger: structuredClone(retentionLedger) } };
}

function csvCell(value: unknown): string {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

export async function exportAuditExportIntegrityReport(report: AuditExportIntegrityReport,
  format: AuditExportIntegrityReportFormat) {
  if (!report || report.version !== 1 || report.scope !== 'admin_audit_export_integrity_report' ||
      !Number.isSafeInteger(report.generatedAt) || report.generatedAt < 0 || report.generatedAt > MAX_TIMESTAMP ||
      !['verified', 'partial', 'invalid'].includes(report.integrity) ||
      !['json', 'ndjson', 'csv'].includes(format)) throw new PublicError('审计完整性报表导出参数无效');
  let text: string;
  let contentType: string;
  if (format === 'json') {
    text = JSON.stringify(report, null, 2) + '\n';
    contentType = 'application/json; charset=utf-8';
  } else if (format === 'ndjson') {
    text = [JSON.stringify({ recordType: 'manifest', version: report.version, scope: report.scope,
      generatedAt: report.generatedAt, integrity: report.integrity }),
    JSON.stringify({ recordType: 'check', check: 'rawAuditEvidence', result: report.checks.rawAuditEvidence }),
    JSON.stringify({ recordType: 'check', check: 'auditChain', result: report.checks.auditChain }),
    JSON.stringify({ recordType: 'check', check: 'retentionLedger', result: report.checks.retentionLedger })].join('\n') + '\n';
    contentType = 'application/x-ndjson; charset=utf-8';
  } else {
    const columns = ['record_type', 'version', 'scope', 'generated_at', 'overall_integrity', 'check', 'check_integrity', 'details_json'];
    const isoTime = new Date(report.generatedAt).toISOString();
    const rows: unknown[][] = [columns, ['manifest', report.version, report.scope, isoTime, report.integrity, null, null, null],
      ['check', report.version, report.scope, isoTime, report.integrity, 'rawAuditEvidence', report.checks.rawAuditEvidence.integrity,
        JSON.stringify(report.checks.rawAuditEvidence)],
      ['check', report.version, report.scope, isoTime, report.integrity, 'auditChain', report.checks.auditChain.integrity,
        JSON.stringify(report.checks.auditChain)],
      ['check', report.version, report.scope, isoTime, report.integrity, 'retentionLedger', report.checks.retentionLedger.integrity,
        JSON.stringify(report.checks.retentionLedger)]];
    text = rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    contentType = 'text/csv; charset=utf-8';
  }
  const bytes = textEncoder.encode(text).byteLength;
  return { format, filename: `subhub-audit-integrity-report.${format}`, contentType, text,
    sha256: await sha256(text), bytes };
}
