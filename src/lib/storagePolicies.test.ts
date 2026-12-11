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
describe("employee file and logo access rules", () => {
  const sql = readFileSync(
    "drizzle/migrations/0091_tighten_employee_file_and_logo_access.sql",
    "utf8",
  );
  const created = sql.split(";").filter((s) => /CREATE POLICY/.test(s));
  it("removes the rule that let signed-out visitors list logos", () => {
    expect(sql).toContain('DROP POLICY IF EXISTS "Public can view business logos" ON storage.objects');
  });
  it("removes the any-business admin rules for clock photos", () => {
    expect(sql).toContain('DROP POLICY IF EXISTS "Admins can view clock photos" ON storage.objects');
    expect(sql).toContain('DROP POLICY IF EXISTS "Admins can delete clock photos" ON storage.objects');
  });
  it("grants new access only to signed-in admins of the owning business", () => {
    expect(created).toHaveLength(3);
    for (const policy of created) {
      expect(policy).toMatch(/TO authenticated\b/);
      expect(policy).not.toMatch(/\b(anon|public)\s*(,|USING|WITH)/i);
      expect(policy).toMatch(/is_admin_of_(employee_folder|business)\(/);
    }
  });
});
