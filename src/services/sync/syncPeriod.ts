export interface SyncPeriodRange {
  startDate: Date;
  endExclusiveDate: Date;
  label: string;
}

/**
 * Convert UI year/month filters into an exact `[startDate, endExclusiveDate)` range.
 * Returns `null` if neither year nor month is selected.
 */
export function resolveSyncPeriodRange(
  yearFilter: number | null,
  monthFilter: number | null,
  now = new Date(),
): SyncPeriodRange | null {
  if (yearFilter === null && monthFilter === null) return null;

  const year = yearFilter ?? now.getFullYear();
  if (monthFilter !== null) {
    const startDate = new Date(year, monthFilter - 1, 1, 0, 0, 0, 0);
    const endExclusiveDate = new Date(year, monthFilter, 1, 0, 0, 0, 0);
    return {
      startDate,
      endExclusiveDate,
      label: `${year}-${String(monthFilter).padStart(2, "0")}`,
    };
  }

  return {
    startDate: new Date(year, 0, 1, 0, 0, 0, 0),
    endExclusiveDate: new Date(year + 1, 0, 1, 0, 0, 0, 0),
    label: String(year),
  };
}
