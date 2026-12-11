import { describe, expect, it } from "vitest";
import { isValidPortalPin } from "./portalPin";

describe("bank-details PIN rule", () => {
  it("accepts exactly 6 digits", () => {
    expect(isValidPortalPin("482913", "0007")).toBe(true);
  });
  it("rejects shorter, longer and non-digit PINs", () => {
    expect(isValidPortalPin("4829", "0007")).toBe(false);
    expect(isValidPortalPin("4829133", "0007")).toBe(false);
    expect(isValidPortalPin("48291a", "0007")).toBe(false);
  });
  it("rejects a PIN equal to the staff code", () => {
    expect(isValidPortalPin("123456", "123456")).toBe(false);
  });
});
