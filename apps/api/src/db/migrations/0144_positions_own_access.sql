-- ADR-0275: a position is a person's access. A system role may carry its position's name; each
-- position owns one role (its permission set); the data below gives every position, employee and
-- role its counterpart without changing anyone's effective rights.
ALTER TABLE "roles" DROP CONSTRAINT "roles_system_or_custom";--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_system_or_custom" CHECK (("roles"."is_system" AND "roles"."code" IS NOT NULL AND ("roles"."name" IS NULL OR length(btrim("roles"."name")) > 0))
        OR (NOT "roles"."is_system" AND "roles"."code" IS NULL AND length(btrim("roles"."name")) > 0));--> statement-breakpoint
ALTER TABLE "hr_positions" ADD COLUMN "role_id" bigint;--> statement-breakpoint
ALTER TABLE "hr_positions" ADD CONSTRAINT "hr_positions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_positions_role_key" ON "hr_positions" USING btree ("role_id");--> statement-breakpoint
-- ADR-0275: a position IS a person's access. Data: every position gets a permission set (role) of
-- its own, every employee holding roles gets the position of exactly those roles, and every role
-- left without a position gets one by its name. Nobody's effective rights change: a position that
-- named several roles gets one role with their union, and ADMIN stays a separate, shared grant.
CREATE FUNCTION pg_temp.position_role(role_name text, sources bigint[]) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE candidate text := left(btrim(role_name), 80); n int := 2; created bigint;
BEGIN
  WHILE EXISTS (SELECT 1 FROM roles WHERE lower(name) = lower(candidate)) LOOP
    candidate := left(btrim(role_name), 74) || ' (' || n || ')';
    n := n + 1;
  END LOOP;
  INSERT INTO roles (name, is_system) VALUES (candidate, false) RETURNING id INTO created;
  INSERT INTO role_permissions (role_id, permission_code)
    SELECT DISTINCT created, permission_code FROM role_permissions WHERE role_id = ANY (sources);
  RETURN created;
END;
$$;--> statement-breakpoint
CREATE FUNCTION pg_temp.free_position_name(wanted text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE base text := left(btrim(regexp_replace(wanted, '\s+', ' ', 'g')), 80); candidate text; n int := 2;
BEGIN
  candidate := base;
  WHILE EXISTS (SELECT 1 FROM hr_positions WHERE lower(name) = lower(candidate) AND archived_at IS NULL) LOOP
    candidate := left(base, 74) || ' (' || n || ')';
    n := n + 1;
  END LOOP;
  RETURN candidate;
END;
$$;--> statement-breakpoint
CREATE FUNCTION pg_temp.hold_roles(position_ref bigint, own bigint, with_admin boolean) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE admin_ref bigint := (SELECT id FROM roles WHERE code = 'ADMIN');
BEGIN
  UPDATE hr_positions SET role_id = own WHERE id = position_ref;
  DELETE FROM hr_position_roles WHERE position_id = position_ref;
  INSERT INTO hr_position_roles (position_id, role_id) VALUES (position_ref, own);
  IF with_admin AND admin_ref IS NOT NULL AND admin_ref <> own THEN
    INSERT INTO hr_position_roles (position_id, role_id) VALUES (position_ref, admin_ref);
  END IF;
END;
$$;--> statement-breakpoint
-- The employee's roles become exactly the position's, mirrored into the Finance Core company as
-- identity's mirrorCompanyRoles does, and owned by the position from now on (ADR-0243 #3).
CREATE FUNCTION pg_temp.follow_position(target_user bigint, old_text text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE before_roles bigint[]; after_roles bigint[]; companies text[]; position_ref bigint; position_name text;
BEGIN
  SELECT e.position_id, p.name INTO position_ref, position_name
    FROM hr_employees e JOIN hr_positions p ON p.id = e.position_id WHERE e.user_id = target_user;
  SELECT coalesce(array_agg(role_id ORDER BY role_id), '{}') INTO before_roles FROM user_roles WHERE user_id = target_user;
  SELECT coalesce(array_agg(role_id ORDER BY role_id), '{}') INTO after_roles FROM hr_position_roles WHERE position_id = position_ref;
  SELECT coalesce(array_agg(DISTINCT company_code), '{}') INTO companies FROM user_company_roles WHERE user_id = target_user;
  IF cardinality(companies) = 0 THEN
    SELECT coalesce(array_agg(DISTINCT company_code), '{}') INTO companies FROM user_company_roles;
  END IF;
  DELETE FROM user_roles WHERE user_id = target_user;
  INSERT INTO user_roles (user_id, role_id) SELECT target_user, x FROM unnest(after_roles) x;
  DELETE FROM user_company_roles WHERE user_id = target_user;
  INSERT INTO user_company_roles (user_id, company_code, role_id)
    SELECT target_user, c, x FROM unnest(companies) c, unnest(after_roles) x;
  UPDATE users SET roles_managed_by = 'HR_POSITION', updated_at = now() WHERE id = target_user;
  UPDATE hr_employees SET position = position_name WHERE user_id = target_user;
  INSERT INTO audit_log (actor_kind, actor_label, action, entity, entity_id, before, after)
    VALUES ('SYSTEM', 'migration 0144_positions_own_access', 'UPDATE', 'hr_employee', target_user::text,
      jsonb_build_object('position', old_text, 'roleIds', to_jsonb(before_roles)),
      jsonb_build_object('position', position_name, 'positionId', position_ref, 'roleIds', to_jsonb(after_roles)));
END;
$$;--> statement-breakpoint
-- A system role a position is built on keeps its code defaults; the rights of the roles the position
-- stands for are ticked on it as overrides (ADR-0165), so the api's boot sync keeps them.
CREATE FUNCTION pg_temp.build_on(system_ref bigint, sources bigint[]) RETURNS bigint
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO role_permission_overrides (role_id, permission_code, granted)
    SELECT DISTINCT system_ref, rp.permission_code, true FROM role_permissions rp
    WHERE rp.role_id = ANY (sources)
      AND NOT EXISTS (SELECT 1 FROM role_permissions x WHERE x.role_id = system_ref AND x.permission_code = rp.permission_code)
    ON CONFLICT (role_id, permission_code) DO UPDATE SET granted = true;
  INSERT INTO role_permissions (role_id, permission_code)
    SELECT DISTINCT system_ref, rp.permission_code FROM role_permissions rp WHERE rp.role_id = ANY (sources)
    ON CONFLICT DO NOTHING;
  RETURN system_ref;
END;
$$;--> statement-breakpoint
-- Which several roles each position stood for before it got a role of its own: a person holding exactly
-- those roles joins it.
CREATE TEMP TABLE position_sources (held bigint[] PRIMARY KEY, position_id bigint NOT NULL) ON COMMIT DROP;--> statement-breakpoint
DO $$
DECLARE
  admin_ref bigint := (SELECT id FROM roles WHERE code = 'ADMIN');
  labels jsonb := '{"ADMIN":"Админ","OFFICE":"Оффисын ажилтан","PROCUREMENT":"Татан авалтын ажилтан","WAREHOUSE":"Агуулахын ажилтан","ACCOUNTANT":"Нягтлан","HR":"Хүний нөөц","POS_CASHIER":"Кассчин","SALES_REP":"Борлуулалтын төлөөлөгч","DRIVER":"Жолооч","POS_SUPERVISOR":"Ахлах кассчин","PRODUCT_SPECIALIST":"Барааны мэргэжилтэн","FLOOR_ORGANIZER":"Заалны зохион байгуулагч","CCTV_OPERATOR":"Камерчин","CLEANER":"Үйлчлэгч","SELLER":"Худалдагч"}';
  -- The owner's decision of 2026-12-02 (ADR-0275 #4): these positions no longer grant ADMIN.
  admin_dropped jsonb := '["Заалны зохион байгуулагч","Камер хянагч"]';
  -- A position that stands for a system role by another name.
  system_of jsonb := '{"Камер хянагч":"CCTV_OPERATOR"}';
  -- The owner's sign-in, the one account that keeps ADMIN (owner's card, 2026-12-02); applied only
  -- while that account is an active ADMIN, so the change can never leave Bto without one.
  admin_login text := 'admin';
  keep_admin_only boolean;
  kept bigint[];
  p record; r record; u record;
  others bigint[]; with_admin boolean; own bigint; position_ref bigint; wanted text; system_ref bigint;
BEGIN
  keep_admin_only := EXISTS (SELECT 1 FROM users us JOIN user_roles ur ON ur.user_id = us.id
    WHERE us.username = admin_login AND us.status = 'ACTIVE' AND ur.role_id = admin_ref);
  -- 1. The positions that exist keep their staff and rights; each gets a role of its own.
  FOR p IN SELECT id, name FROM hr_positions ORDER BY id LOOP
    SELECT coalesce(array_agg(role_id ORDER BY role_id) FILTER (WHERE role_id IS DISTINCT FROM admin_ref), '{}'),
           coalesce(bool_or(role_id = admin_ref), false)
      INTO others, with_admin FROM hr_position_roles WHERE position_id = p.id;
    with_admin := with_admin AND NOT keep_admin_only AND NOT admin_dropped ? p.name;
    -- A position named as a system role (or mapped to one) is built on that role: its code defaults
    -- keep flowing to it, and the rights of the roles the position named are ticked on it as overrides.
    SELECT ro.id INTO system_ref FROM roles ro
      WHERE ro.is_system AND ro.code IS DISTINCT FROM 'ADMIN'
        AND ro.code = coalesce(system_of ->> p.name, (SELECT l.key FROM jsonb_each_text(labels) l WHERE l.value = p.name LIMIT 1))
        AND NOT EXISTS (SELECT 1 FROM hr_positions hp WHERE hp.role_id = ro.id);
    IF system_ref IS NOT NULL THEN
      own := pg_temp.build_on(system_ref, others);
    ELSIF cardinality(others) = 1 AND NOT EXISTS (SELECT 1 FROM hr_positions WHERE role_id = others[1]) THEN
      own := others[1];
    ELSE
      own := pg_temp.position_role(p.name, others);
    END IF;
    INSERT INTO position_sources
      SELECT array_agg(role_id ORDER BY role_id), p.id FROM hr_position_roles WHERE position_id = p.id
      HAVING count(*) > 1
      ON CONFLICT DO NOTHING;
    PERFORM pg_temp.hold_roles(p.id, own, with_admin);
    FOR u IN SELECT user_id, position FROM hr_employees WHERE position_id = p.id ORDER BY user_id LOOP
      PERFORM pg_temp.follow_position(u.user_id, u.position);
    END LOOP;
  END LOOP;

  -- 2. Every employee who holds roles but no position gets the position of exactly those roles:
  --    one role, the position named after it (Кассчин → «Кассчин»); several, a position named as
  --    the card's own text says (else after the roles), whose role holds their union.
  FOR u IN
    SELECT e.user_id, e.position, us.username, array_agg(ur.role_id ORDER BY ur.role_id) AS held
    FROM hr_employees e JOIN user_roles ur ON ur.user_id = e.user_id JOIN users us ON us.id = e.user_id
    WHERE e.position_id IS NULL
    GROUP BY e.user_id, e.position, us.username ORDER BY e.user_id
  LOOP
    kept := u.held;
    -- The owner's card of 2026-12-02: only their own sign-in keeps ADMIN; the others keep their
    -- other rights, and one who held ADMIN alone gets a position without rights, named by the card.
    IF keep_admin_only AND u.username IS DISTINCT FROM admin_login THEN
      kept := ARRAY(SELECT x FROM unnest(kept) x WHERE x IS DISTINCT FROM admin_ref ORDER BY x);
    END IF;
    IF cardinality(kept) = 0 THEN
      wanted := pg_temp.free_position_name(coalesce(nullif(btrim(coalesce(u.position, '')), ''), 'Эрхгүй ажилтан'));
      own := pg_temp.position_role(wanted, '{}');
      INSERT INTO hr_positions (name, role_id) VALUES (wanted, own) RETURNING id INTO position_ref;
      PERFORM pg_temp.hold_roles(position_ref, own, false);
      UPDATE hr_employees SET position_id = position_ref WHERE user_id = u.user_id;
      PERFORM pg_temp.follow_position(u.user_id, u.position);
      CONTINUE;
    END IF;
    SELECT ps.position_id INTO position_ref FROM position_sources ps
      JOIN hr_positions hp ON hp.id = ps.position_id
      WHERE ps.held = kept AND hp.archived_at IS NULL;
    IF position_ref IS NULL THEN
      SELECT hp.id INTO position_ref FROM hr_positions hp
        WHERE hp.archived_at IS NULL
          AND (SELECT array_agg(pr.role_id ORDER BY pr.role_id) FROM hr_position_roles pr WHERE pr.position_id = hp.id) = kept
        ORDER BY hp.id LIMIT 1;
    END IF;
    IF position_ref IS NULL THEN
      others := ARRAY(SELECT x FROM unnest(kept) x WHERE x IS DISTINCT FROM admin_ref ORDER BY x);
      with_admin := admin_ref = ANY (kept);
      IF cardinality(kept) = 1 AND NOT EXISTS (SELECT 1 FROM hr_positions WHERE role_id = kept[1]) THEN
        SELECT coalesce(ro.name, labels ->> ro.code, ro.code) INTO wanted FROM roles ro WHERE ro.id = kept[1];
        own := kept[1];
      ELSE
        wanted := nullif(btrim(coalesce(u.position, '')), '');
        IF wanted IS NULL OR EXISTS (SELECT 1 FROM hr_positions WHERE lower(name) = lower(left(btrim(regexp_replace(wanted, '\s+', ' ', 'g')), 80)) AND archived_at IS NULL) THEN
          SELECT string_agg(coalesce(ro.name, labels ->> ro.code, ro.code), ' + ' ORDER BY ro.id) INTO wanted
            FROM roles ro WHERE ro.id = ANY (kept);
        END IF;
        own := NULL;
      END IF;
      -- Several roles under the name of a system role (the sellers' «Худалдагч» is SELLER, ADR-0273):
      -- the position is built on that role.
      IF own IS NULL THEN
        SELECT ro.id INTO system_ref FROM roles ro
          WHERE ro.is_system AND ro.code IS DISTINCT FROM 'ADMIN'
            AND ro.code = (SELECT l.key FROM jsonb_each_text(labels) l WHERE lower(l.value) = lower(btrim(wanted)) LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM hr_positions hp WHERE hp.role_id = ro.id)
            AND NOT EXISTS (SELECT 1 FROM hr_positions hp WHERE lower(hp.name) = lower(btrim(wanted)) AND hp.archived_at IS NULL);
        IF system_ref IS NOT NULL THEN
          own := pg_temp.build_on(system_ref, others);
        END IF;
      END IF;
      wanted := pg_temp.free_position_name(wanted);
      IF own IS NULL THEN
        own := pg_temp.position_role(wanted, others);
      END IF;
      INSERT INTO hr_positions (name, role_id) VALUES (wanted, own) RETURNING id INTO position_ref;
      PERFORM pg_temp.hold_roles(position_ref, own, with_admin);
      INSERT INTO position_sources VALUES (kept, position_ref) ON CONFLICT DO NOTHING;
    END IF;
    UPDATE hr_employees SET position_id = position_ref WHERE user_id = u.user_id;
    PERFORM pg_temp.follow_position(u.user_id, u.position);
  END LOOP;

  -- 3. Every role still without a position gets one by its name, unless that name is taken: such a
  --    role is an unused set of defaults (its rights are ticked on a position instead).
  FOR r IN
    SELECT ro.id, coalesce(ro.name, labels ->> ro.code, ro.code) AS label FROM roles ro
    WHERE NOT EXISTS (SELECT 1 FROM hr_positions hp WHERE hp.role_id = ro.id)
    ORDER BY ro.is_system DESC, ro.id
  LOOP
    wanted := left(btrim(regexp_replace(r.label, '\s+', ' ', 'g')), 80);
    CONTINUE WHEN EXISTS (SELECT 1 FROM hr_positions WHERE lower(name) = lower(wanted) AND archived_at IS NULL);
    INSERT INTO hr_positions (name, role_id) VALUES (wanted, r.id) RETURNING id INTO position_ref;
    INSERT INTO hr_position_roles (position_id, role_id) VALUES (position_ref, r.id);
  END LOOP;
END;
$$;--> statement-breakpoint
ALTER TABLE "hr_positions" ALTER COLUMN "role_id" SET NOT NULL;
