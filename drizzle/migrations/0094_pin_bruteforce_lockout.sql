CREATE TABLE public.pin_failed_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  ip text NOT NULL,
  business_code text NOT NULL DEFAULT '',
  code_hash text NOT NULL,
  employee_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.pin_failed_attempts TO service_role;
ALTER TABLE public.pin_failed_attempts ENABLE ROW LEVEL SECURITY;
CREATE INDEX pin_failed_attempts_ip_idx ON public.pin_failed_attempts (ip, created_at);
CREATE INDEX pin_failed_attempts_employee_idx ON public.pin_failed_attempts (employee_id, created_at) WHERE employee_id IS NOT NULL;
COMMENT ON TABLE public.pin_failed_attempts IS 'Wrong staff-code attempts for lockout (5 per 15 minutes). Written only by pin_guard_fail; no client access.';

CREATE FUNCTION public.pin_guard_locked(_ip text, _employee_id uuid DEFAULT NULL, _source text DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT
    (SELECT count(DISTINCT a.code_hash) FROM public.pin_failed_attempts a
      WHERE a.ip = coalesce(nullif(btrim(_ip), ''), 'unknown')
        AND a.created_at > now() - interval '15 minutes') >= 5
    OR (_employee_id IS NOT NULL AND
      (SELECT count(*) FROM public.pin_failed_attempts a
        WHERE a.employee_id = _employee_id
          AND (_source IS NULL OR a.source = _source)
          AND a.created_at > now() - interval '15 minutes') >= 5)
$$;

CREATE FUNCTION public.pin_guard_fail(_source text, _ip text, _business_code text, _code text, _employee_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _addr text := coalesce(nullif(btrim(_ip), ''), 'unknown');
  _before int; _after int; _emp int := 0; _biz uuid;
BEGIN
  SELECT count(DISTINCT code_hash) INTO _before FROM public.pin_failed_attempts
    WHERE ip = _addr AND created_at > now() - interval '15 minutes';
  INSERT INTO public.pin_failed_attempts (source, ip, business_code, code_hash, employee_id)
    VALUES (_source, _addr, upper(btrim(coalesce(_business_code, ''))), md5(btrim(coalesce(_code, ''))), _employee_id);
  SELECT count(DISTINCT code_hash) INTO _after FROM public.pin_failed_attempts
    WHERE ip = _addr AND created_at > now() - interval '15 minutes';
  IF _employee_id IS NOT NULL THEN
    SELECT count(*) INTO _emp FROM public.pin_failed_attempts
      WHERE employee_id = _employee_id AND source = _source AND created_at > now() - interval '15 minutes';
  END IF;
  IF (_before < 5 AND _after >= 5) OR _emp = 5 THEN
    SELECT id INTO _biz FROM public.businesses
      WHERE upper(business_code) = upper(btrim(coalesce(_business_code, ''))) LIMIT 1;
    INSERT INTO public.audit_logs (user_id, action, details, business_id)
    VALUES (NULL, 'pin_lockout', jsonb_build_object(
      'source', _source, 'ip', _addr,
      'scope', CASE WHEN _emp = 5 THEN 'employee' ELSE 'ip' END,
      'employee_id', _employee_id, 'failed_attempts', 5, 'window_minutes', 15), _biz);
  END IF;
  DELETE FROM public.pin_failed_attempts WHERE created_at < now() - interval '1 day';
  RETURN _after >= 5 OR _emp >= 5;
END $$;

REVOKE ALL ON FUNCTION public.pin_guard_locked(text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pin_guard_fail(text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pin_guard_locked(text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.pin_guard_fail(text, text, text, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.portal_rate_guard(_business_code text, _code text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE _ip text; _win timestamptz; _n int;
BEGIN
  IF auth.uid() IS NOT NULL THEN RETURN; END IF;
  _ip := coalesce(nullif(btrim(split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1)), ''), 'unknown');

  -- Lockout: 5 different wrong codes per address per 15 minutes. Server-side callers are
  -- skipped because they all share one address and apply the guard themselves.
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    IF public.pin_guard_locked(_ip) THEN
      RAISE EXCEPTION 'Too many incorrect attempts. Please wait 15 minutes and try again.' USING ERRCODE = 'P0001';
    END IF;
    IF coalesce(btrim(_code), '') <> '' AND NOT EXISTS (
      SELECT 1 FROM public.employees e JOIN public.businesses b ON b.id = e.business_id
      WHERE btrim(e.employee_code) = btrim(_code) AND e.active
        AND (coalesce(btrim(_business_code), '') = '' OR upper(b.business_code) = upper(btrim(_business_code)))
    ) THEN
      PERFORM public.pin_guard_fail('code_lookup', _ip, _business_code, _code, NULL);
    END IF;
  END IF;

  _win := date_trunc('hour', now()) + floor(extract(minute from now())/15) * interval '15 minutes';
  INSERT INTO public.portal_code_attempts VALUES (_ip, coalesce(_business_code,''), md5(coalesce(_code,'')), _win)
  ON CONFLICT DO NOTHING;
  SELECT count(*) INTO _n FROM public.portal_code_attempts WHERE ip = _ip AND window_start = _win;
  IF _n > 40 THEN
    RAISE EXCEPTION 'Too many attempts. Please wait 15 minutes and try again.' USING ERRCODE = 'P0001';
  END IF;
  DELETE FROM public.portal_code_attempts WHERE window_start < now() - interval '1 day';
END $function$;

CREATE OR REPLACE FUNCTION public.fsl_staff_login(_code text, _business_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE r record; _ip text; _emp uuid;
BEGIN
  PERFORM public.portal_rate_guard(_business_code, _code);
  SELECT * INTO r FROM public.fsl_resolve_staff(_code, _business_code);
  IF r.employee_id IS NULL THEN
    -- A real staff code that is not allowed here counts against that staff member;
    -- an unknown code was already counted by the guard. Both get the same empty answer.
    IF auth.uid() IS NULL AND coalesce(auth.role(), '') <> 'service_role' THEN
      SELECT e.id INTO _emp FROM public.employees e JOIN public.businesses b ON b.id = e.business_id
        WHERE btrim(e.employee_code) = btrim(_code) AND e.active
          AND upper(b.business_code) = upper(btrim(_business_code)) LIMIT 1;
      IF _emp IS NOT NULL THEN
        _ip := split_part(current_setting('request.headers', true)::json->>'x-forwarded-for', ',', 1);
        IF public.pin_guard_locked(_ip, _emp, 'fsl') THEN
          RAISE EXCEPTION 'Too many incorrect attempts. Please wait 15 minutes and try again.' USING ERRCODE = 'P0001';
        END IF;
        PERFORM public.pin_guard_fail('fsl', _ip, _business_code, _code, _emp);
      END IF;
    END IF;
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('employee_id', r.employee_id, 'name', r.employee_name, 'business_id', r.business_id, 'is_supervisor', r.is_supervisor,
    'business_name', (SELECT name FROM public.businesses WHERE id = r.business_id));
END $function$;