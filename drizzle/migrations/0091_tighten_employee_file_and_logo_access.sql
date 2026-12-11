CREATE OR REPLACE FUNCTION public.is_admin_of_employee_folder(_folder text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.employees e
    JOIN public.user_roles r ON r.business_id = e.business_id
    WHERE e.id::text = lower(_folder)
      AND r.user_id = auth.uid()
      AND r.role IN ('admin', 'super_admin')
  )
$$;
REVOKE ALL ON FUNCTION public.is_admin_of_employee_folder(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_admin_of_employee_folder(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Admins can view clock photos" ON storage.objects;
DROP POLICY IF EXISTS "Admins can delete clock photos" ON storage.objects;
CREATE POLICY "Business admins can view own clock photos" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'clock-photos' AND public.is_admin_of_employee_folder((storage.foldername(name))[1]));
CREATE POLICY "Business admins can delete own clock photos" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'clock-photos' AND public.is_admin_of_employee_folder((storage.foldername(name))[1]));

DROP POLICY IF EXISTS "Admins read business docs" ON storage.objects;
CREATE POLICY "Business admins read employee docs" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'employee-documents'
    AND CASE WHEN (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
      THEN public.is_admin_of_business(((storage.foldername(name))[1])::uuid)
      ELSE false END
  );

DROP POLICY IF EXISTS "Public can view business logos" ON storage.objects;