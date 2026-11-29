CREATE VIEW ppt_agent.classes WITH (security_barrier = true) AS
SELECT c.class_id, c.status, c.class_seq,
       (
         SELECT o.committed_at FROM ppt.operations o
         WHERE o.class_id = c.class_id AND o.status = 'committed'
         ORDER BY o.class_seq DESC LIMIT 1
       ) AS last_committed_at, c.name, c.school_year
FROM ppt.classes c
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = c.class_id AND a.actor_kind = 'agent'
);

CREATE VIEW ppt_agent.students WITH (security_barrier = true) AS
SELECT st.class_id, st.student_id, st.seat_number, st.group_key, st.enrollment_status, st.name
FROM ppt.students st
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = st.class_id AND a.actor_kind = 'agent'
);

CREATE VIEW ppt_agent.groups WITH (security_barrier = true) AS
SELECT g.class_id, g.group_key, g.name, g.leader_student_id
FROM ppt.groups g
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = g.class_id AND a.actor_kind = 'agent'
);

CREATE VIEW ppt_agent.accounts WITH (security_barrier = true) AS
SELECT ac.class_id, ac.student_id, ac.balance, ac.total_earned
FROM ppt.accounts ac
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = ac.class_id AND a.actor_kind = 'agent'
);

CREATE VIEW ppt_agent.transactions WITH (security_barrier = true) AS
SELECT t.class_id, t.transaction_id, t.student_id, t.kind, t.amount, t.earned_delta,
       t.occurred_at, t.effective_at, t.semester, t.rule_id, t.rule_rev,
       v.name AS rule_name, t.root_transaction_id, t.op_id, t.reason
FROM ppt.transactions t
LEFT JOIN ppt.rule_versions v
  ON v.class_id = t.class_id AND v.rule_id = t.rule_id AND v.rev = t.rule_rev
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = t.class_id AND a.actor_kind = 'agent'
);

CREATE VIEW ppt_agent.rules WITH (security_barrier = true) AS
SELECT r.class_id, r.rule_id, r.kind, r.event::text AS event, r.disabled, r.rev,
       v.name, v.amount, v.icon, v.category, v.effective_at
FROM ppt.rules r
JOIN ppt.rule_versions v ON v.class_id = r.class_id AND v.rule_id = r.rule_id AND v.rev = r.rev
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = r.class_id AND a.actor_kind = 'agent'
);

CREATE VIEW ppt_agent.rule_versions WITH (security_barrier = true) AS
SELECT v.class_id, v.rule_id, v.rev, v.name, v.amount, v.icon, v.category, v.effective_at
FROM ppt.rule_versions v
WHERE EXISTS (
  SELECT 1 FROM ppt.class_authorizations a
  WHERE a.class_id = v.class_id AND a.actor_kind = 'agent'
);

CREATE VIEW ppt_agent.class_settings WITH (security_barrier = true) AS
SELECT s.class_id, s.key,
       CASE s.key
         WHEN 'semesterPeriods' THEN (
           SELECT coalesce(jsonb_object_agg(period.key, (
             SELECT coalesce(jsonb_object_agg(field.key, (s.value->period.key)->field.key), '{}'::jsonb)
             FROM (VALUES ('start'), ('end')) AS field(key)
             WHERE jsonb_typeof((s.value->period.key)->field.key) IN ('string', 'null')
           )), '{}'::jsonb)
           FROM (VALUES ('midterm'), ('final')) AS period(key)
           WHERE jsonb_typeof(s.value->period.key) = 'object'
         )
         WHEN 'currency' THEN (
           SELECT coalesce(jsonb_object_agg(tier.key, (
             SELECT coalesce(jsonb_object_agg(field.key, (s.value->tier.key)->field.key), '{}'::jsonb)
             FROM (VALUES ('name'), ('icon'), ('rate')) AS field(key)
             WHERE CASE
               WHEN field.key = 'rate' THEN tier.key <> 'base'
                 AND jsonb_typeof((s.value->tier.key)->field.key) IN ('number', 'string', 'null')
               ELSE jsonb_typeof((s.value->tier.key)->field.key) IN ('string', 'null')
             END
           )), '{}'::jsonb)
           FROM (VALUES ('base'), ('tier1'), ('tier2')) AS tier(key)
           WHERE jsonb_typeof(s.value->tier.key) = 'object'
         )
         WHEN 'agentLimits' THEN (
           SELECT coalesce(jsonb_object_agg(field.key, s.value->field.key), '{}'::jsonb)
           FROM (VALUES ('max_students_per_call'), ('max_students_per_10min'), ('max_points_per_tx'),
                        ('max_points_per_student_per_day'), ('max_pending_held')) AS field(key)
           WHERE jsonb_typeof(s.value->field.key) = 'number'
         )
         WHEN 'currentSemester' THEN
           CASE WHEN jsonb_typeof(s.value) IN ('string', 'null') THEN s.value END
       END AS value
FROM ppt.settings_entries s
WHERE s.key IN ('semesterPeriods', 'currentSemester', 'currency', 'agentLimits')
  AND EXISTS (
    SELECT 1 FROM ppt.class_authorizations a
    WHERE a.class_id = s.class_id AND a.actor_kind = 'agent'
  );
