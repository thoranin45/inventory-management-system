import type { MessageKey } from "@/lib/i18n/translate";
import { isApiError } from "@/lib/api/errors";
import { FILE_PROBLEMS, ROW_PROBLEMS, type MatchKind, type Suggestion } from "@/lib/api/schemas/bank";
import type { FormError, T } from "@/components/gl/parts";

/** Server messages from bank_service.py and bank_links.py. A group in the pattern becomes {n} in the text. */
const SERVER_MESSAGE: [RegExp, MessageKey][] = [
  [/^Another bank account already has this name$/, "bank.srvNameTaken"],
  [/^This bank account is turned off$/, "bank.srvOff"],
  [/^Choose a cash or bank account of the chart/, "bank.srvLedger"],
  [/^The bank transaction is already /, "bank.srvChanged"],
  [/^(\d+) of its transactions are matched/, "bank.srvInUse"],
  [/^(\S+) is already matched with another/, "bank.srvTaken"],
  [/^(\S+) is VOID$/, "bank.srvVoid"],
  [/^Entry (\S+) doesn't move this amount/, "bank.srvEntry"],
  [/^(?:Statement|Bank transaction|Document) not found$/, "bank.srvGone"],
];

export function bankError(t: T, error: unknown): FormError {
  if (!isApiError(error)) return { message: t("common.somethingWrong") };
  const known = SERVER_MESSAGE.find(([pattern]) => pattern.test(error.message));
  return {
    message: known ? t(known[1], { n: known[0].exec(error.message)?.[1] ?? "" }) : error.userMessage || t("common.somethingWrong"),
    requestId: error.requestId,
  };
}

const has = <V extends string>(values: readonly V[], value: string): value is V => (values as readonly string[]).includes(value);

/** Why the file can't be used at all. */
export const fileProblemText = (t: T, problem: { code: string; message: string }) =>
  has(FILE_PROBLEMS, problem.code) ? t(`bank.file_${problem.code}`) : problem.message;

/** Why one row can't be read. */
export const rowProblemText = (t: T, code: string) => (has(ROW_PROBLEMS, code) ? t(`bank.row_${code}`) : code);

export const KIND_LABEL: Record<MatchKind, MessageKey> = {
  RECEIPT: "bank.kindReceipt",
  VOUCHER: "bank.kindVoucher",
  ENTRY: "bank.kindEntry",
};

export const REASON_LABEL: Record<Suggestion["reasons"][number], MessageKey> = {
  NUMBER: "bank.reasonNumber",
  NAME: "bank.reasonName",
  SAME_DAY: "bank.reasonDay",
};

const PAGE: Record<MatchKind, string> = { RECEIPT: "/payment-receipts/", VOUCHER: "/payment-vouchers?open=", ENTRY: "/journal?open=" };
/** Where the document can be read. */
export const documentHref = (kind: MatchKind, id: number) => PAGE[kind] + id;

/** "RC-2026-0012", a billing note's number, or the numbers of the unpaid documents. */
export function suggestionNumber(t: T, item: Suggestion): string {
  if (item.number) return item.number;
  const [first, ...more] = item.documents;
  const number = first?.number ?? `#${first?.id}`;
  return more.length > 0 ? t("bank.andMore", { number, n: more.length }) : number;
}

/** The statement's clock is "09:15:00". */
export const shortClock = (clock: string | null) => clock?.slice(0, 5) ?? "";

/** Column names as a spreadsheet shows them: A, B … Z, AA. */
export function columnLetter(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return letters;
}
