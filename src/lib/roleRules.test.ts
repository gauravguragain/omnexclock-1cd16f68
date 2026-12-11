import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The role rules live in the database; this pins the rule text the owner approved.
const sql = readFileSync("drizzle/migrations/0096_close_role_profile_business_gaps.sql", "utf8");
const grantRule = sql.slice(sql.indexOf("CREATE FUNCTION public.can_grant_role"), sql.indexOf("REVOKE ALL ON FUNCTION public.can_grant_role"));
const [superPart, adminPart] = grantRule.split("OR (public.is_admin_of_business");

describe("who may grant which role", () => {
  it("lets super admins grant every business role but never the platform role", () => {
    expect(superPart).toContain("is_super_admin_of_business");
    for (const role of ["super_admin", "owner", "admin", "viewer", "roster_admin", "sales_marketing_manager", "food_safety_manager"]) expect(superPart).toContain(`'${role}'`);
    expect(grantRule).not.toContain("'master'");
  });

  it("stops admins granting, changing or removing Super Admin and Owner", () => {
    expect(adminPart).toContain("'admin'");
    expect(adminPart).not.toContain("'super_admin'");
    expect(adminPart).not.toContain("'owner'");
  });

  it("removes the old rule that let any admin manage every role", () => {
    expect(sql).toContain('DROP POLICY "Admins can manage own business roles" ON public.user_roles');
    expect(sql).toContain("CHECK (role::text <> 'master' OR business_id IS NULL)");
  });

  it("blocks self-approval and business status changes for everyone but the platform master", () => {
    expect(sql).toContain("NEW.approved IS DISTINCT FROM OLD.approved AND NEW.id = auth.uid()");
    expect(sql).toContain("NEW.status IS DISTINCT FROM OLD.status");
  });
});
