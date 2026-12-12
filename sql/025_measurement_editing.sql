-- =============================================================
-- TAILORFLOW — Migration 025 : mesures modifiables
-- =============================================================
-- À exécuter APRÈS 024. Script rejouable, aucune donnée supprimée.
--
-- Avant : chaque prise de mesures créait une nouvelle version de la fiche.
-- Maintenant : l'atelier modifie la fiche quand le client a grossi ou
-- maigri. Pour ne rien perdre :
--  - chaque modification est inscrite au journal d'activité, avec les
--    anciennes et les nouvelles valeurs (historique de la fiche) ;
--  - une commande remise garde une copie figée des mesures avec lesquelles
--    l'habit a été fait : modifier la fiche ensuite ne la change pas.
-- =============================================================

alter table public.measurements add column if not exists updated_at timestamptz;
alter table public.measurements add column if not exists updated_by uuid references public.profiles(id);
alter table public.orders add column if not exists measurement_snapshot jsonb;
comment on column public.orders.measurement_snapshot is
  'Copie figée de la fiche de mesures au moment de la remise : {garment_type, garment_label, field_meta, values, version, measured_at}.';


-- -------------------------------------------------------------
-- 1. Droit de modifier une fiche (atelier propriétaire, abonnement actif)
-- -------------------------------------------------------------
drop policy if exists "measurements_update_own" on public.measurements;
create policy "measurements_update_own" on public.measurements
  for update using (public.owns_client(client_id))
  with check (public.owns_client(client_id) and public.workspace_active());


-- -------------------------------------------------------------
-- 2. Contrôles : seules les valeurs et leurs libellés changent
-- -------------------------------------------------------------
create or replace function public.guard_measurement_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_key text;
  v_value jsonb;
begin
  -- La fiche reste attachée au même client et au même vêtement.
  new.client_id := old.client_id;
  new.garment_type := old.garment_type;
  new.version := old.version;
  new.created_at := old.created_at;
  new.taken_by := old.taken_by;

  if jsonb_typeof(new.values) is distinct from 'object' then
    raise exception 'MESURE_VALEUR_INVALIDE' using errcode = 'P0001';
  end if;
  for v_key, v_value in select * from jsonb_each(new.values) loop
    if jsonb_typeof(v_value) <> 'number' or v_value::numeric < 0 or v_value::numeric > 500 then
      raise exception 'MESURE_VALEUR_INVALIDE' using errcode = 'P0001';
    end if;
  end loop;

  if new.values is distinct from old.values
     or new.field_meta is distinct from old.field_meta
     or new.garment_label is distinct from old.garment_label then
    new.updated_at := now();
    new.updated_by := auth.uid();
  else
    new.updated_at := old.updated_at;
    new.updated_by := old.updated_by;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_measurement_update on public.measurements;
create trigger trg_guard_measurement_update
before update on public.measurements
for each row execute function public.guard_measurement_update();


-- -------------------------------------------------------------
-- 3. Historique : chaque changement de valeur est journalisé
-- -------------------------------------------------------------
create or replace function public.audit_measurement_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_client record;
  v_changes jsonb;
begin
  if new.values is not distinct from old.values then
    return null;
  end if;

  select c.owner_id, c.full_name into v_client from public.clients c where c.id = new.client_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'key', k,
           'label', coalesce(new.field_meta -> k ->> 'label', old.field_meta -> k ->> 'label', k),
           'unit', coalesce(new.field_meta -> k ->> 'unit', old.field_meta -> k ->> 'unit', 'cm'),
           'from', old.values -> k,
           'to', new.values -> k) order by k), '[]'::jsonb)
  into v_changes
  from (select jsonb_object_keys(old.values) as k union select jsonb_object_keys(new.values)) keys
  where (old.values -> k) is distinct from (new.values -> k);

  insert into public.audit_logs (user_id, owner_id, action, entity, entity_id, metadata)
  values (auth.uid(), v_client.owner_id, 'measurement_updated', 'measurement', new.id,
          jsonb_build_object('client', v_client.full_name, 'garment', coalesce(new.garment_label, new.garment_type), 'changes', v_changes));
  return null;
end;
$$;

drop trigger if exists trg_audit_measurement_update on public.measurements;
create trigger trg_audit_measurement_update
after update on public.measurements
for each row execute function public.audit_measurement_update();


-- -------------------------------------------------------------
-- 4. Commande remise : mesures figées
-- -------------------------------------------------------------
-- Nommé pour s'exécuter après les autres contrôles « before » de la commande.
create or replace function public.snapshot_order_measurement()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.measurement_snapshot := null;  -- jamais fourni par le navigateur
  elsif old.status = 'delivered' then
    new.measurement_snapshot := old.measurement_snapshot;
  elsif new.status = 'delivered' then
    select jsonb_build_object(
             'garment_type', m.garment_type,
             'garment_label', m.garment_label,
             'field_meta', m.field_meta,
             'values', m.values,
             'version', m.version,
             'measured_at', coalesce(m.updated_at, m.created_at))
    into new.measurement_snapshot
    from public.measurements m where m.id = new.measurement_id;
  else
    new.measurement_snapshot := old.measurement_snapshot;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_snapshot_order_measurement on public.orders;
create trigger trg_snapshot_order_measurement
before insert or update on public.orders
for each row execute function public.snapshot_order_measurement();

-- Commandes déjà remises : copie des mesures actuelles (meilleure information disponible).
alter table public.orders disable trigger user;
update public.orders o
set measurement_snapshot = jsonb_build_object(
      'garment_type', m.garment_type, 'garment_label', m.garment_label, 'field_meta', m.field_meta,
      'values', m.values, 'version', m.version, 'measured_at', coalesce(m.updated_at, m.created_at))
from public.measurements m
where m.id = o.measurement_id and o.status = 'delivered' and o.measurement_snapshot is null;
alter table public.orders enable trigger user;


-- -------------------------------------------------------------
-- 5. Droits : fonctions de déclencheur, aucune exposition à l'API
-- -------------------------------------------------------------
revoke execute on function public.guard_measurement_update() from public, anon, authenticated;
revoke execute on function public.audit_measurement_update() from public, anon, authenticated;
revoke execute on function public.snapshot_order_measurement() from public, anon, authenticated;

notify pgrst, 'reload schema';
