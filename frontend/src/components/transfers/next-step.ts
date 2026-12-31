import type { TransferDetail } from "@/lib/api/schemas/transfers";
import type { MessageKey } from "@/lib/i18n/translate";

/** There is no step that completes it: it is complete once all of it has been received. */
export type TransferStep = "dispatch" | "receive";

/** The one thing to do next with a transfer. The backend checks every step again. */
export function nextTransferStep(transfer: Pick<TransferDetail, "status" | "legacy_completed">): { text: MessageKey; main?: TransferStep } {
  if (transfer.legacy_completed) return { text: "transfers.legacyTransferBody" };
  switch (transfer.status.toUpperCase()) {
    case "DRAFT":
      return { text: "docPage.nextDispatch", main: "dispatch" };
    case "IN_TRANSIT":
      return { text: "docPage.nextReceiveTransfer", main: "receive" };
    case "PARTIALLY_RECEIVED":
      return { text: "docPage.nextReceiveRest", main: "receive" };
    case "COMPLETED":
      return { text: "docPage.transferDone" };
    default:
      return { text: "transfers.cancelledBody" };
  }
}
