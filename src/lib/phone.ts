/**
 * Account phone numbers, in the one international form: +254 then nine digits.
 *
 * People type a Kenyan number every way there is — 0712 345 678, 712345678,
 * 254712345678, +254 712-345-678 — so all of those are accepted and turned
 * into "+254712345678". Anything that is not nine digits after the country
 * code is refused, not guessed at: a wrong number on an account is worse than
 * being asked again.
 *
 * The database enforces the same shape (migration 0022, users_phone_format).
 */
export const KENYA_PHONE = /^\+254[1-9]\d{8}$/;

/** "+254712345678", or null if it cannot be made into one. */
export function toKenyaE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/[^\d+]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("254")) digits = digits.slice(3);
  else if (digits.startsWith("0")) digits = digits.slice(1);
  const out = `+254${digits}`;
  return KENYA_PHONE.test(out) ? out : null;
}

/** The nine digits after +254, for the input box that shows +254 itself. */
export function localPart(e164: string | null | undefined): string {
  return e164 && KENYA_PHONE.test(e164) ? e164.slice(4) : "";
}

/** For reading: "+254 712 345 678". */
export function formatKenyaPhone(e164: string | null | undefined): string {
  if (!e164 || !KENYA_PHONE.test(e164)) return e164 ?? "";
  const n = e164.slice(4);
  return `+254 ${n.slice(0, 3)} ${n.slice(3, 6)} ${n.slice(6)}`;
}
