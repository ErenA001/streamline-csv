/**
 * Calendar helpers that deliberately avoid `Date`: no time zones, no
 * `Date.UTC` two-digit-year surprises.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** @param {number} year */
export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * @param {number} year
 * @param {number} month 1-12
 */
export function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 */
export function isValidYmd(year, month, day) {
  return (
    Number.isInteger(year) &&
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    year >= 1 &&
    year <= 9999 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 */
export function formatYmd(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** @param {string} text strict `YYYY-MM-DD` that is also a real calendar day */
export function isIsoDate(text) {
  const match = ISO_DATE.exec(text);
  return match !== null && isValidYmd(Number(match[1]), Number(match[2]), Number(match[3]));
}
