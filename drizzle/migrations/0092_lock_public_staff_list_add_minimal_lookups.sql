CREATE OR REPLACE FUNCTION public.get_public_business(_business_code text)
RETURNS TABLE(name text, logo_url text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT b.name, b.logo_url
  FROM public.businesses b
  WHERE _business_code IS NOT NULL
    AND btrim(_business_code) <> ''
    AND b.business_code = upper(btrim(_business_code))
    AND b.status = 'active'
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.get_public_business(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_business(text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_portal_supervisor(_employee_code text, _business_code text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE _is boolean;
BEGIN
  PERFORM public.portal_rate_guard(_business_code, _employee_code);
  IF _business_code IS NULL OR btrim(_business_code) = '' OR _employee_code IS NULL THEN
    RETURN false;
  END IF;
  SELECT lower(coalesce(e.job_title, '')) IN ('supervisor', 'manager') INTO _is
  FROM public.employees e
  JOIN public.businesses b ON b.id = e.business_id
  WHERE e.employee_code = _employee_code
    AND e.active = true
    AND b.business_code = upper(btrim(_business_code))
  LIMIT 1;
  RETURN coalesce(_is, false);
END $$;
REVOKE ALL ON FUNCTION public.is_portal_supervisor(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_portal_supervisor(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON public.employees_public FROM PUBLIC, anon, authenticated;
ALTER VIEW public.employees_public SET (security_invoker = on);
COMMENT ON VIEW public.employees_public IS 'DEPRECATED: no client access. Replaced by is_portal_supervisor and the code-validated employee functions.';