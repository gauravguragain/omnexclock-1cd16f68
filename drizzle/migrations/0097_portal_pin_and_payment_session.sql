CREATE TABLE public.employee_portal_pins (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  pin_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.employee_portal_pin_codes (
  employee_id uuid PRIMARY KEY REFERENCES public.employees(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.employee_portal_sessions (
  token_hash text PRIMARY KEY,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX employee_portal_sessions_employee_idx ON public.employee_portal_sessions (employee_id);

ALTER TABLE public.employee_portal_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_portal_pin_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_portal_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employee_portal_pins, public.employee_portal_pin_codes, public.employee_portal_sessions FROM PUBLIC, anon, authenticated;

-- Internal helpers -----------------------------------------------------------
CREATE FUNCTION public.portal_pin_employee(_business_code text, _employee_code text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT e.id FROM public.employees e JOIN public.businesses b ON b.id = e.business_id
  WHERE btrim(e.employee_code) = btrim(coalesce(_employee_code, '')) AND e.active
    AND upper(b.business_code) = upper(btrim(coalesce(_business_code, '')))
  LIMIT 1
$$;

CREATE FUNCTION public.portal_issue_session(_employee_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _token text;
BEGIN
  DELETE FROM public.employee_portal_sessions WHERE expires_at < now();
  _token := encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO public.employee_portal_sessions (token_hash, employee_id, expires_at)
  VALUES (encode(extensions.digest(_token, 'sha256'), 'hex'), _employee_id, now() + interval '15 minutes');
  RETURN _token;
END $$;

CREATE FUNCTION public.portal_session_employee(_token text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT s.employee_id FROM public.employee_portal_sessions s
  JOIN public.employees e ON e.id = s.employee_id AND e.active
  WHERE coalesce(_token, '') ~ '^[0-9a-f]{64}$'
    AND s.token_hash = encode(extensions.digest(_token, 'sha256'), 'hex')
    AND s.expires_at > now()
$$;

-- PIN login: issues a 15-minute session ---------------------------------------
CREATE FUNCTION public.portal_pin_login(_business_code text, _employee_code text, _pin text, _ip text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _emp uuid; _hash text; _locked boolean;
BEGIN
  IF public.pin_guard_locked(_ip) THEN RETURN jsonb_build_object('status', 'locked'); END IF;
  _emp := public.portal_pin_employee(_business_code, _employee_code);
  IF _emp IS NULL THEN
    _locked := public.pin_guard_fail('portal_pin', _ip, _business_code, _employee_code, NULL);
    RETURN jsonb_build_object('status', CASE WHEN _locked THEN 'locked' ELSE 'invalid' END);
  END IF;
  IF public.pin_guard_locked(_ip, _emp, 'portal_pin') THEN RETURN jsonb_build_object('status', 'locked'); END IF;
  SELECT pin_hash INTO _hash FROM public.employee_portal_pins WHERE employee_id = _emp;
  IF _hash IS NULL THEN RETURN jsonb_build_object('status', 'no_pin'); END IF;
  IF _pin IS NULL OR extensions.crypt(_pin, _hash) <> _hash THEN
    _locked := public.pin_guard_fail('portal_pin', _ip, _business_code, _employee_code, _emp);
    RETURN jsonb_build_object('status', CASE WHEN _locked THEN 'locked' ELSE 'invalid' END);
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'token', public.portal_issue_session(_emp));
END $$;

-- One-time setup code, sent by the backend to the email on file ---------------
CREATE FUNCTION public.portal_pin_request_code(_business_code text, _employee_code text, _ip text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _emp uuid; _code text; _locked boolean; r record;
BEGIN
  IF public.pin_guard_locked(_ip) THEN RETURN jsonb_build_object('status', 'locked'); END IF;
  _emp := public.portal_pin_employee(_business_code, _employee_code);
  IF _emp IS NULL THEN
    _locked := public.pin_guard_fail('portal_pin', _ip, _business_code, _employee_code, NULL);
    RETURN jsonb_build_object('status', CASE WHEN _locked THEN 'locked' ELSE 'invalid' END);
  END IF;
  IF public.pin_guard_locked(_ip, _emp, 'portal_pin') THEN RETURN jsonb_build_object('status', 'locked'); END IF;
  SELECT e.name, e.email, e.business_id INTO r FROM public.employees e WHERE e.id = _emp;
  IF coalesce(btrim(r.email), '') = '' THEN RETURN jsonb_build_object('status', 'no_email'); END IF;
  _code := lpad((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint % 1000000)::text, 6, '0');
  INSERT INTO public.employee_portal_pin_codes (employee_id, code_hash, expires_at, created_at)
  VALUES (_emp, extensions.crypt(_code, extensions.gen_salt('bf', 8)), now() + interval '10 minutes', now())
  ON CONFLICT (employee_id) DO UPDATE SET code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at, created_at = now();
  RETURN jsonb_build_object('status', 'ok', 'code', _code, 'email', btrim(r.email), 'name', r.name, 'business_id', r.business_id);
END $$;

-- Set or reset the PIN with the emailed code ----------------------------------
CREATE FUNCTION public.portal_pin_set(_business_code text, _employee_code text, _code text, _new_pin text, _ip text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _emp uuid; _hash text; _locked boolean; _biz uuid;
BEGIN
  IF public.pin_guard_locked(_ip) THEN RETURN jsonb_build_object('status', 'locked'); END IF;
  _emp := public.portal_pin_employee(_business_code, _employee_code);
  IF _emp IS NULL THEN
    _locked := public.pin_guard_fail('portal_pin', _ip, _business_code, _employee_code, NULL);
    RETURN jsonb_build_object('status', CASE WHEN _locked THEN 'locked' ELSE 'invalid' END);
  END IF;
  IF public.pin_guard_locked(_ip, _emp, 'portal_pin') THEN RETURN jsonb_build_object('status', 'locked'); END IF;
  IF coalesce(_new_pin, '') !~ '^[0-9]{6}$' OR _new_pin = btrim(_employee_code) THEN
    RETURN jsonb_build_object('status', 'weak_pin');
  END IF;
  SELECT code_hash INTO _hash FROM public.employee_portal_pin_codes WHERE employee_id = _emp AND expires_at > now();
  IF _hash IS NULL OR _code IS NULL OR extensions.crypt(_code, _hash) <> _hash THEN
    _locked := public.pin_guard_fail('portal_pin', _ip, _business_code, _employee_code, _emp);
    IF _locked THEN DELETE FROM public.employee_portal_pin_codes WHERE employee_id = _emp; END IF;
    RETURN jsonb_build_object('status', CASE WHEN _locked THEN 'locked' ELSE 'invalid' END);
  END IF;
  INSERT INTO public.employee_portal_pins (employee_id, pin_hash)
  VALUES (_emp, extensions.crypt(_new_pin, extensions.gen_salt('bf', 10)))
  ON CONFLICT (employee_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, updated_at = now();
  DELETE FROM public.employee_portal_pin_codes WHERE employee_id = _emp;
  DELETE FROM public.employee_portal_sessions WHERE employee_id = _emp;
  SELECT business_id INTO _biz FROM public.employees WHERE id = _emp;
  INSERT INTO public.audit_logs (user_id, action, details, business_id)
  VALUES (NULL, 'portal_pin_set', jsonb_build_object('employee_id', _emp, 'ip', _ip), _biz);
  RETURN jsonb_build_object('status', 'ok', 'token', public.portal_issue_session(_emp));
END $$;

-- Bank details: session token only --------------------------------------------
DROP FUNCTION public.get_my_payment_details(text, text);
DROP FUNCTION public.update_my_payment_details(text, text, text, text, text, text);

CREATE FUNCTION public.get_my_payment_details(_token text)
RETURNS TABLE(abn text, account_name text, bsb text, account_number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _emp uuid := public.portal_session_employee(_token);
BEGIN
  IF _emp IS NULL THEN RAISE EXCEPTION 'PORTAL_SESSION_EXPIRED' USING ERRCODE = 'P0001'; END IF;
  RETURN QUERY SELECT e.abn, e.account_name, e.bsb, e.account_number FROM public.employees e WHERE e.id = _emp;
END $$;

CREATE FUNCTION public.update_my_payment_details(_token text, _abn text, _account_name text, _bsb text, _account_number text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE _emp uuid := public.portal_session_employee(_token); _biz uuid;
BEGIN
  IF _emp IS NULL THEN RAISE EXCEPTION 'PORTAL_SESSION_EXPIRED' USING ERRCODE = 'P0001'; END IF;
  IF _abn IS NOT NULL AND length(regexp_replace(_abn, '\s', '', 'g')) NOT IN (0, 11) THEN RETURN false; END IF;
  UPDATE public.employees
     SET abn = NULLIF(regexp_replace(COALESCE(_abn, ''), '\s', '', 'g'), ''),
         account_name = NULLIF(TRIM(COALESCE(_account_name, '')), ''),
         bsb = NULLIF(TRIM(COALESCE(_bsb, '')), ''),
         account_number = NULLIF(TRIM(COALESCE(_account_number, '')), ''),
         updated_at = now()
   WHERE id = _emp
   RETURNING business_id INTO _biz;
  INSERT INTO public.audit_logs (user_id, action, details, business_id)
  VALUES (NULL, 'portal_payment_details_updated', jsonb_build_object('employee_id', _emp), _biz);
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.portal_pin_employee(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.portal_issue_session(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.portal_session_employee(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.portal_pin_login(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.portal_pin_request_code(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.portal_pin_set(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_payment_details(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.update_my_payment_details(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_pin_login(text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.portal_pin_request_code(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.portal_pin_set(text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_my_payment_details(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_my_payment_details(text, text, text, text, text) TO service_role;