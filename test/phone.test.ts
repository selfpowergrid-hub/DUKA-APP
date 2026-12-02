/**
 * Account phone numbers: every way a Kenyan number gets typed comes out as
 * "+254" and nine digits, and anything else is refused rather than guessed.
 *
 * Run: npm run test:phone
 */
import { formatKenyaPhone, KENYA_PHONE, localPart, toKenyaE164 } from "../src/lib/phone";

let failures = 0;
const expect = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
};

const accepted: Array<[string, string]> = [
  ["0712345678", "+254712345678"],
  ["0712 345 678", "+254712345678"],
  ["712345678", "+254712345678"],
  ["254712345678", "+254712345678"],
  ["+254712345678", "+254712345678"],
  ["+254 712-345-678", "+254712345678"],
  ["(+254) 712 345 678", "+254712345678"],
  ["0110 123 456", "+254110123456"], // the newer 01xx mobile range
  ["0202 123 456", "+254202123456"], // a Nairobi landline is nine digits too
];
for (const [typed, want] of accepted) {
  const got = toKenyaE164(typed);
  expect(`"${typed}" becomes ${want}`, got === want, String(got));
}

const refused = [
  "", // nothing
  "07123456", // too short
  "07123456789", // too long
  "+2547123456789", // too long after the country code
  "+255712345678", // Tanzania, not Kenya
  "+2540712345678", // a 0 after the country code
  "071234567a", // a letter where a digit should be
  "phone", // not a number
];
for (const typed of refused) {
  expect(`"${typed}" is refused, not guessed at`, toKenyaE164(typed) === null);
}

expect("the stored form matches the database's own rule", KENYA_PHONE.source === "^\\+254[1-9]\\d{8}$");
expect("the input box shows the nine digits after +254", localPart("+254712345678") === "712345678");
expect("…and nothing for a missing or malformed number", localPart(null) === "" && localPart("0712") === "");
expect("it reads as +254 712 345 678", formatKenyaPhone("+254712345678") === "+254 712 345 678");

console.log(failures ? `\n${failures} PHONE CHECK(S) FAILED` : "\nALL PHONE CHECKS PASSED");
process.exit(failures ? 1 : 0);
