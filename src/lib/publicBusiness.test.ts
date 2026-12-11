import { describe, expect, it } from "vitest";
import { sanitizePublicTheme } from "./publicBusiness";

describe("signed-out brand colours", () => {
  it("keeps the business's brand colours", () => {
    expect(sanitizePublicTheme({ primary: "355 70% 35%", background: "0 0% 5%" })).toEqual({
      primary: "355 70% 35%",
      background: "0 0% 5%",
    });
  });

  it("drops anything that is not a known colour slot or not a colour value", () => {
    expect(
      sanitizePublicTheme({ primary: "red; background:url(x)", status: "active", id: "abc", card: "0 0% 10%" }),
    ).toEqual({ card: "0 0% 10%" });
    expect(sanitizePublicTheme(null)).toBeNull();
    expect(sanitizePublicTheme({ id: "abc" })).toBeNull();
  });
});
