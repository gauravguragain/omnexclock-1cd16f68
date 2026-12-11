import { describe, expect, it } from "vitest";
import { generateEmployeeCode, isLockoutError, isValidEmployeeCode } from "./employeeCode";

describe("staff codes", () => {
  it("accepts 4 to 6 digit codes only", () => {
    expect(isValidEmployeeCode("0001")).toBe(true);
    expect(isValidEmployeeCode("12345")).toBe(true);
    expect(isValidEmployeeCode("123456")).toBe(true);
    expect(isValidEmployeeCode("123")).toBe(false);
    expect(isValidEmployeeCode("1234567")).toBe(false);
    expect(isValidEmployeeCode("12a4")).toBe(false);
  });

  it("gives new staff the next unused 4-digit code in sequence", () => {
    expect(generateEmployeeCode([])).toBe("0001");
    expect(generateEmployeeCode(["0001", "0002", "123456"])).toBe("0003");
  });

  it("recognises the lockout answer", () => {
    expect(isLockoutError({ message: "Too many incorrect attempts. Please wait 15 minutes and try again." })).toBe(true);
    expect(isLockoutError({ message: "permission denied" })).toBe(false);
    expect(isLockoutError(null)).toBe(false);
  });
});
