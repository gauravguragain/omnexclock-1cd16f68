import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const selectedPolicies = [
  "Authenticated users can upload runsheets",
  "Authenticated users can update runsheets",
  "Anyone can view dish photos",
  "Authenticated users can delete runsheets",
  "Authenticated users can view runsheets",
  "Authenticated can read event runsheets",
  "Public can view runsheets for signed URLs",
];
const migration = readFileSync(
  "drizzle/migrations/0090_remove_selected_broad_file_access_rules.sql",
  "utf8",
);
const statements = migration.split(";").map((sql) => sql.trim()).filter(Boolean);

describe("selected storage security fixes", () => {
  for (const policy of selectedPolicies) {
    it(`removes the broad ${policy} rule`, () => {
      expect(statements).toContain(`DROP POLICY IF EXISTS "${policy}" ON storage.objects`);
    });
  }
  it("changes only the seven selected rules, preserving other access paths", () => {
    expect(statements).toHaveLength(selectedPolicies.length);
    expect(new Set(statements)).toEqual(new Set(selectedPolicies.map(
      (policy) => `DROP POLICY IF EXISTS "${policy}" ON storage.objects`,
    )));
  });
});