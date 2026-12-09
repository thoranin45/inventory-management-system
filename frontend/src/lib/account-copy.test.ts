import { describe, expect, it } from "vitest";

import { DICTIONARIES, translate, type MessageKey, type MessageVars } from "@/lib/i18n/translate";
import { ACCOUNT_MESSAGE_KEY, accountMessageText } from "./account-copy";

const en = (k: MessageKey, v?: MessageVars) => translate(DICTIONARIES.en, k, v);
const th = (k: MessageKey, v?: MessageVars) => translate(DICTIONARIES.th, k, v);

describe("account-copy: G2 password and user messages in both languages", () => {
  it("every mapped message has English and Thai text", () => {
    for (const [message, key] of Object.entries(ACCOUNT_MESSAGE_KEY)) {
      expect(en(key), message).not.toBe(key);
      expect(th(key), message).not.toBe(key);
      expect(th(key), message).not.toBe(en(key));
      expect(accountMessageText(th, message)).toBe(th(key));
    }
  });

  it("maps pydantic's username wording; shows anything else as sent", () => {
    expect(accountMessageText(en, "Value error, Username must be 3-50 characters: a-z")).toBe(en("users.errUsername"));
    expect(accountMessageText(th, "Something new from the server")).toBe("Something new from the server");
    expect(accountMessageText(th, undefined)).toBe(th("common.somethingWrong"));
  });
});
