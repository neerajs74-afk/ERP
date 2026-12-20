-- 0013  Organisation gaps and cost centre coverage
--   * every active profit centre must have at least one active cost centre: profit and loss lines need a
--     cost centre, so a profit centre without one cannot take expense or income postings
--   * v_pc_coverage: per profit centre, its active / inactive cost centres and which plant departments have
--     a cost centre; status ok / no cost centre / only inactive cost centres / profit centre inactive
--   * v_org_gaps: one list of what is missing in the organisation masters, with severity and the fix
--   * the last active cost centre of an active profit centre cannot be deactivated or deleted (ERP-ORG-038);
--     deactivate the profit centre first, or add another cost centre
SET search_path = erp, public;

CREATE VIEW v_pc_coverage WITH (security_invoker = true) AS
SELECT pc.tenant_id, pc.code AS profit_centre, pc.name, pl.code AS plant, le.code AS le, NOT pc.blocked AS active,
       count(cc.cc_id) FILTER (WHERE NOT cc.blocked)::int AS cc_active,
       count(cc.cc_id) FILTER (WHERE cc.blocked)::int     AS cc_inactive,
       coalesce((SELECT array_agg(pd.letter ORDER BY pd.letter) FROM plant_department pd
                  WHERE pd.plant_id = pc.plant_id
                    AND EXISTS (SELECT 1 FROM cost_centre c2 WHERE c2.pc_id = pc.pc_id AND c2.dept_letter = pd.letter AND NOT c2.blocked)),
                '{}') AS departments_covered,
       coalesce((SELECT array_agg(pd.letter ORDER BY pd.letter) FROM plant_department pd
                  WHERE pd.plant_id = pc.plant_id
                    AND NOT EXISTS (SELECT 1 FROM cost_centre c2 WHERE c2.pc_id = pc.pc_id AND c2.dept_letter = pd.letter AND NOT c2.blocked)),
                '{}') AS departments_open,
       CASE WHEN pc.blocked THEN 'inactive'
            WHEN count(cc.cc_id) FILTER (WHERE NOT cc.blocked) > 0 THEN 'ok'
            WHEN count(cc.cc_id) > 0 THEN 'only_inactive'
            ELSE 'none' END AS status
  FROM profit_centre pc
  JOIN plant pl ON pl.plant_id = pc.plant_id
  JOIN legal_entity le ON le.le_id = pl.le_id
  LEFT JOIN cost_centre cc ON cc.pc_id = pc.pc_id
 GROUP BY pc.tenant_id, pc.pc_id, pc.code, pc.name, pc.plant_id, pl.code, le.code, pc.blocked;

CREATE VIEW v_org_gaps WITH (security_invoker = true) AS
SELECT tenant_id, 'error' AS severity, 'profit_centre' AS object, profit_centre AS code,
       CASE status WHEN 'none' THEN 'No cost centre: expense and income cannot be posted to it'
                   ELSE 'Only inactive cost centres: expense and income cannot be posted to it' END AS issue,
       'Create cost centres from the catalogue (Plants, Cost centres) or add one' AS fix, 1 AS sort
  FROM v_pc_coverage WHERE status IN ('none', 'only_inactive')
UNION ALL
SELECT p.tenant_id, 'error', 'plant', p.code, 'Active plant without a profit centre', 'Choose its segment and product group on the plant', 2
  FROM plant p WHERE p.active AND NOT EXISTS (SELECT 1 FROM profit_centre pc WHERE pc.plant_id = p.plant_id)
UNION ALL
SELECT p.tenant_id, 'warning', 'plant', p.code, 'No departments chosen, so no cost centres are suggested', 'Tick its departments on the plant', 3
  FROM plant p WHERE p.active AND NOT EXISTS (SELECT 1 FROM plant_department d WHERE d.plant_id = p.plant_id)
UNION ALL
SELECT tenant_id, 'warning', 'profit_centre', profit_centre, 'Departments without a cost centre: ' || array_to_string(departments_open, ', '),
       'Create the suggested cost centres, or untick the department on the plant', 4
  FROM v_pc_coverage WHERE status = 'ok' AND cardinality(departments_open) > 0
UNION ALL
SELECT tenant_id, 'warning', CASE kind WHEN 'unit' THEN 'segment' ELSE 'product_group' END, code, 'Definition missing', 'Edit it and add a definition', 5
  FROM segment WHERE active AND coalesce(description, '') = ''
UNION ALL
SELECT tenant_id, 'warning', 'cost_centre', code, 'Definition missing', 'Edit it and add a definition', 6
  FROM cost_centre WHERE NOT blocked AND coalesce(description, '') = ''
UNION ALL
SELECT tenant_id, 'warning', 'department', letter, 'Definition missing', 'Edit it and add a definition', 7
  FROM cc_department WHERE active AND coalesce(description, '') = '';

GRANT SELECT ON v_pc_coverage, v_org_gaps TO erp_app;

CREATE FUNCTION trg_cc_keep_one() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NOT OLD.blocked AND NEW.blocked) IS NOT TRUE AND OLD.pc_id = NEW.pc_id THEN RETURN NEW; END IF;
  IF OLD.blocked THEN RETURN coalesce(NEW, OLD); END IF;            -- removing an inactive one never leaves a gap
  IF EXISTS (SELECT 1 FROM profit_centre WHERE pc_id = OLD.pc_id AND NOT blocked)
     AND NOT EXISTS (SELECT 1 FROM cost_centre WHERE pc_id = OLD.pc_id AND cc_id <> OLD.cc_id AND NOT blocked) THEN
    RAISE EXCEPTION 'ERP-ORG-038: % is the last active cost centre of profit centre %; add another cost centre or deactivate the profit centre first',
      OLD.code, (SELECT code FROM profit_centre WHERE pc_id = OLD.pc_id);
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER cc_keep_one BEFORE UPDATE OR DELETE ON cost_centre FOR EACH ROW EXECUTE FUNCTION trg_cc_keep_one();
