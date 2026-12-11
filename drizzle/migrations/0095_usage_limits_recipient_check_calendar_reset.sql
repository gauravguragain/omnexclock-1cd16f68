CREATE TABLE public.usage_limit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bucket text NOT NULL,
  subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.usage_limit_events TO service_role;
ALTER TABLE public.usage_limit_events ENABLE ROW LEVEL SECURITY;
CREATE INDEX usage_limit_events_lookup_idx ON public.usage_limit_events (bucket, subject, created_at);
COMMENT ON TABLE public.usage_limit_events IS 'Ad-hoc usage counter for backend functions (email, AI, public links). Written only by usage_limit_hit; no client access.';

-- Returns true when the call is allowed. With _record = false it only checks.
CREATE FUNCTION public.usage_limit_hit(_bucket text, _subject text, _max integer, _window_seconds integer, _record boolean DEFAULT true)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE _n int;
BEGIN
  SELECT count(*) INTO _n FROM public.usage_limit_events
    WHERE bucket = _bucket AND subject = _subject
      AND created_at > now() - make_interval(secs => _window_seconds);
  IF _n >= _max THEN RETURN false; END IF;
  IF _record THEN
    INSERT INTO public.usage_limit_events (bucket, subject) VALUES (_bucket, _subject);
    IF random() < 0.02 THEN
      DELETE FROM public.usage_limit_events WHERE created_at < now() - interval '1 day';
    END IF;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.usage_limit_hit(text, text, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.usage_limit_hit(text, text, integer, integer, boolean) TO service_role;

CREATE FUNCTION public.email_recipient_allowed(_business_ids uuid[], _email text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  WITH e AS (SELECT lower(btrim(coalesce(_email, ''))) AS addr)
  SELECT (SELECT addr FROM e) <> '' AND (
    EXISTS (SELECT 1 FROM public.employees x, e WHERE x.business_id = ANY(_business_ids) AND lower(btrim(x.email)) = e.addr)
    OR EXISTS (SELECT 1 FROM public.crm_leads x, e WHERE x.business_id = ANY(_business_ids) AND (lower(btrim(x.email)) = e.addr OR x.normalized_email = e.addr))
    OR EXISTS (SELECT 1 FROM public.crm_customers x, e WHERE x.business_id = ANY(_business_ids) AND lower(btrim(x.email)) = e.addr)
    OR EXISTS (SELECT 1 FROM public.crm_stakeholders x, e WHERE x.business_id = ANY(_business_ids) AND lower(btrim(x.email)) = e.addr)
    OR EXISTS (SELECT 1 FROM public.businesses x, e WHERE x.id = ANY(_business_ids) AND lower(btrim(x.email)) = e.addr)
    OR EXISTS (SELECT 1 FROM public.crm_settings x, e WHERE x.business_id = ANY(_business_ids) AND e.addr IN (lower(btrim(x.signed_runsheet_email)), lower(btrim(x.deposit_proof_email))))
    OR EXISTS (SELECT 1 FROM public.user_roles r JOIN public.profiles p ON p.id = r.user_id, e WHERE r.business_id = ANY(_business_ids) AND lower(btrim(p.email)) = e.addr)
    OR EXISTS (SELECT 1 FROM public.fsl_settings x, e WHERE x.business_id = ANY(_business_ids) AND EXISTS (SELECT 1 FROM unnest(x.alert_emails) a WHERE lower(btrim(a)) = e.addr))
    OR EXISTS (SELECT 1 FROM public.service_maintenance_tasks x, e WHERE x.business_id = ANY(_business_ids) AND EXISTS (SELECT 1 FROM unnest(string_to_array(coalesce(x.reminder_email, ''), ',')) a WHERE lower(btrim(a)) = e.addr))
    OR EXISTS (SELECT 1 FROM public.crm_runsheets x, e WHERE x.business_id = ANY(_business_ids) AND EXISTS (SELECT 1 FROM unnest(x.emailed_to) a WHERE lower(btrim(a)) = e.addr))
  )
$$;
REVOKE ALL ON FUNCTION public.email_recipient_allowed(uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_recipient_allowed(uuid[], text) TO service_role;

CREATE FUNCTION public.reset_crm_calendar_token(_business_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE t text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin_of_business(_business_id) THEN
    RAISE EXCEPTION 'Only an admin of this business can reset the shared links' USING ERRCODE = '42501';
  END IF;
  t := encode(extensions.gen_random_bytes(24), 'hex');
  INSERT INTO public.crm_settings (business_id, calendar_token) VALUES (_business_id, t)
  ON CONFLICT (business_id) DO UPDATE SET calendar_token = EXCLUDED.calendar_token;
  INSERT INTO public.audit_logs (user_id, action, details, business_id)
  VALUES (auth.uid(), 'calendar_link_reset', jsonb_build_object('scope', 'calendar link, calendar feed and run sheet QR'), _business_id);
  RETURN t;
END $$;
REVOKE ALL ON FUNCTION public.reset_crm_calendar_token(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_crm_calendar_token(uuid) TO authenticated, service_role;