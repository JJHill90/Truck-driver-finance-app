/**
 * Inclusive Australian financial-year day counts for GoTaxation Hub.
 * 1 Jul through 30 Jun is 365 days, or 366 when 29 Feb falls in the FY.
 * Suite keeps the shared forecast helper unchanged.
 */

function startYearOf(fy) {
  return Number(String(fy || "").split("-")[0]) || 0;
}

function utcDay(year, monthIndex, day) {
  return Date.UTC(year, monthIndex, day);
}

function daysInFinancialYear(fy) {
  const startYear = startYearOf(fy);
  if (!startYear) return 365;
  const start = utcDay(startYear, 6, 1);
  const endExclusive = utcDay(startYear + 1, 6, 1);
  return Math.round((endExclusive - start) / 86400000);
}

function daysElapsedInFinancialYear(fy, now = new Date()) {
  const startYear = startYearOf(fy);
  const total = daysInFinancialYear(fy);
  if (!startYear) return { elapsed: 0, total, fyStart: null, fyEnd: null };
  const fyStart = new Date(startYear, 6, 1);
  const fyEnd = new Date(startYear + 1, 5, 30);
  const today = now instanceof Date ? now : new Date(now);
  if (today < fyStart) return { elapsed: 0, total, fyStart, fyEnd };
  if (today > fyEnd) return { elapsed: total, total, fyStart, fyEnd };
  const startUtc = utcDay(fyStart.getFullYear(), fyStart.getMonth(), fyStart.getDate());
  const todayUtc = utcDay(today.getFullYear(), today.getMonth(), today.getDate());
  const elapsed = Math.round((todayUtc - startUtc) / 86400000) + 1;
  return { elapsed: Math.min(total, Math.max(1, elapsed)), total, fyStart, fyEnd };
}

module.exports = {
  daysInFinancialYear,
  daysElapsedInFinancialYear,
};
