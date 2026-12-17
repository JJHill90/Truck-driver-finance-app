/**
 * Australian calendar day for receipt defaults.
 * UTC toISOString().slice(0, 10) is still "yesterday" on an Australian morning.
 * Brisbane is the default (AEST, no daylight-saving jump). Sydney is accepted
 * for the same east-coast local day when the caller asks for it.
 */

const DEFAULT_ZONE = "Australia/Brisbane";

function auLocalIsoDate(now = new Date(), timeZone = DEFAULT_ZONE) {
  const when = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const zone = timeZone || DEFAULT_ZONE;
  try {
    const parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(when);
    const year = parts.find((part) => part.type === "year");
    const month = parts.find((part) => part.type === "month");
    const day = parts.find((part) => part.type === "day");
    if (!year || !month || !day) return fallback(when);
    return `${year.value}-${month.value}-${day.value}`;
  } catch {
    return fallback(when);
  }
}

function fallback(when) {
  const shifted = new Date(when.getTime() + 10 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

module.exports = {
  DEFAULT_ZONE,
  auLocalIsoDate,
};
