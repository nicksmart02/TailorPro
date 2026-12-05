-- =============================================================
-- TAILORFLOW — Migration 024 : correctifs de sécurité critiques + v4
-- =============================================================
-- À exécuter dans l'éditeur SQL Supabase APRÈS 023, en UNE seule fois,
-- puis déployer aussitôt le frontend v4.
--
-- Script rejouable sans risque. Il ne supprime aucune donnée métier.
--
-- Corrige notamment :
--  1. [CRITIQUE] Supabase accorde EXECUTE directement à « anon » et
--     « authenticated » sur toute fonction : les « revoke ... from public »
--     des migrations précédentes étaient donc sans effet. Les fonctions
--     internes (extend_subscription...) étaient appelables par n'importe qui,
--     SANS connexion : abonnement gratuit illimité, liste des ateliers.
--  2. [CRITIQUE] Remise d'une commande non soldée en modifiant le prix et le
--     statut dans la même requête.
--  3. Le client final pouvait lire les notes privées du couturier via l'API.
--  4. Un couturier pouvait rattacher une fiche à n'importe quel compte et
--     choisir lui-même le code d'invitation.
--  5. Un compte désactivé gardait le droit d'écrire.
--  6. Un client pouvait imposer le numéro et la date de sa commande.
--  7. Commande à 0 FCFA impossible à remettre (facture « impayée » à vie).
--  8. Demande d'accès refusée ou retirée impossible à renouveler.
--  9. Même client enregistrable deux fois (« 90 11 22 33 » / « 90112233 »).
-- 10. L'adresse email pouvait apparaître comme nom d'atelier public.
-- =============================================================


-- -------------------------------------------------------------
-- 1. ACCÈS : compte désactivé = aucun droit d'écriture
-- -------------------------------------------------------------
create or replace function public.has_active_access(p_owner_id uuid)
returns boolean
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.subscriptions s
    join public.profiles p on p.id = s.owner_id
    where s.owner_id = p_owner_id
      and p.is_active
      and (
        (s.status::text = 'trial' and s.trial_ends_at > now())
        or (s.status::text = 'active' and s.current_period_end > now())
      )
  );
$$;


-- -------------------------------------------------------------
-- 2. NOMS PUBLICS : jamais d'adresse email
-- -------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.profiles (id, full_name, role, email)
  values (
    new.id,
    left(coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), split_part(new.email, '@', 1)), 150),
    'pending',
    new.email
  );
  return new;
end;
$$;

create or replace function public.public_establishments(p_ids uuid[] default null)
returns table (id uuid, display_name text, phone text, address text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.id,
         coalesce(
           nullif(trim(p.establishment_name), ''),
           case when position('@' in p.full_name) > 0 then 'Atelier de couture' else p.full_name end
         )::text,
         p.establishment_phone::text,
         p.establishment_address::text
  from public.profiles p
  where auth.uid() is not null
    and p.is_active
    and p.role::text in ('couturier', 'admin', 'employee', 'accountant')
    and (p.id = any(p_ids) or (p_ids is null and public.has_active_access(p.id)));
$$;


-- -------------------------------------------------------------
-- 3. FICHES CLIENTS : champs sensibles protégés, doublons de téléphone
-- -------------------------------------------------------------
alter table public.clients add column if not exists portal_invite_expires_at timestamptz;

create or replace function public.guard_client_write()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  -- Appel direct depuis l'application. Les fonctions SECURITY DEFINER
  -- (invitation, validation d'une demande) ne sont pas concernées.
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.owner_id := auth.uid();
      new.created_by := auth.uid();
      new.user_id := null;
      new.portal_invite_code := null;
      new.portal_invite_expires_at := null;
      new.created_at := now();
    else
      new.owner_id := old.owner_id;
      new.created_by := old.created_by;
      new.created_at := old.created_at;
      new.portal_invite_code := old.portal_invite_code;
      new.portal_invite_expires_at := old.portal_invite_expires_at;
      -- Seul le retrait de l'accès (user_id → null) est permis.
      if new.user_id is distinct from old.user_id and new.user_id is not null then
        raise exception 'MODIFICATION_INTERDITE' using errcode = '42501';
      end if;
    end if;
  end if;

  if length(coalesce(public.normalize_phone(new.phone), '')) < 8 then
    if tg_op = 'INSERT' or new.phone is distinct from old.phone then
      raise exception 'TELEPHONE_INVALIDE' using errcode = 'P0001';
    end if;
  end if;

  if (tg_op = 'INSERT' or new.phone is distinct from old.phone)
     and exists (
       select 1 from public.clients c
       where c.owner_id = new.owner_id
         and c.phone_normalized = public.normalize_phone(new.phone)
         and c.id <> new.id
     ) then
    raise exception 'TELEPHONE_EXISTANT' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_guard_client_write on public.clients;
create trigger trg_guard_client_write
before insert or update on public.clients
for each row execute function public.guard_client_write();


-- -------------------------------------------------------------
-- 4. PORTAIL CLIENT : le client final ne lit plus la table « clients »
--    (elle contient les notes privées du couturier et le code d'invitation).
-- -------------------------------------------------------------
create or replace function public.is_my_client_record(p_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.clients c where c.id = p_client_id and c.user_id = auth.uid());
$$;

create or replace function public.is_my_order(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.orders o join public.clients c on c.id = o.client_id
    where o.id = p_order_id and c.user_id = auth.uid()
  );
$$;

create or replace function public.is_my_invoice(p_invoice_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.invoices i
    join public.orders o on o.id = i.order_id
    join public.clients c on c.id = o.client_id
    where i.id = p_invoice_id and c.user_id = auth.uid()
  );
$$;

create or replace function public.can_order_remotely(p_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.clients c
    join public.profiles p on p.id = c.user_id
    where c.id = p_client_id and c.user_id = auth.uid() and p.is_active
      and public.has_active_access(c.owner_id)
  );
$$;

-- Fiches du compte connecté, sans aucune colonne privée.
create or replace function public.my_client_records()
returns table (id uuid, owner_id uuid, full_name text, phone text, created_at timestamptz)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.id, c.owner_id, c.full_name::text, c.phone::text, c.created_at
  from public.clients c
  where c.user_id = auth.uid()
  order by c.created_at;
$$;

drop policy if exists "clients_select_self" on public.clients;

drop policy if exists "measurements_select_self" on public.measurements;
create policy "measurements_select_self" on public.measurements
  for select using (public.is_my_client_record(client_id));

drop policy if exists "orders_select_self" on public.orders;
create policy "orders_select_self" on public.orders
  for select using (public.is_my_client_record(client_id));

drop policy if exists "invoices_select_self" on public.invoices;
create policy "invoices_select_self" on public.invoices
  for select using (public.is_my_order(order_id));

drop policy if exists "payments_select_self" on public.payments;
create policy "payments_select_self" on public.payments
  for select using (public.is_my_invoice(invoice_id));

drop policy if exists "orders_insert_client_self" on public.orders;
create policy "orders_insert_client_self" on public.orders
  for insert with check (public.can_order_remotely(client_id));


-- -------------------------------------------------------------
-- 5. INVITATIONS : code plus robuste, valable 30 jours
-- -------------------------------------------------------------
create or replace function public.generate_client_invite(p_client_id uuid)
returns varchar
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_code varchar(12);
begin
  if not exists (select 1 from public.clients where id = p_client_id and owner_id = auth.uid() and user_id is null) then
    raise exception 'CLIENT_INTROUVABLE' using errcode = 'P0001';
  end if;
  if not public.workspace_active() then
    raise exception 'NON_AUTORISE' using errcode = '42501';
  end if;

  loop
    -- gen_random_uuid() est un générateur cryptographique (contrairement à random()).
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
    exit when not exists (select 1 from public.clients where portal_invite_code = v_code);
  end loop;

  update public.clients
  set portal_invite_code = v_code, portal_invite_expires_at = now() + interval '30 days'
  where id = p_client_id;
  return v_code;
end;
$$;

create or replace function public.claim_client_invite(p_code varchar)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_client record;
  v_role text;
begin
  select role::text into v_role from public.profiles where id = auth.uid() and is_active;
  if v_role is null then
    raise exception 'COMPTE_INTROUVABLE' using errcode = 'P0001';
  end if;
  if v_role not in ('pending', 'client') then
    raise exception 'COMPTE_COUTURIER' using errcode = 'P0001';
  end if;

  select id, owner_id, phone into v_client
  from public.clients
  where portal_invite_code = upper(trim(p_code)) and user_id is null
    and (portal_invite_expires_at is null or portal_invite_expires_at > now())
  for update;

  if v_client.id is null then
    raise exception 'CODE_INVALIDE' using errcode = 'P0001';
  end if;

  update public.clients
  set user_id = auth.uid(), portal_invite_code = null, portal_invite_expires_at = null
  where id = v_client.id;

  -- Le téléphone de la fiche complète le profil : sans lui, « Rechercher mes
  -- ateliers » échouait pour tous les comptes activés par code.
  update public.profiles
  set role = case when role::text = 'pending' then 'client'::user_role else role end,
      phone = coalesce(nullif(trim(phone), ''), v_client.phone)
  where id = auth.uid();

  update public.client_link_requests set status = 'rejected', reviewed_at = now()
  where client_id = v_client.id and status = 'pending';

  return true;
end;
$$;

-- Une demande refusée peut être renouvelée après 7 jours, et un accès retiré
-- par l'atelier peut être redemandé (avant : blocage définitif et silencieux).
create or replace function public.request_client_links(p_user uuid, p_phone text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_norm text := public.normalize_phone(p_phone);
  v_count integer;
begin
  if v_norm is null or length(v_norm) < 8 then
    raise exception 'TELEPHONE_INVALIDE' using errcode = 'P0001';
  end if;

  insert into public.client_link_requests as r (client_id, user_id, owner_id)
  select c.id, p_user, c.owner_id
  from public.clients c
  where c.phone_normalized = v_norm
    and c.user_id is null
    and c.owner_id <> p_user
  on conflict (client_id, user_id) do update
    set status = 'pending', created_at = now(), reviewed_at = null
    where r.status = 'approved'
       or (r.status = 'rejected' and r.reviewed_at < now() - interval '7 days');

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;


-- -------------------------------------------------------------
-- 6. COMMANDES : création contrôlée, remise impossible si non soldée
-- -------------------------------------------------------------
create or replace function public.enforce_remote_order_pricing()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_owner_id uuid;
  v_client_user uuid;
  v_measurement_client uuid;
  v_catalog record;
begin
  select owner_id, user_id into v_owner_id, v_client_user from public.clients where id = new.client_id;
  if v_owner_id is null then
    raise exception 'CLIENT_INTROUVABLE' using errcode = 'P0001';
  end if;
  new.owner_id := v_owner_id;

  select client_id into v_measurement_client from public.measurements where id = new.measurement_id;
  if v_measurement_client is distinct from new.client_id then
    raise exception 'MESURE_INVALIDE' using errcode = 'P0001';
  end if;

  if new.status = 'delivered' then
    raise exception 'FACTURE_NON_REGLEE' using errcode = 'P0001';
  end if;

  -- Numéro, dates et auteur ne viennent jamais du navigateur.
  new.order_number := null;
  new.delivered_at := null;
  if auth.uid() is not null then
    new.created_at := now();
    new.created_by := auth.uid();
  end if;

  -- Commande saisie par le couturier, ou reprise de données côté serveur
  -- (éditeur SQL, service_role : pas d'utilisateur ; « anon » n'a aucun droit).
  if v_owner_id = auth.uid() or auth.uid() is null then
    return new;
  end if;

  -- Commande à distance passée par le client final.
  if v_client_user is distinct from auth.uid() then
    raise exception 'NON_AUTORISE' using errcode = '42501';
  end if;
  if new.catalog_item_id is null then
    raise exception 'ARTICLE_REQUIS' using errcode = 'P0001';
  end if;
  if new.due_date < current_date then
    raise exception 'DATE_INVALIDE' using errcode = 'P0001';
  end if;
  if new.quantity > 50 then
    raise exception 'QUANTITE_INVALIDE' using errcode = 'P0001';
  end if;

  select name, price into v_catalog from public.catalog_items
  where id = new.catalog_item_id and owner_id = v_owner_id and is_active = true;
  if not found then
    raise exception 'ARTICLE_INDISPONIBLE' using errcode = 'P0001';
  end if;

  new.garment_description := v_catalog.name;
  new.unit_price := v_catalog.price;
  new.status := 'pending';
  return new;
end;
$$;

-- Commande offerte (0 FCFA) : la facture naît réglée, sinon la remise est impossible.
create or replace function public.auto_generate_invoice()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.invoices (order_id, owner_id, amount_total, created_by, due_date, status)
  values (new.id, new.owner_id, new.total_price, new.created_by, new.due_date,
          case when new.total_price = 0 then 'paid'::invoice_status else 'unpaid'::invoice_status end);
  return new;
end;
$$;

update public.invoices set status = 'paid' where amount_total = 0 and status <> 'paid';

-- Prix et statut « remis » ne peuvent pas changer dans la même requête ; le
-- contrôle porte sur les montants réels de la facture.
create or replace function public.check_invoice_paid_before_delivery()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice record;
begin
  if new.status = 'delivered' and old.status is distinct from 'delivered' then
    if old.status = 'cancelled' then
      raise exception 'COMMANDE_VERROUILLEE' using errcode = 'P0001';
    end if;
    select amount_total, amount_paid into v_invoice from public.invoices where order_id = new.id for update;
    if not found or v_invoice.amount_paid < greatest(v_invoice.amount_total, round(new.unit_price * new.quantity, 2)) then
      raise exception 'FACTURE_NON_REGLEE' using errcode = 'P0001';
    end if;
    new.delivered_at := now();
  elsif new.status <> 'delivered' then
    new.delivered_at := null;
  end if;
  return new;
end;
$$;

create or replace function public.guard_order_update()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.owner_id := old.owner_id;
  new.order_number := old.order_number;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  new.catalog_item_id := old.catalog_item_id;

  if new.client_id is distinct from old.client_id then
    raise exception 'CLIENT_NON_MODIFIABLE' using errcode = 'P0001';
  end if;

  if old.status = 'delivered' then
    if new.status is distinct from old.status then
      raise exception 'COMMANDE_DEJA_REMISE' using errcode = 'P0001';
    end if;
    new.delivered_at := old.delivered_at;
  end if;

  if old.status in ('delivered', 'cancelled')
     and (new.unit_price is distinct from old.unit_price or new.quantity is distinct from old.quantity) then
    raise exception 'COMMANDE_VERROUILLEE' using errcode = 'P0001';
  end if;

  if new.measurement_id is distinct from old.measurement_id
     and not exists (select 1 from public.measurements m where m.id = new.measurement_id and m.client_id = new.client_id) then
    raise exception 'MESURE_INVALIDE' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- Opérateurs Mobile Money connus uniquement (sans bloquer l'historique).
do $$ begin
  alter table public.payment_requests add constraint payment_requests_operator_check
    check (operator is null or operator in ('tmoney', 'flooz')) not valid;
exception when duplicate_object then null; end $$;


-- -------------------------------------------------------------
-- 7. JOURNAL D'ACTIVITÉ (traçabilité des opérations sensibles)
-- -------------------------------------------------------------
alter table public.audit_logs add column if not exists owner_id uuid references public.profiles(id) on delete cascade;
create index if not exists idx_audit_logs_owner on public.audit_logs (owner_id, created_at desc);

do $$
declare r record;
begin
  for r in select policyname from pg_policies where schemaname = 'public' and tablename = 'audit_logs' loop
    execute format('drop policy if exists %I on public.audit_logs', r.policyname);
  end loop;
end $$;
alter table public.audit_logs enable row level security;
create policy "audit_logs_select_own" on public.audit_logs
  for select using (owner_id = auth.uid());
-- Aucune écriture directe : uniquement par les déclencheurs ci-dessous.

create or replace function public.audit_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.audit_logs (user_id, owner_id, action, entity, entity_id, metadata)
    values (auth.uid(), new.owner_id, 'order_created', 'order', new.id,
            jsonb_build_object('number', new.order_number, 'total', new.total_price, 'online', new.catalog_item_id is not null and auth.uid() is distinct from new.owner_id));
  elsif tg_op = 'UPDATE' then
    if new.status is distinct from old.status then
      insert into public.audit_logs (user_id, owner_id, action, entity, entity_id, metadata)
      values (auth.uid(), new.owner_id, 'order_status', 'order', new.id,
              jsonb_build_object('number', new.order_number, 'from', old.status, 'to', new.status));
    end if;
    if new.total_price is distinct from old.total_price then
      insert into public.audit_logs (user_id, owner_id, action, entity, entity_id, metadata)
      values (auth.uid(), new.owner_id, 'order_price', 'order', new.id,
              jsonb_build_object('number', new.order_number, 'from', old.total_price, 'to', new.total_price));
    end if;
  else
    if exists (select 1 from public.profiles where id = old.owner_id) then
      insert into public.audit_logs (user_id, owner_id, action, entity, entity_id, metadata)
      values (auth.uid(), old.owner_id, 'order_deleted', 'order', old.id,
              jsonb_build_object('number', old.order_number, 'total', old.total_price));
    end if;
  end if;
  return null;
end;
$$;
drop trigger if exists trg_audit_order on public.orders;
create trigger trg_audit_order after insert or update or delete on public.orders
for each row execute function public.audit_order();

create or replace function public.audit_payment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_invoice record;
begin
  select owner_id, invoice_number into v_invoice from public.invoices
  where id = coalesce(new.invoice_id, old.invoice_id);
  if found then
    insert into public.audit_logs (user_id, owner_id, action, entity, entity_id, metadata)
    values (auth.uid(), v_invoice.owner_id,
            case when tg_op = 'INSERT' then 'payment_added' else 'payment_deleted' end,
            'payment', coalesce(new.id, old.id),
            jsonb_build_object('number', v_invoice.invoice_number, 'amount', coalesce(new.amount, old.amount),
                               'method', coalesce(new.payment_method, old.payment_method)));
  end if;
  return null;
end;
$$;
drop trigger if exists trg_audit_payment on public.payments;
create trigger trg_audit_payment after insert or delete on public.payments
for each row execute function public.audit_payment();


-- -------------------------------------------------------------
-- 8. STATISTIQUES CALCULÉES PAR LA BASE
--    (l'API limite chaque réponse à 1000 lignes : les totaux calculés dans
--    le navigateur devenaient faux au-delà).
-- -------------------------------------------------------------
create or replace function public.workspace_stats()
returns table (
  open_orders bigint, late_orders bigint, due_soon bigint, ready_orders bigint,
  invoiced_month numeric, cashed_month numeric, unpaid_count bigint, unpaid_amount numeric,
  clients_count bigint, measurements_count bigint, orders_count bigint, catalog_count bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    (select count(*) from public.orders where owner_id = auth.uid() and status in ('pending', 'in_progress', 'ready')),
    (select count(*) from public.orders where owner_id = auth.uid() and status in ('pending', 'in_progress', 'ready') and due_date < current_date),
    (select count(*) from public.orders where owner_id = auth.uid() and status in ('pending', 'in_progress', 'ready') and due_date between current_date and current_date + 3),
    (select count(*) from public.orders where owner_id = auth.uid() and status = 'ready'),
    (select coalesce(sum(i.amount_total), 0) from public.invoices i join public.orders o on o.id = i.order_id
      where i.owner_id = auth.uid() and o.status <> 'cancelled' and i.issued_at >= date_trunc('month', now())),
    (select coalesce(sum(p.amount), 0) from public.payments p join public.invoices i on i.id = p.invoice_id
      where i.owner_id = auth.uid() and p.paid_at >= date_trunc('month', now())),
    (select count(*) from public.invoices i join public.orders o on o.id = i.order_id
      where i.owner_id = auth.uid() and o.status <> 'cancelled' and i.status <> 'paid'),
    (select coalesce(sum(i.amount_total - i.amount_paid), 0) from public.invoices i join public.orders o on o.id = i.order_id
      where i.owner_id = auth.uid() and o.status <> 'cancelled' and i.status <> 'paid'),
    (select count(*) from public.clients where owner_id = auth.uid()),
    (select count(*) from public.measurements m join public.clients c on c.id = m.client_id where c.owner_id = auth.uid()),
    (select count(*) from public.orders where owner_id = auth.uid()),
    (select count(*) from public.catalog_items where owner_id = auth.uid());
$$;

create or replace function public.monthly_revenue(p_months integer default 6)
returns table (month date, invoiced numeric, cashed numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with months as (
    select (date_trunc('month', now()) - make_interval(months => g))::date as m
    from generate_series(0, least(greatest(p_months, 1), 24) - 1) g
  )
  select months.m,
    (select coalesce(sum(i.amount_total), 0) from public.invoices i join public.orders o on o.id = i.order_id
      where i.owner_id = auth.uid() and o.status <> 'cancelled'
        and i.issued_at >= months.m and i.issued_at < months.m + interval '1 month'),
    (select coalesce(sum(p.amount), 0) from public.payments p join public.invoices i on i.id = p.invoice_id
      where i.owner_id = auth.uid()
        and p.paid_at >= months.m and p.paid_at < months.m + interval '1 month')
  from months
  order by months.m;
$$;


-- -------------------------------------------------------------
-- 9. STOCKAGE : envoi de photos réservé aux ateliers actifs
-- -------------------------------------------------------------
drop policy if exists "catalog_photos_owner_insert" on storage.objects;
create policy "catalog_photos_owner_insert" on storage.objects for insert
with check (
  bucket_id = 'catalog-photos'
  and (storage.foldername(name))[1] = auth.uid()::text
  and public.workspace_active()
);


-- -------------------------------------------------------------
-- 10. DROITS D'EXÉCUTION : liste blanche stricte
--     À laisser EN DERNIER : s'applique à toutes les fonctions ci-dessus.
-- -------------------------------------------------------------
do $$
declare
  f record;
  v_allowed text[] := array[
    -- utilisées par les politiques RLS, colonnes calculées et déclencheurs « invoker »
    'is_platform_owner', 'is_admin', 'current_user_role', 'can_write_operations', 'can_write_billing',
    'owns_client', 'owns_order', 'owns_invoice', 'has_active_access', 'workspace_active',
    'order_has_payments', 'normalize_phone', 'plan_price',
    'is_my_client_record', 'is_my_order', 'is_my_invoice', 'can_order_remotely',
    -- appelées par l'application
    'my_subscription', 'activate_couturier_role', 'activate_client_role', 'relink_client_by_phone',
    'my_pending_link_count', 'pending_link_requests', 'approve_client_link', 'reject_client_link',
    'generate_client_invite', 'claim_client_invite', 'public_establishments', 'my_client_records',
    'create_order_with_payment', 'workspace_stats', 'monthly_revenue',
    -- administration (vérifient elles-mêmes is_platform_owner)
    'approve_payment_request', 'reject_payment_request', 'admin_grant_subscription', 'admin_accounts'
  ];
begin
  for f in
    select p.oid::regprocedure as signature, p.proname, p.prokind
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') -- pas les extensions
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.signature);
    if f.proname = any(v_allowed) then
      execute format('grant execute on function %s to authenticated', f.signature);
    end if;
  end loop;
end $$;

-- Les prochaines fonctions ne seront plus exposées automatiquement : il faudra
-- leur accorder explicitement « grant execute ... to authenticated ».
alter default privileges in schema public revoke execute on functions from anon, authenticated;

-- Un visiteur non connecté n'a besoin d'aucune table.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
revoke truncate, references, trigger on all tables in schema public from authenticated;

-- Recharge le cache de l'API.
notify pgrst, 'reload schema';
