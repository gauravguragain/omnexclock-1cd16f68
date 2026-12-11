-- 1. User roles ---------------------------------------------------------------
CREATE FUNCTION public.can_grant_role(_business_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT _business_id IS NOT NULL AND (
    (public.is_super_admin_of_business(_business_id)
      AND _role::text IN ('super_admin','owner','admin','viewer','roster_admin','sales_marketing_manager','food_safety_manager'))
    OR (public.is_admin_of_business(_business_id)
      AND _role::text IN ('admin','viewer','roster_admin','sales_marketing_manager','food_safety_manager'))
  )
$$;
REVOKE ALL ON FUNCTION public.can_grant_role(uuid, public.app_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_grant_role(uuid, public.app_role) TO authenticated, service_role;

DROP POLICY "Admins can manage own business roles" ON public.user_roles;
CREATE POLICY "Admins can add roles they may grant" ON public.user_roles
  FOR INSERT TO authenticated WITH CHECK (public.can_grant_role(business_id, role));
CREATE POLICY "Admins can change roles they may grant" ON public.user_roles
  FOR UPDATE TO authenticated USING (public.can_grant_role(business_id, role)) WITH CHECK (public.can_grant_role(business_id, role));
CREATE POLICY "Admins can remove roles they may grant" ON public.user_roles
  FOR DELETE TO authenticated USING (public.can_grant_role(business_id, role));

ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_master_is_platform_only
  CHECK (role::text <> 'master' OR business_id IS NULL);

-- 2. Admin invitations --------------------------------------------------------
DROP POLICY "Super admins can insert invitations" ON public.admin_invitations;
DROP POLICY "Super admins can update invitations" ON public.admin_invitations;
CREATE POLICY "Super admins can insert invitations" ON public.admin_invitations
  FOR INSERT TO authenticated
  WITH CHECK (public.is_super_admin_of_business(business_id) AND public.can_grant_role(business_id, role));
CREATE POLICY "Super admins can update invitations" ON public.admin_invitations
  FOR UPDATE TO authenticated
  USING (public.is_super_admin_of_business(business_id))
  WITH CHECK (public.is_super_admin_of_business(business_id) AND public.can_grant_role(business_id, role));
ALTER TABLE public.admin_invitations ADD CONSTRAINT admin_invitations_no_platform_role
  CHECK (role::text <> 'master');

-- 3. Profiles -----------------------------------------------------------------
CREATE FUNCTION public.is_admin_of_profile(_profile_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles target
    JOIN public.user_roles me ON me.business_id = target.business_id
    WHERE target.user_id = _profile_id
      AND me.user_id = auth.uid()
      AND me.role IN ('admin','super_admin')
  )
$$;
REVOKE ALL ON FUNCTION public.is_admin_of_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin_of_profile(uuid) TO authenticated, service_role;

DROP POLICY "Admins can view all profiles" ON public.profiles;
DROP POLICY "Admins can update all profiles" ON public.profiles;
CREATE POLICY "Admins can view profiles in own business" ON public.profiles
  FOR SELECT TO authenticated USING (public.is_admin_of_profile(id));
CREATE POLICY "Admins can update profiles in own business" ON public.profiles
  FOR UPDATE TO authenticated USING (public.is_admin_of_profile(id)) WITH CHECK (public.is_admin_of_profile(id));

-- Runs as the caller on purpose: backend functions and the platform master are exempt.
CREATE FUNCTION public.guard_profile_sensitive_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR public.is_master() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.approved := false;
    RETURN NEW;
  END IF;
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    RAISE EXCEPTION 'The email on a profile cannot be changed here' USING ERRCODE = '42501';
  END IF;
  IF NEW.approved IS DISTINCT FROM OLD.approved AND NEW.id = auth.uid() THEN
    RAISE EXCEPTION 'You cannot change your own approval' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_profile_sensitive_fields BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_sensitive_fields();

-- 4. Businesses ---------------------------------------------------------------
CREATE FUNCTION public.guard_business_platform_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR public.is_master() THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'pending';
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
     OR NEW.business_code IS DISTINCT FROM OLD.business_code THEN
    RAISE EXCEPTION 'Only the platform administrator can change a business status, owner or code' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_business_platform_fields BEFORE INSERT OR UPDATE ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.guard_business_platform_fields();

-- 5. Master audit log ---------------------------------------------------------
DROP POLICY "Authenticated can insert master audit logs" ON public.master_audit_logs;
CREATE POLICY "Role holders can insert own master audit logs" ON public.master_audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid()));