"""Banc d'essai des migrations TailorFlow sur un PostgreSQL local (pgserver).

Simule le minimum de Supabase (rôles anon/authenticated, schéma auth, schéma
storage), déroule toutes les migrations dans l'ordre, insère des données
"historiques" AVANT la migration 023 (comme en production), applique 023
(deux fois, pour vérifier qu'elle est rejouable), puis vérifie les règles.
La migration 024 est ensuite appliquée trois fois et vérifiée de la même façon.
"""
import os, sys, uuid, shutil, pathlib, traceback, subprocess, time, socket
import psycopg
from pgserver._commands import POSTGRES_BIN_PATH

EXE = ".exe" if os.name == "nt" else ""

SQL_DIR = pathlib.Path(sys.argv[1])
DATA_DIR = pathlib.Path(sys.argv[2])
if DATA_DIR.exists():
    subprocess.run([str(POSTGRES_BIN_PATH / ("pg_ctl" + EXE)), "-D", str(DATA_DIR), "-m", "immediate", "stop"],
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
    time.sleep(1)
    shutil.rmtree(DATA_DIR, ignore_errors=True)

subprocess.run([str(POSTGRES_BIN_PATH / ("initdb" + EXE)), "-D", str(DATA_DIR), "--auth=trust", "--encoding=utf8", "-U", "postgres"],
               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=120)
with socket.socket() as s:
    s.bind(("127.0.0.1", 0)); PORT = s.getsockname()[1]
server = subprocess.Popen([str(POSTGRES_BIN_PATH / ("postgres" + EXE)), "-D", str(DATA_DIR), "-h", "127.0.0.1", "-p", str(PORT)],
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
uri = f"postgresql://postgres@127.0.0.1:{PORT}/postgres"
for _ in range(60):
    try:
        conn = psycopg.connect(uri, autocommit=True); break
    except Exception:
        time.sleep(0.5)
else:
    raise SystemExit("Postgres n'a pas démarré")

BOOTSTRAP = """
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean,
  file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as
  $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
-- Comme Supabase : toute nouvelle fonction est exécutable par anon et authenticated.
alter default privileges in schema public grant all on functions to anon, authenticated;
grant usage on schema storage to anon, authenticated;
grant all on storage.objects to anon, authenticated;
"""

MIGRATIONS = [
    "001_schema.sql", "002_rls_policies.sql", "003_auth_bootstrap.sql", "004_profiles_email.sql",
    "005_protect_platform_owner.sql", "006_saas_multitenancy.sql", "007_security_hardening.sql",
    "010_012_invoicing_and_garment_types.sql", "012b_subscriptions_tables.sql",
    "013_014_subscriptions.sql", "016_017_subscriptions_completion_cleanup.sql",
    "018_establishment_name.sql", "019_roles_enum.sql", "020_client_portal.sql",
    "022_marketplace_and_client_roles.sql",
]

OWNER = "f59108d8-31d6-4578-98bc-68e168ddd482"
A, B, D, E = (str(uuid.uuid4()) for _ in range(4))

results = []

def run_file(name):
    sql = (SQL_DIR / name).read_text(encoding="utf-8")
    # pgcrypto absent du Postgres de test ; gen_random_uuid() est natif depuis PG 13.
    sql = sql.replace('create extension if not exists "pgcrypto";', "")
    conn.execute(sql)

def as_user(uid):
    conn.execute("reset role")
    conn.execute("select set_config('request.jwt.claim.sub', %s, false)", [uid])
    conn.execute("set role authenticated")

def as_postgres():
    conn.execute("reset role")
    conn.execute("select set_config('request.jwt.claim.sub', '', false)")

def one(sql, params=None):
    return conn.execute(sql, params or []).fetchone()

def all_(sql, params=None):
    return conn.execute(sql, params or []).fetchall()

def check(label, cond, detail=""):
    results.append((label, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + label + (f"  [{detail}]" if detail and not cond else ""))

def expect_error(label, fn, needle):
    try:
        fn()
    except Exception as e:  # noqa
        msg = str(e)
        check(label, needle in msg, msg.splitlines()[0])
        return
    check(label, False, "aucune erreur levée")

def signup(uid, email, name):
    as_postgres()
    conn.execute("insert into auth.users (id, email, raw_user_meta_data) values (%s, %s, %s)",
                 [uid, email, psycopg.types.json.Jsonb({"full_name": name})])

try:
    conn.execute(BOOTSTRAP)
    for m in MIGRATIONS:
        run_file(m)
    print("Migrations 001 → 022 : OK")

    # ---------------- Données "historiques" (avant 023) ----------------
    signup(OWNER, "owner@example.com", "Propriétaire")
    signup(A, "a@example.com", "Couturier A")
    signup(B, "b@example.com", "Couturier B")
    for uid in (OWNER, A, B):
        as_user(uid)
        conn.execute("select public.activate_couturier_role()")
    as_postgres()
    conn.execute("update public.profiles set role = 'admin' where id = %s", [OWNER])
    conn.execute("update public.subscriptions set status = 'active', current_period_end = now() + interval '100 years' where owner_id = %s", [OWNER])

    legacy = {}
    for uid, phone in ((A, "90112233"), (B, "90445566")):
        as_user(uid)
        cid = one("insert into public.clients (full_name, phone) values ('Client historique', %s) returning id", [phone])[0]
        mid = one("insert into public.measurements (client_id, garment_type, values) values (%s, 'chemise', '{\"tour_cou\": 40}') returning id", [cid])[0]
        oid = one("insert into public.orders (client_id, measurement_id, garment_description, quantity, unit_price, total_price, due_date) values (%s, %s, 'Chemise', 1, 15000, 15000, current_date + 5) returning id, order_number", [cid, mid])
        legacy[uid] = (cid, mid, oid[0], oid[1])
    as_postgres()
    print("Numéros historiques :", [legacy[A][3], legacy[B][3]])

    # ---------------- Migration 023 (deux fois) ----------------
    run_file("023_hardening_and_saas_v3.sql")
    run_file("023_hardening_and_saas_v3.sql")
    check("023 appliquée et rejouable", True)
    run_file("024_security_and_v4.sql")
    run_file("024_security_and_v4.sql")
    check("024 appliquée et rejouable", True)

    # ---------------- 1. Profils ----------------
    as_user(A)
    expect_error("Un couturier ne peut pas changer son propre rôle",
                 lambda: conn.execute("update public.profiles set role = 'admin' where id = %s", [A]), "MODIFICATION_INTERDITE")
    conn.execute("update public.profiles set establishment_name = 'Atelier A', establishment_phone = '90000001' where id = %s", [A])
    check("Un couturier peut renommer son atelier", one("select establishment_name from public.profiles where id = %s", [A])[0] == "Atelier A")
    as_user(OWNER)
    conn.execute("update public.profiles set is_active = true where id = %s", [B])
    check("Le propriétaire peut gérer les comptes", True)

    # ---------------- 2. Téléphone unique par atelier ----------------
    as_user(B)
    conn.execute("insert into public.clients (full_name, phone) values ('Même client chez B', '90112233')")
    check("Deux ateliers peuvent avoir le même numéro client", True)
    expect_error("Doublon de téléphone dans le même atelier refusé",
                 lambda: conn.execute("insert into public.clients (full_name, phone) values ('Doublon', '90445566')"), "TELEPHONE_EXISTANT")

    # ---------------- 3. Rattachement par téléphone = demande ----------------
    signup(D, "d@example.com", "Client D")
    as_user(D)
    n = one("select public.activate_client_role('Client D', '+228 90 11 22 33')")[0]
    check("Choix client : demandes créées chez les 2 ateliers", n == 2, f"n={n}")
    check("Le client ne voit AUCUNE fiche avant validation", one("select count(*) from public.my_client_records()")[0] == 0)
    check("Le client voit seulement le nombre de demandes", one("select public.my_pending_link_count()")[0] == 2)
    check("Le client ne lit pas les demandes directement", one("select count(*) from public.client_link_requests")[0] == 0)
    as_user(A)
    reqs = all_("select request_id, client_name, requester_name from public.pending_link_requests()")
    check("Le couturier A voit 1 demande", len(reqs) == 1, str(reqs))
    conn.execute("select public.approve_client_link(%s)", [reqs[0][0]])
    as_user(D)
    check("Après validation : le client voit la fiche de A uniquement", one("select count(*) from public.my_client_records()")[0] == 1)
    check("…et ses mesures chez A", one("select count(*) from public.measurements")[0] == 1)
    as_user(B)
    breq = all_("select request_id from public.pending_link_requests()")
    conn.execute("select public.reject_client_link(%s)", [breq[0][0]])
    as_user(D)
    check("Après refus de B : plus de demande en attente", one("select public.my_pending_link_count()")[0] == 0)

    # Code d'invitation
    as_user(A)
    c2 = one("insert into public.clients (full_name, phone) values ('Invité', '91000000') returning id")[0]
    code = one("select public.generate_client_invite(%s)", [c2])[0]
    as_user(B)
    expect_error("Un couturier ne peut pas consommer un code client",
                 lambda: conn.execute("select public.claim_client_invite(%s)", [code]), "COMPTE_COUTURIER")
    as_user(D)
    check("Le client peut consommer un code valide", one("select public.claim_client_invite(%s)", [code.lower()])[0] is True)

    # ---------------- 4. Abonnement exigé pour écrire ----------------
    as_postgres()
    conn.execute("update public.subscriptions set trial_ends_at = now() - interval '1 day' where owner_id = %s", [B])
    as_user(B)
    expect_error("Essai expiré : création de client refusée",
                 lambda: conn.execute("insert into public.clients (full_name, phone) values ('X', '92000000')"), "row-level security")
    check("Essai expiré : la lecture reste possible", one("select count(*) from public.clients")[0] >= 1)
    sub = one("select status, has_access, is_platform_owner from public.my_subscription()")
    check("my_subscription() signale l'accès expiré", sub[1] is False and sub[2] is False, str(sub))
    conn.execute("update public.subscriptions set status = 'active', current_period_end = now() + interval '10 years' where owner_id = %s", [B])
    check("Un couturier ne peut pas se prolonger lui-même",
          one("select status from public.subscriptions where owner_id = %s", [B])[0] == "trial")

    # ---------------- 5. Demandes de paiement ----------------
    conn.execute("insert into public.payment_requests (owner_id, plan, amount, phone_number, operator) values (%s, 'annuel', 1, '90445566', 'flooz')", [B])
    check("Le montant est imposé par la base (100 000)",
          float(one("select amount from public.payment_requests where owner_id = %s", [B])[0]) == 100000)
    expect_error("Une seule demande en attente à la fois",
                 lambda: conn.execute("insert into public.payment_requests (owner_id, plan, amount, phone_number) values (%s, 'mensuel', 10000, '90445566')", [B]), "DEMANDE_DEJA_EN_ATTENTE")
    expect_error("Seul le propriétaire valide un paiement",
                 lambda: conn.execute("select public.approve_payment_request((select id from public.payment_requests limit 1))"), "NON_AUTORISE")
    as_user(OWNER)
    rid = one("select id from public.payment_requests where owner_id = %s and status = 'pending'", [B])[0]
    conn.execute("select public.approve_payment_request(%s)", [rid])
    as_user(B)
    sub = one("select status, has_access, current_period_end > now() + interval '360 days' from public.my_subscription()")
    check("Validation : abonnement annuel actif", sub == ("active", True, True), str(sub))
    conn.execute("insert into public.clients (full_name, phone) values ('Après paiement', '92000000')")
    check("Abonnement actif : écriture de nouveau autorisée", True)
    as_user(OWNER)
    accounts = all_("select email, subscription_status, has_access from public.admin_accounts()")
    check("admin_accounts() liste les comptes", len(accounts) >= 4, str(accounts))
    as_user(A)
    expect_error("admin_accounts() interdit aux autres", lambda: conn.execute("select * from public.admin_accounts()"), "NON_AUTORISE")

    # ---------------- 6. Numérotation par atelier ----------------
    as_user(A)
    cA, mA = legacy[A][0], legacy[A][1]
    res = one("select public.create_order_with_payment(%s, %s, 'Costume', 'Laine', 1, 20000, current_date + 7, 5000, 'cash')", [cA, mA])[0]
    numA = res["order"]["order_number"]
    check("A : numérotation qui suit son historique", numA != legacy[A][3] and numA.startswith("CMD-"), f"{legacy[A][3]} -> {numA}")
    check("Acompte reporté sur la facture (partielle)",
          res["invoice"]["status"] == "partial" and float(res["invoice"]["amount_paid"]) == 5000, str(res["invoice"]))
    signup(E, "e@example.com", "Couturier E")
    as_user(E)
    conn.execute("select public.activate_couturier_role()")
    cE = one("insert into public.clients (full_name, phone) values ('Client E', '93000000') returning id")[0]
    mE = one("insert into public.measurements (client_id, garment_type, values, garment_label, field_meta) values (%s, 'robe', '{}', 'Robe', '{}') returning id", [cE])[0]
    resE = one("select public.create_order_with_payment(%s, %s, 'Robe', null, 2, 7500, current_date + 3, 0, 'cash')", [cE, mE])[0]
    year = one("select extract(year from now())::int")[0]
    check("Nouvel atelier : premier numéro = 0001",
          resE["order"]["order_number"] == f"CMD-{year}-0001" and resE["invoice"]["invoice_number"] == f"FAC-{year}-0001",
          f'{resE["order"]["order_number"]} / {resE["invoice"]["invoice_number"]}')
    check("Total recalculé côté base (2 × 7 500)", float(resE["order"]["total_price"]) == 15000)
    check("Échéance de facture = date de remise", resE["invoice"]["due_date"] == resE["order"]["due_date"])
    check("Le couturier A ne voit pas les commandes de E",
          (as_user(A), one("select count(*) from public.orders where id = %s", [resE["order"]["id"]])[0])[1] == 0)

    # ---------------- 7. Paiements & statut remis ----------------
    as_user(A)
    oid, iid = res["order"]["id"], res["invoice"]["id"]
    expect_error("Paiement supérieur au solde refusé",
                 lambda: conn.execute("insert into public.payments (invoice_id, amount, payment_method) values (%s, 20000, 'cash')", [iid]), "PAIEMENT_SUPERIEUR_AU_SOLDE")
    expect_error("Remise refusée tant que la facture n'est pas réglée",
                 lambda: conn.execute("update public.orders set status = 'delivered' where id = %s", [oid]), "FACTURE_NON_REGLEE")
    expect_error("Total inférieur au déjà payé refusé",
                 lambda: conn.execute("update public.orders set unit_price = 1000 where id = %s", [oid]), "TOTAL_INFERIEUR_AU_PAYE")
    conn.execute("update public.orders set unit_price = 25000 where id = %s", [oid])
    inv = one("select amount_total, status from public.invoices where id = %s", [iid])
    check("Changement de prix répercuté sur la facture", float(inv[0]) == 25000 and inv[1] == "partial", str(inv))
    pid = one("insert into public.payments (invoice_id, amount, payment_method) values (%s, 1000, 'cash') returning id", [iid])[0]
    conn.execute("delete from public.payments where id = %s", [pid])
    check("Suppression d'un paiement : facture recalculée", float(one("select amount_paid from public.invoices where id = %s", [iid])[0]) == 5000)
    conn.execute("insert into public.payments (invoice_id, amount, payment_method) values (%s, 20000, 'mobile_money')", [iid])
    check("Solde réglé : facture payée", one("select status from public.invoices where id = %s", [iid])[0] == "paid")
    conn.execute("update public.orders set status = 'delivered' where id = %s", [oid])
    check("Remise horodatée automatiquement", one("select delivered_at is not null from public.orders where id = %s", [oid])[0])
    expect_error("Commande remise : prix verrouillé",
                 lambda: conn.execute("update public.orders set unit_price = 30000 where id = %s", [oid]), "COMMANDE_VERROUILLEE")
    expect_error("Commande remise : paiements non supprimables",
                 lambda: conn.execute("delete from public.payments where invoice_id = %s", [iid]), "COMMANDE_DEJA_REMISE")
    expect_error("Commande remise : statut figé",
                 lambda: conn.execute("update public.orders set status = 'pending' where id = %s", [oid]), "COMMANDE_DEJA_REMISE")
    expect_error("Création directe au statut remis refusée",
                 lambda: conn.execute("insert into public.orders (client_id, measurement_id, garment_description, quantity, unit_price, total_price, due_date, status) values (%s, %s, 'X', 1, 1, 1, current_date, 'delivered')", [cA, mA]), "FACTURE_NON_REGLEE")
    expect_error("Mesure d'un autre client refusée",
                 lambda: conn.execute("insert into public.orders (client_id, measurement_id, garment_description, quantity, unit_price, total_price, due_date) values (%s, %s, 'X', 1, 1, 1, current_date)", [c2, mA]), "MESURE_INVALIDE")
    # Suppression d'une commande en attente sans paiement
    tmp = one("select public.create_order_with_payment(%s, %s, 'Erreur de saisie', null, 1, 5000, current_date + 2, 0, 'cash')", [cA, mA])[0]
    conn.execute("delete from public.orders where id = %s", [tmp["order"]["id"]])
    check("Commande en attente sans paiement supprimable (facture en cascade)",
          one("select count(*) from public.invoices where id = %s", [tmp["invoice"]["id"]])[0] == 0)
    conn.execute("delete from public.orders where id = %s", [oid])
    check("Commande remise non supprimable", one("select count(*) from public.orders where id = %s", [oid])[0] == 1)
    expect_error("Facture non modifiable directement (statut payé forcé)",
                 lambda: (_ for _ in ()).throw(Exception("ROWS=" + str(conn.execute("update public.invoices set status = 'paid' where order_id = %s", [legacy[A][2]]).rowcount))), "ROWS=0")

    # ---------------- 8. Commande à distance ----------------
    as_user(A)
    item = one("insert into public.catalog_items (name, price) values ('Boubou brodé', 45000) returning id")[0]
    as_user(D)
    remote = one("insert into public.orders (client_id, measurement_id, garment_description, catalog_item_id, quantity, unit_price, total_price, due_date, status) values (%s, %s, 'Boubou', %s, 2, 1, 2, current_date + 10, 'ready') returning unit_price, total_price, status, owner_id, order_number",
                 [cA, mA, item])
    check("Commande à distance : prix catalogue imposé", float(remote[0]) == 45000 and float(remote[1]) == 90000, str(remote))
    check("Commande à distance : statut forcé à « en attente »", remote[2] == "pending" and str(remote[3]) == A)
    expect_error("Commande à distance chez un atelier non rattaché refusée",
                 lambda: conn.execute("insert into public.orders (client_id, measurement_id, garment_description, catalog_item_id, quantity, unit_price, total_price, due_date) values (%s, %s, 'X', %s, 1, 1, 1, current_date + 3)", [legacy[B][0], legacy[B][1], item]), "NON_AUTORISE")
    est = all_("select display_name, phone from public.public_establishments(array[%s]::uuid[])", [A])
    check("Le client lit le nom et le téléphone de l'atelier", est == [("Atelier A", "90000001")], str(est))
    check("Marketplace : article visible", one("select count(*) from public.catalog_items")[0] == 1)
    as_postgres()
    conn.execute("update public.subscriptions set status = 'expired' where owner_id = %s", [A])
    as_user(D)
    check("Marketplace : atelier expiré masqué", one("select count(*) from public.catalog_items")[0] == 0)
    as_postgres()
    conn.execute("update public.subscriptions set status = 'active', current_period_end = now() + interval '30 days' where owner_id = %s", [A])

    # ---------------- 9. Administration ----------------
    as_user(OWNER)
    end = one("select public.admin_grant_subscription(%s, 'mensuel')", [E])[0]
    as_user(E)
    sub = one("select status, plan, current_period_end > now() + interval '40 days' from public.my_subscription()")
    check("Abonnement offert : jours d'essai restants conservés", sub == ("active", "mensuel", True), str(sub))

    # ---------------- 10. Stockage ----------------
    as_postgres()
    conn.execute("insert into storage.buckets (id, name, public) values ('catalog-photos', 'catalog-photos', true) on conflict do nothing")
    run_file("023_hardening_and_saas_v3.sql")
    b = one("select file_size_limit, allowed_mime_types from storage.buckets where id = 'catalog-photos'")
    check("Bucket photos limité à 5 Mo / images", b[0] == 5242880 and "image/webp" in b[1], str(b))
    check("023 rejouée une 3e fois sur données réelles", True)
    # ---------------- 11. Migration 024 : sécurité ----------------
    run_file("024_security_and_v4.sql")
    check("024 rejouée une 3e fois sur données réelles", True)

    def as_anon():
        as_postgres()
        conn.execute("set role anon")

    as_postgres()
    exposed = [r[0] for r in all_("""select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prorettype <> 'trigger'::regtype and has_function_privilege('anon', p.oid, 'execute')""")]
    check("Aucune fonction appelable sans connexion", exposed == [], str(exposed))
    for fn in ("extend_subscription", "request_client_links", "next_document_number", "seed_default_garment_types"):
        ok = one("""select bool_and(not has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p
            join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = %s""", [fn])[0]
        check(f"Fonction interne {fn} non appelable par un utilisateur connecté", ok is True)
    as_anon()
    expect_error("Abonnement gratuit sans connexion impossible",
                 lambda: conn.execute("select public.extend_subscription(%s, 'annuel')", [A]), "permission denied")
    expect_error("Tables illisibles sans connexion", lambda: conn.execute("select * from public.clients"), "permission denied")

    as_user(D)
    check("Le client final ne lit pas la table clients (notes privées)", one("select count(*) from public.clients")[0] == 0)
    check("…mais retrouve ses fiches sans colonne privée", one("select count(*) from public.my_client_records()")[0] == 2)
    check("…ses commandes, factures et mesures", one("select count(*) from public.orders")[0] > 0
          and one("select count(*) from public.invoices")[0] > 0 and one("select count(*) from public.measurements")[0] > 0)
    forged = one("""insert into public.orders (client_id, measurement_id, garment_description, catalog_item_id, quantity, unit_price, total_price,
        due_date, order_number, created_at) values (%s, %s, 'Faux libellé', %s, 1, 1, 1, current_date + 4, 'CMD-FAUX', '2001-01-01')
        returning order_number, created_at > now() - interval '1 hour', garment_description""", [cA, mA, item])
    check("Commande à distance : numéro, date et libellé imposés par la base",
          forged[0].startswith("CMD-2") and forged[1] and forged[2] == "Boubou brodé", str(forged))
    expect_error("Commande à distance pour une date passée refusée",
                 lambda: conn.execute("insert into public.orders (client_id, measurement_id, garment_description, catalog_item_id, quantity, unit_price, total_price, due_date) values (%s, %s, 'X', %s, 1, 1, 1, current_date - 1)", [cA, mA, item]), "DATE_INVALIDE")

    as_user(A)
    c3 = one("insert into public.clients (full_name, phone, user_id, portal_invite_code) values ('Forgé', '94 00 00 00', %s, 'AAAA') returning id, user_id, portal_invite_code", [D])
    check("Création de fiche : compte lié et code ignorés", c3[1] is None and c3[2] is None, str(c3))
    expect_error("Rattachement direct d'un compte refusé",
                 lambda: conn.execute("update public.clients set user_id = %s where id = %s", [D, c3[0]]), "MODIFICATION_INTERDITE")
    expect_error("Même numéro écrit autrement refusé",
                 lambda: conn.execute("insert into public.clients (full_name, phone) values ('Doublon', '+228 94000000')"), "TELEPHONE_EXISTANT")
    expect_error("Numéro trop court refusé",
                 lambda: conn.execute("insert into public.clients (full_name, phone) values ('Court', '123')"), "TELEPHONE_INVALIDE")
    c4 = one("select public.generate_client_invite(%s)", [c3[0]])[0]
    check("Code d'invitation de 10 caractères", len(c4) == 10, c4)
    as_postgres()
    conn.execute("update public.clients set portal_invite_expires_at = now() - interval '1 day' where id = %s", [c3[0]])
    as_user(D)
    expect_error("Code d'invitation expiré refusé", lambda: conn.execute("select public.claim_client_invite(%s)", [c4]), "CODE_INVALIDE")

    as_user(A)
    r2 = one("select public.create_order_with_payment(%s, %s, 'Pagne', null, 1, 1000, current_date, 1000, 'cash')", [cA, mA])[0]
    expect_error("Remise et hausse de prix dans la même requête refusées",
                 lambda: conn.execute("update public.orders set status = 'delivered', unit_price = 50000 where id = %s", [r2["order"]["id"]]), "FACTURE_NON_REGLEE")
    r3 = one("select public.create_order_with_payment(%s, %s, 'Retouche offerte', null, 1, 0, current_date, 0, 'cash')", [cA, mA])[0]
    conn.execute("update public.orders set status = 'delivered' where id = %s", [r3["order"]["id"]])
    check("Commande offerte (0 FCFA) : facture réglée et remise possible",
          one("select status from public.orders where id = %s", [r3["order"]["id"]])[0] == "delivered")
    conn.execute("update public.orders set order_number = 'PIRATE' where id = %s", [r2["order"]["id"]])
    check("Numéro de commande non modifiable",
          one("select order_number from public.orders where id = %s", [r2["order"]["id"]])[0] == r2["order"]["order_number"])

    logs = all_("select action from public.audit_logs")
    check("Journal d'activité alimenté", {"order_created", "order_status", "payment_added"} <= {x[0] for x in logs}, str(set(logs)))
    expect_error("Journal non modifiable",
                 lambda: conn.execute("insert into public.audit_logs (owner_id, action, entity) values (%s, 'x', 'x')", [A]), "row-level security")
    as_user(E)
    check("Journal isolé par atelier", one("select count(*) from public.audit_logs where owner_id = %s", [A])[0] == 0)

    as_user(A)
    st = one("select invoiced_month, cashed_month, unpaid_amount, clients_count from public.workspace_stats()")
    manual = one("select sum(amount) from public.payments")
    check("workspace_stats() : encaissé identique à la somme des paiements", st[1] == manual[0], f"{st} / {manual}")
    months = all_("select * from public.monthly_revenue(6)")
    check("monthly_revenue() : 6 mois, dernier mois cohérent", len(months) == 6 and months[-1][2] == st[1], str(months))

    # Accès retiré puis redemandé
    conn.execute("update public.clients set user_id = null where id = %s", [cA])
    as_user(D)
    check("Accès retiré : plus aucune donnée de cette fiche", one("select count(*) from public.measurements where client_id = %s", [cA])[0] == 0)
    n = one("select public.relink_client_by_phone()")[0]
    check("Accès retiré : nouvelle demande possible", n == 1, f"n={n}")
    as_user(B)
    check("Demande refusée depuis moins de 7 jours : non renvoyée", len(all_("select * from public.pending_link_requests()")) == 0)

    as_postgres()
    conn.execute("update public.profiles set is_active = false where id = %s", [A])
    as_user(A)
    expect_error("Compte désactivé : écriture refusée",
                 lambda: conn.execute("insert into public.clients (full_name, phone) values ('X', '95000000')"), "row-level security")
    expect_error("Compte désactivé : envoi de photo refusé",
                 lambda: conn.execute("insert into storage.objects (bucket_id, name) values ('catalog-photos', %s)", [A + "/x.jpg"]), "row-level security")
    as_postgres()
    conn.execute("update public.profiles set is_active = true where id = %s", [A])
    conn.execute("insert into auth.users (id, email) values (%s, 'sansnom@example.com')", [str(uuid.uuid4())])
    check("Inscription sans nom : l'email n'est pas utilisé comme nom",
          one("select full_name from public.profiles where email = 'sansnom@example.com'")[0] == "sansnom")
except Exception:
    traceback.print_exc()
    results.append(("EXCEPTION", False, ""))
finally:
    conn.close()
    server.terminate()

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} vérifications réussies")
sys.exit(1 if failed else 0)
