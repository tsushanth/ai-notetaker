// Shape of GET /api/admin/retention (ai-notetaker-backend/src/services/retentionMetrics.js) and small display helpers.

export interface ReturnCell { returned: number; eligible: number; rate: number | null }
export interface CohortRow {
  key: string; label: string; era: string; installs: number;
  d1: ReturnCell; d2: ReturnCell; d7: ReturnCell;
}
export interface Era { id: string; label: string; from: string }
export interface Cohorts {
  byEra: CohortRow[]; byWeek: CohortRow[]; byVersion: CohortRow[]; installs: number;
  eras: Era[]; identity: string; definition: string; truncated?: boolean;
}
export interface NameCount { name: string; count: number }
export interface FeaturePanel {
  feature: string; events: number; steps: NameCount[]; outcomes: number; ok: number; failed: number;
  successRate: number | null; failuresByReason: NameCount[]; lastHour: { ok: number; failed: number };
  lastEventAt: string | null; deniedByReason?: NameCount[];
}
export interface FailingFeature { feature: string; total: number; failed: number; rate: number; topReason: string }
export interface RetentionData {
  generatedAt: string; days: number; errors: string[]; cohorts: Cohorts | null; features: FeaturePanel[]; failing: FailingFeature[];
}

/** "42%" for a rate, "not yet" while the day has not finished for any install in the row. */
export function fmtCell(c: ReturnCell): string {
  if (c.rate == null) return 'not yet';
  return `${Math.round(c.rate * 100)}%`;
}

/** Same row, with the counts, for a tooltip. */
export function cellTitle(c: ReturnCell): string {
  return c.eligible ? `${c.returned} of ${c.eligible} installs came back` : 'This day has not ended for any install in this row yet';
}

export function isRetentionResponse(x: unknown): x is { success: true; data: RetentionData } {
  const d = x as { success?: unknown; data?: unknown } | null;
  const data = d && typeof d === 'object' ? (d.data as Partial<RetentionData> | undefined) : undefined;
  return !!data && Array.isArray(data.features) && Array.isArray(data.errors) && Array.isArray(data.failing);
}
