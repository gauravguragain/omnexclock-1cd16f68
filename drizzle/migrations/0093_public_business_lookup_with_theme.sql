DROP FUNCTION IF EXISTS public.get_public_business(text);

CREATE FUNCTION public.get_public_business(_business_code text)
RETURNS TABLE(name text, logo_url text, theme jsonb)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT b.name, b.logo_url, b.theme
  FROM public.businesses b
  WHERE _business_code IS NOT NULL
    AND btrim(_business_code) <> ''
    AND b.business_code = upper(btrim(_business_code))
    AND b.status = 'active'
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.get_public_business(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_business(text) TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.get_public_business(text) IS 'Signed-out lookup: name, logo and brand colours of one active business by exact code. Nothing else may be added.';