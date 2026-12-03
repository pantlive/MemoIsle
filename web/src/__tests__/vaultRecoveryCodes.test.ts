import { describe, expect, it } from "vitest";
import { parseRecoveryCodes, type RecoveryCode } from "../vault";

const parse = (input: string) => parseRecoveryCodes(input).map((item) => item.code);

describe("parseRecoveryCodes", () => {
  it("keeps a grouped code such as '0648 3528' as one", () => {
    expect(parse("0648 3528")).toEqual(["0648 3528"]);
    expect(parse("0648 3528 1234 5678")).toEqual(["0648 3528", "1234 5678"]);
    expect(parse("abcd   efgh")).toEqual(["abcd efgh"]);
  });

  it("splits a two-column copy and drops the list numbers", () => {
    const pasted = "1. 0648 3528\t\t 6. 1111 2222\r\n 2. 3333 4444\t\t 7. 5555 6666";
    expect(parse(pasted)).toEqual(["0648 3528", "1111 2222", "3333 4444", "5555 6666"]);
  });

  it("accepts the other list number styles and full-width separators", () => {
    expect(parse("1) 0648\u00a03528，2、1111\u30002222；3. abcd-efgh"))
      .toEqual(["0648 3528", "1111 2222", "abcd-efgh"]);
  });

  it("still splits long codes on spaces, commas and newlines", () => {
    expect(parse("aaa-111 bbb-222,ccc-333\naaa-111")).toEqual(["aaa-111", "bbb-222", "ccc-333"]);
    expect(parse("12345678 87654321")).toEqual(["12345678", "87654321"]);
    expect(parse("0648 3528,1111 2222")).toEqual(["0648 3528", "1111 2222"]);
  });

  it("skips codes that already exist and keeps their state", () => {
    const existing: RecoveryCode[] = [{ code: "0648  3528", used: true }];
    expect(parseRecoveryCodes("0648 3528\n1111 2222", existing))
      .toEqual([...existing, { code: "1111 2222", used: false }]);
  });

  it("truncates to 100 codes", () => {
    const pasted = Array.from({ length: 120 }, (_, index) => `code-${1000 + index}`).join("\n");
    const codes = parse(pasted);
    expect(codes).toHaveLength(100);
    expect(codes[99]).toBe("code-1099");
  });

  it("ignores blank input", () => {
    expect(parse(" \n ,； ")).toEqual([]);
  });
});
