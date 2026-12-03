/**
 * The plain parts of M-Pesa (src/lib/mpesa.ts): settings, the STK password
 * and timestamp, phone numbers, and reading Safaricom's callbacks. The
 * database side (pay_* functions) is in test:admin.
 *
 * Run: npm run test:mpesa
 */
import { darajaConfig, darajaTimestamp, mpesaPhone, parseC2B, parseStkCallback, SANDBOX, stkPassword } from "../src/lib/mpesa";

let failures = 0;
const expect = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "PASS " : "FAIL "} ${name}${detail ? "  — " + detail : ""}`);
};

// --- settings ------------------------------------------------------------------
const none = darajaConfig({});
expect("with nothing set, it says what is missing", !none.ok && none.missing.includes("MPESA_CONSUMER_KEY") && none.missing.includes("SUPABASE_SERVICE_ROLE_KEY"));
const sandbox = darajaConfig({ MPESA_CONSUMER_KEY: "k", MPESA_CONSUMER_SECRET: "s", SUPABASE_SERVICE_ROLE_KEY: "x" });
expect(
  "the sandbox needs only the app's key and secret",
  sandbox.ok && sandbox.config.shortcode === SANDBOX.shortcode && sandbox.config.base === SANDBOX.base && sandbox.config.partyB === SANDBOX.shortcode,
);
const liveMissing = darajaConfig({ MPESA_ENV: "production", MPESA_CONSUMER_KEY: "k", MPESA_CONSUMER_SECRET: "s", SUPABASE_SERVICE_ROLE_KEY: "x" });
expect("live needs the shortcode and passkey too", !liveMissing.ok && liveMissing.missing.join() === "MPESA_SHORTCODE,MPESA_PASSKEY", !liveMissing.ok ? liveMissing.missing.join() : "");
const till = darajaConfig({
  MPESA_ENV: "production", MPESA_TYPE: "till", MPESA_CONSUMER_KEY: "k", MPESA_CONSUMER_SECRET: "s",
  MPESA_SHORTCODE: "7654321", MPESA_PASSKEY: "p", MPESA_TILL: "123456", SUPABASE_SERVICE_ROLE_KEY: "x",
});
expect("a Till pays into the till number under its store number", till.ok && till.config.partyB === "123456" && till.config.shortcode === "7654321" && till.config.base === "https://api.safaricom.co.ke");

// --- the STK request ---------------------------------------------------------------
expect("the timestamp is Kenyan time", darajaTimestamp(new Date("2026-12-03T21:05:09Z")) === "20261204000509", darajaTimestamp(new Date("2026-12-03T21:05:09Z")));
expect(
  "the password is Safaricom's documented example",
  stkPassword(SANDBOX.shortcode, SANDBOX.passkey, "20160216165627") ===
    "MTc0Mzc5YmZiMjc5ZjlhYTliZGJjZjE1OGU5N2RkNzFhNDY3Y2QyZTBjODkzMDU5YjEwZjc4ZTZiNzJhZGExZWQyYzkxOTIwMTYwMjE2MTY1NjI3",
);
for (const [input, want] of [
  ["0712345678", "254712345678"],
  ["+254 712 345 678", "254712345678"],
  ["254112345678", "254112345678"],
  ["712345678", "254712345678"],
  ["0812345678", null],
  ["07123", null],
  [null, null],
] as const) {
  expect(`phone ${JSON.stringify(input)} → ${want}`, mpesaPhone(input) === want, String(mpesaPhone(input)));
}

// --- Safaricom's answers -------------------------------------------------------------
const paid = parseStkCallback({
  Body: {
    stkCallback: {
      MerchantRequestID: "29115-34620561-1",
      CheckoutRequestID: "ws_CO_191220191020363925",
      ResultCode: 0,
      ResultDesc: "The service request is processed successfully.",
      CallbackMetadata: {
        Item: [
          { Name: "Amount", Value: 5000.0 },
          { Name: "MpesaReceiptNumber", Value: "NLJ7RT61SV" },
          { Name: "Balance" },
          { Name: "TransactionDate", Value: 20191219102115 },
          { Name: "PhoneNumber", Value: 254708374149 },
        ],
      },
    },
  },
});
expect(
  "a paid STK answer gives the receipt and amount",
  paid?.code === 0 && paid.receipt === "NLJ7RT61SV" && paid.amount === 5000 && paid.phone === "254708374149" && paid.checkoutId === "ws_CO_191220191020363925",
  JSON.stringify(paid),
);
const cancelled = parseStkCallback({
  Body: { stkCallback: { MerchantRequestID: "1", CheckoutRequestID: "ws_CO_2", ResultCode: 1032, ResultDesc: "Request cancelled by user" } },
});
expect("a cancelled one has no receipt", cancelled?.code === 1032 && cancelled.receipt === null && cancelled.amount === null);
expect("anything else is not an STK answer", parseStkCallback({ hello: 1 }) === null && parseStkCallback(null) === null);

const c2b = parseC2B({
  TransactionType: "Pay Bill", TransID: "RKTQDM7W6S", TransTime: "20191122063845", TransAmount: "10",
  BusinessShortCode: "600638", BillRefNumber: "dl3f9a2c", InvoiceNumber: "", OrgAccountBalance: "49197.00",
  ThirdPartyTransID: "", MSISDN: "2547 ***** 126", FirstName: "John", MiddleName: "", LastName: "Doe",
});
expect(
  "a Paybill notice gives the receipt, amount, account number and name",
  c2b?.transId === "RKTQDM7W6S" && c2b.amount === 10 && c2b.billRef === "dl3f9a2c" && c2b.name === "John Doe" && c2b.transTime === "20191122063845",
  JSON.stringify(c2b),
);
expect("a notice with no amount is not a payment", parseC2B({ TransID: "X", TransAmount: "0" }) === null);

console.log(failures ? `\n${failures} M-PESA CHECK(S) FAILED` : "\nALL M-PESA CHECKS PASSED");
process.exit(failures ? 1 : 0);
