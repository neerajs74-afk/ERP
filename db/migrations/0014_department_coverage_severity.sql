-- 0014  Department coverage by severity, and the data for a fuller status report
--   * a department ticked on a plant whose profit centre has no active cost centre for it:
--       department active   -> error (a gap to fix)
--       department inactive -> info
--   * a department the group gave to a legal entity that none of the entity's plants ticks -> info
--   * severities: error (red), warning (amber), info (green)
--   * v_pc_department: one row per profit centre and department (ticked or with cost centres), for the matrix
--   * v_department_usage: per department, the entities given it, plants ticking it, cost centres, unused grants
SET search_path = erp, public;

DROP VIEW v_org_gaps;
DROP VIEW v_pc_coverage;

CREATE VIEW v_pc_department WITH (security_invoker = true) AS
SELECT pc.tenant_id, pc.code AS profit_centre, pl.code AS plant, d.letter, d.name AS department, d.active AS department_active,
       NOT pc.blocked AS pc_active,
       EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pc.plant_id AND pd.letter = d.letter) AS ticked,
       (SELECT count(*) FROM cost_centre c WHERE c.pc_id = pc.pc_id AND c.dept_letter = d.letter AND NOT c.blocked)::int AS cc_active,
       (SELECT count(*) FROM cost_centre c WHERE c.pc_id = pc.pc_id AND c.dept_letter = d.letter AND c.blocked)::int     AS cc_inactive
  FROM profit_centre pc
  JOIN plant pl ON pl.plant_id = pc.plant_id
  JOIN cc_department d ON d.tenant_id = pc.tenant_id
 WHERE EXISTS (SELECT 1 FROM plant_department pd WHERE pd.plant_id = pc.plant_id AND pd.letter = d.letter)
    OR EXISTS (SELECT 1 FROM cost_centre c WHERE c.pc_id = pc.pc_id AND c.dept_letter = d.letter);

CREATE VIEW v_pc_coverage WITH (security_invoker = true) AS
SELECT pc.tenant_id, pc.code AS profit_centre, pc.name, pl.code AS plant, le.code AS le, NOT pc.blocked AS active,
       count(cc.cc_id) FILTER (WHERE NOT cc.blocked)::int AS cc_active,
       count(cc.cc_id) FILTER (WHERE cc.blocked)::int     AS cc_inactive,
       coalesce((SELECT array_agg(x.letter ORDER BY x.letter) FROM v_pc_department x
                  WHERE x.profit_centre = pc.code AND x.ticked AND x.cc_active > 0), '{}') AS departments_covered,
       coalesce((SELECT array_agg(x.letter ORDER BY x.letter) FROM v_pc_department x
                  WHERE x.profit_centre = pc.code AND x.ticked AND x.cc_active = 0), '{}') AS departments_open,
       CASE WHEN pc.blocked THEN 'inactive'
            WHEN count(cc.cc_id) FILTER (WHERE NOT cc.blocked) > 0 THEN 'ok'
            WHEN count(cc.cc_id) > 0 THEN 'only_inactive'
            ELSE 'none' END AS status,
       coalesce((SELECT array_agg(x.letter ORDER BY x.letter) FROM v_pc_department x
                  WHERE x.profit_centre = pc.code AND x.ticked AND x.cc_active = 0 AND x.department_active), '{}') AS departments_gap,
       coalesce((SELECT array_agg(x.letter ORDER BY x.letter) FROM v_pc_department x
                  WHERE x.profit_centre = pc.code AND x.ticked AND x.cc_active = 0 AND NOT x.department_active), '{}') AS departments_info
  FROM profit_centre pc
  JOIN plant pl ON pl.plant_id = pc.plant_id
  JOIN legal_entity le ON le.le_id = pl.le_id
  LEFT JOIN cost_centre cc ON cc.pc_id = pc.pc_id
 GROUP BY pc.tenant_id, pc.pc_id, pc.code, pc.name, pl.code, le.code, pc.blocked;

CREATE VIEW v_department_usage WITH (security_invoker = true) AS
SELECT d.tenant_id, d.letter, d.name, d.active, d.sort_order,
       coalesce((SELECT array_agg(le.code ORDER BY le.code) FROM le_department ld JOIN legal_entity le USING (le_id)
                  WHERE ld.letter = d.letter AND ld.tenant_id = d.tenant_id), '{}') AS legal_entities,
       (SELECT count(*) FROM plant_department pd WHERE pd.letter = d.letter AND pd.tenant_id = d.tenant_id)::int AS plants,
       (SELECT count(*) FROM cost_centre c WHERE c.dept_letter = d.letter AND c.tenant_id = d.tenant_id AND NOT c.blocked)::int AS cost_centres,
       coalesce((SELECT array_agg(le.code ORDER BY le.code) FROM le_department ld JOIN legal_entity le USING (le_id)
                  WHERE ld.letter = d.letter AND ld.tenant_id = d.tenant_id AND le.active
                    AND NOT EXISTS (SELECT 1 FROM plant_department pd JOIN plant p USING (plant_id)
                                     WHERE pd.letter = d.letter AND p.le_id = le.le_id AND p.active)), '{}') AS unused_by
  FROM cc_department d;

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
SELECT tenant_id, 'error', 'profit_centre', profit_centre,
       'Department ' || letter || ' (' || department || ') is ticked at plant ' || plant || ' but has no active cost centre',
       'Create its cost centre (Suggest cost centres), or untick the department on the plant', 3
  FROM v_pc_department WHERE pc_active AND ticked AND cc_active = 0 AND department_active
UNION ALL
SELECT p.tenant_id, 'warning', 'plant', p.code, 'No departments chosen, so no cost centres are suggested', 'Tick its departments on the plant', 4
  FROM plant p WHERE p.active AND NOT EXISTS (SELECT 1 FROM plant_department d WHERE d.plant_id = p.plant_id)
UNION ALL
SELECT tenant_id, 'warning', CASE kind WHEN 'unit' THEN 'segment' ELSE 'product_group' END, code, 'Definition missing', 'Edit it and add a definition', 5
  FROM segment WHERE active AND coalesce(description, '') = ''
UNION ALL
SELECT tenant_id, 'warning', 'cost_centre', code, 'Definition missing', 'Edit it and add a definition', 6
  FROM cost_centre WHERE NOT blocked AND coalesce(description, '') = ''
UNION ALL
SELECT tenant_id, 'warning', 'department', letter, 'Definition missing', 'Edit it and add a definition', 7
  FROM cc_department WHERE active AND coalesce(description, '') = ''
UNION ALL
SELECT tenant_id, 'info', 'profit_centre', profit_centre,
       'Department ' || letter || ' (' || department || ') is inactive and has no cost centre here',
       'Nothing to do while the department is inactive; untick it on the plant if it is no longer needed', 8
  FROM v_pc_department WHERE pc_active AND ticked AND cc_active = 0 AND NOT department_active
UNION ALL
SELECT u.tenant_id, 'info', 'department', u.letter,
       'Given to ' || le || ' but no plant of ' || le || ' uses it',
       'Tick it on a plant when it is needed, or withdraw it from the entity on the Departments tab', 9
  FROM v_department_usage u, unnest(u.unused_by) le WHERE u.active;

GRANT SELECT ON v_pc_coverage, v_org_gaps, v_pc_department, v_department_usage TO erp_app;
