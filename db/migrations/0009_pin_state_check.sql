-- 0009  PIN code must belong to the address's state (India)
-- India Post assigns PIN codes by postal circle: the first two digits name the circle, and a circle can cover more
-- than one state or union territory. The check accepts any state the PIN's circle covers, so it never refuses a
-- valid address; it catches a PIN typed for the wrong state (e.g. a Mathura PIN under Karnataka).
SET search_path = erp, public;

CREATE FUNCTION pin_states(p_pin text) RETURNS char(2)[] LANGUAGE sql IMMUTABLE
  SET search_path = erp, public AS $$
  SELECT CASE left(p_pin, 2)
    WHEN '11' THEN ARRAY['07']
    WHEN '12' THEN ARRAY['06'] WHEN '13' THEN ARRAY['06']
    WHEN '14' THEN ARRAY['03'] WHEN '15' THEN ARRAY['03'] WHEN '16' THEN ARRAY['03','04']
    WHEN '17' THEN ARRAY['02']
    WHEN '18' THEN ARRAY['01'] WHEN '19' THEN ARRAY['01','38']
    WHEN '20' THEN ARRAY['09'] WHEN '21' THEN ARRAY['09'] WHEN '22' THEN ARRAY['09'] WHEN '23' THEN ARRAY['09']
    WHEN '24' THEN ARRAY['09','05'] WHEN '25' THEN ARRAY['09'] WHEN '26' THEN ARRAY['09','05']
    WHEN '27' THEN ARRAY['09'] WHEN '28' THEN ARRAY['09']
    WHEN '30' THEN ARRAY['08'] WHEN '31' THEN ARRAY['08'] WHEN '32' THEN ARRAY['08'] WHEN '33' THEN ARRAY['08'] WHEN '34' THEN ARRAY['08']
    WHEN '36' THEN ARRAY['24'] WHEN '37' THEN ARRAY['24'] WHEN '38' THEN ARRAY['24'] WHEN '39' THEN ARRAY['24','26']
    WHEN '40' THEN ARRAY['27','30'] WHEN '41' THEN ARRAY['27'] WHEN '42' THEN ARRAY['27'] WHEN '43' THEN ARRAY['27'] WHEN '44' THEN ARRAY['27']
    WHEN '45' THEN ARRAY['23'] WHEN '46' THEN ARRAY['23'] WHEN '47' THEN ARRAY['23'] WHEN '48' THEN ARRAY['23']
    WHEN '49' THEN ARRAY['22']
    WHEN '50' THEN ARRAY['36','37'] WHEN '51' THEN ARRAY['37','36'] WHEN '52' THEN ARRAY['37','34'] WHEN '53' THEN ARRAY['37','34']
    WHEN '56' THEN ARRAY['29'] WHEN '57' THEN ARRAY['29'] WHEN '58' THEN ARRAY['29'] WHEN '59' THEN ARRAY['29']
    WHEN '60' THEN ARRAY['33','34'] WHEN '61' THEN ARRAY['33'] WHEN '62' THEN ARRAY['33'] WHEN '63' THEN ARRAY['33'] WHEN '64' THEN ARRAY['33']
    WHEN '67' THEN ARRAY['32'] WHEN '68' THEN ARRAY['32','31'] WHEN '69' THEN ARRAY['32']
    WHEN '70' THEN ARRAY['19'] WHEN '71' THEN ARRAY['19'] WHEN '72' THEN ARRAY['19'] WHEN '73' THEN ARRAY['19','11'] WHEN '74' THEN ARRAY['19','35']
    WHEN '75' THEN ARRAY['21'] WHEN '76' THEN ARRAY['21'] WHEN '77' THEN ARRAY['21']
    WHEN '78' THEN ARRAY['18']
    WHEN '79' THEN ARRAY['12','17','14','15','13','16']
    WHEN '80' THEN ARRAY['10','20'] WHEN '81' THEN ARRAY['10','20'] WHEN '82' THEN ARRAY['10','20']
    WHEN '83' THEN ARRAY['10','20'] WHEN '84' THEN ARRAY['10','20'] WHEN '85' THEN ARRAY['10','20']
    ELSE ARRAY[]::char(2)[] END::char(2)[]
$$;

CREATE FUNCTION trg_address_pin_state() RETURNS trigger LANGUAGE plpgsql
  SET search_path = erp, public AS $$
DECLARE v_ok char(2)[];
BEGIN
  IF NEW.country <> 'IN' OR NEW.state_code = '97' THEN RETURN NEW; END IF;
  v_ok := pin_states(NEW.pin);
  IF cardinality(v_ok) = 0 THEN
    RAISE EXCEPTION 'ERP-ORG-028: % is not a valid Indian PIN code', NEW.pin;
  END IF;
  IF NOT (NEW.state_code = ANY (v_ok)) THEN
    RAISE EXCEPTION 'ERP-ORG-029: PIN % belongs to %, not to %', NEW.pin,
      (SELECT string_agg(name, ' / ' ORDER BY name) FROM state WHERE code = ANY (v_ok)),
      (SELECT name FROM state WHERE code = NEW.state_code);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER address_pin_state BEFORE INSERT OR UPDATE OF pin, state_code, country ON address
  FOR EACH ROW EXECUTE FUNCTION trg_address_pin_state();

GRANT EXECUTE ON FUNCTION pin_states(text) TO erp_app;
