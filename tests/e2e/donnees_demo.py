"""Données de démonstration ENTIÈREMENT FICTIVES (noms, numéros et montants inventés).

Utilisées par le serveur de test local, les captures et la vidéo. Le mot de passe
de tous les comptes de démonstration est la constante MOT_DE_PASSE ci-dessous :
il n'existe que dans la base de test locale.
"""
import json
import pathlib
import uuid

MOT_DE_PASSE = "demo-locale-2026"
OWNER_ID = "f59108d8-31d6-4578-98bc-68e168ddd482"
COUTURIER = "akossiwa@exemple.test"
CLIENT = "komlan@exemple.test"
PROPRIETAIRE = "proprietaire@exemple.test"
PHOTOS = pathlib.Path(__file__).parent / "photos_demo"


def load(srv):
    db = srv.db
    adm = db.admin

    def account(email, name, uid=None):
        uid = uid or str(uuid.uuid4())
        adm.execute("insert into auth.users (id, email, password, raw_user_meta_data) values (%s, %s, %s, %s)",
                    [uid, email, MOT_DE_PASSE, json.dumps({"full_name": name})])
        return uid

    def tailor(email, name, atelier, phone, address, uid=None):
        u = account(email, name, uid)
        db.sql_as(u, "select public.activate_couturier_role()")
        adm.execute("update public.profiles set establishment_name=%s, establishment_phone=%s, establishment_address=%s where id=%s",
                    [atelier, phone, address, u])
        return u

    owner = tailor(PROPRIETAIRE, "Équipe TailorFlow", "TailorFlow", "90 00 00 00", "Lomé", OWNER_ID)
    adm.execute("update public.profiles set role='admin' where id=%s", [owner])
    adm.execute("update public.subscriptions set status='active', plan='annuel', current_period_end=now()+interval '50 years' where owner_id=%s", [owner])

    ak = tailor(COUTURIER, "Akossiwa Mensah", "Akoss Couture", "90 00 10 20", "Bè-Kpota, Lomé")
    adm.execute("update public.subscriptions set status='active', plan='mensuel', current_period_end=now()+interval '24 days' where owner_id=%s", [ak])
    keta = tailor("atelier.keta@exemple.test", "Yao Kéta", "Maison Kéta", "91 00 30 40", "Adidogomé, Lomé")
    afi = tailor("afi@exemple.test", "Afi Dogbé", "Afi Style", "92 00 50 60", "Kpalimé")
    adm.execute("update public.subscriptions set trial_ends_at=now()+interval '3 days' where owner_id=%s", [afi])
    adm.execute("update public.profiles set created_at=now()-interval '11 days' where id=%s", [afi])

    types = {k: (label, fields) for k, label, fields in adm.execute(
        "select key, label, fields from public.garment_types where owner_id=%s", [ak]).fetchall()}
    sizes = {"tour_cou": 39, "tour_poitrine": 98, "tour_taille": 84, "tour_bassin": 102, "largeur_epaule": 45, "longueur_manche": 62,
             "longueur_veste": 74, "longueur_pantalon": 104, "tour_poignet": 18, "longueur_chemise": 76, "longueur_robe": 118,
             "tour_bras": 31, "tour_cuisse": 58, "tour_genou": 42, "longueur_jambe": 103, "tour_bas_jambe": 38}

    def client(name, phone, address, notes=None, owner_id=ak):
        return db.sql_as(owner_id, "insert into public.clients (full_name, phone, address, notes) values (%s,%s,%s,%s) returning id",
                         [name, phone, address, notes])[0][0]

    def measure(cid, key, delta=0, owner_id=ak):
        label, fields = types[key]
        values = {f["key"]: sizes.get(f["key"], 50) + delta for f in fields}
        meta = {f["key"]: {"label": f["label"], "unit": f["unit"]} for f in fields}
        return db.sql_as(owner_id, """insert into public.measurements (client_id, garment_type, garment_label, field_meta, values)
            values (%s,%s,%s,%s::jsonb,%s::jsonb) returning id""", [cid, key, label, json.dumps(meta), json.dumps(values)])[0][0]

    def order(cid, mid, desc, fabric, qty, price, due, paid, method="cash", age=0, status="pending", owner_id=ak):
        res = db.sql_as(owner_id, "select public.create_order_with_payment(%s,%s,%s,%s,%s,%s,current_date + %s,%s,%s)",
                        [cid, mid, desc, fabric, qty, price, due, paid, method])[0][0]
        oid, iid = res["order"]["id"], res["invoice"]["id"]
        for st in {"pending": [], "in_progress": ["in_progress"], "ready": ["in_progress", "ready"],
                   "delivered": ["in_progress", "ready", "delivered"]}[status]:
            db.sql_as(owner_id, "update public.orders set status=%s where id=%s", [st, oid])
        # Antidatage (impossible depuis l'application) pour illustrer l'historique.
        adm.execute("alter table public.orders disable trigger user")
        adm.execute("update public.orders set created_at=now()-make_interval(days=>%s), delivered_at=case when status='delivered' then due_date::timestamptz end where id=%s", [age, oid])
        adm.execute("alter table public.orders enable trigger user")
        adm.execute("update public.invoices set issued_at=now()-make_interval(days=>%s) where id=%s", [age, iid])
        adm.execute("update public.payments set paid_at=now()-make_interval(days=>%s) where invoice_id=%s", [max(age - 2, 0), iid])
        return oid, iid

    people = [
        ("Komlan Agbeko", "90 00 11 01", "Tokoin, Lomé", "Préfère les coupes ajustées. Épaule droite un peu plus basse."),
        ("Essi Amouzou", "90 00 11 02", "Bè, Lomé", None),
        ("Kodjo Lawson", "91 00 11 03", "Agoè, Lomé", "Toujours pressé : prévenir dès que c'est prêt."),
        ("Mawuli Tetteh", "92 00 11 04", "Baguida", None),
        ("Abla Ekué", "93 00 11 05", "Nyékonakpoè, Lomé", None),
        ("Sena Adjavon", "70 00 11 06", "Hédzranawoé, Lomé", "Uniformes de la chorale."),
        ("Yawa Kpodar", "90 00 11 07", "Aflao Gakli, Lomé", None),
        ("Edem Folly", "91 00 11 08", "Adidogomé, Lomé", None),
        ("Akouvi Degbe", "92 00 11 09", "Kégué, Lomé", None),
    ]
    cids = [client(*p) for p in people]
    keys = ["costume", "robe", "chemise", "pantalon", "robe", "chemise", "robe", "costume", "robe"]
    mids = [measure(c, k, i % 5 - 2) for i, (c, k) in enumerate(zip(cids, keys))]
    measure(cids[0], "chemise", 1)
    for i, c in enumerate(cids):
        adm.execute("update public.clients set created_at=now()-make_interval(days=>%s) where id=%s", [150 - i * 17, c])

    history = [(0, "Costume deux pièces", "Laine grise", 1, 65000, 160), (1, "Robe de cérémonie", "Bazin violet", 1, 38000, 150),
               (2, "Chemise à manches longues", "Coton blanc", 3, 9000, 141), (4, "Ensemble pagne", "Wax", 1, 28000, 130),
               (5, "Uniformes de chorale", "Tergal bleu", 8, 12000, 118), (6, "Robe évasée", "Wax jaune", 1, 24000, 104),
               (7, "Costume de mariage", "Laine noire", 1, 85000, 92), (3, "Pantalon à pinces", "Tergal", 2, 11000, 84),
               (8, "Robe droite", "Dentelle", 1, 42000, 72), (1, "Ensemble tailleur", "Crêpe", 1, 47000, 63),
               (0, "Boubou brodé", "Bazin riche", 1, 55000, 52), (2, "Chemise wax", "Wax bleu", 2, 10000, 45),
               (5, "Robes de demoiselles", "Satin", 4, 22000, 37), (6, "Robe longue", "Wax", 1, 30000, 33)]
    for i, d, f, q, p, age in history:
        order(cids[i], mids[i], d, f, q, p, -age + 12, q * p, ["cash", "mobile_money", "cash", "bank_transfer"][i % 4], age, "delivered")

    order(cids[3], mids[3], "Pantalon et gilet", "Tergal marron", 1, 26000, -2, 10000, "cash", 18, "in_progress")
    order(cids[1], mids[1], "Robe de soirée", "Satin bordeaux", 1, 45000, 0, 25000, "mobile_money", 14, "ready")
    order(cids[7], mids[7], "Costume trois pièces", "Laine bleu nuit", 1, 78000, 1, 40000, "cash", 12, "in_progress")
    order(cids[4], mids[4], "Ensemble pagne", "Wax vert", 1, 29000, 2, 29000, "mobile_money", 9, "ready")
    order(cids[6], mids[6], "Robe portefeuille", "Coton imprimé", 1, 21000, 3, 10000, "cash", 6, "in_progress")
    order(cids[5], mids[5], "Chemises de chorale", "Popeline", 6, 8500, 6, 25000, "cash", 4, "pending")
    order(cids[8], mids[8], "Robe de baptême", "Dentelle blanche", 1, 36000, 9, 0, "cash", 2, "pending")
    demo_order, _ = order(cids[2], mids[2], "Chemise brodée", "Bazin blanc", 2, 14000, 4, 8000, "cash", 1, "pending")

    def item(owner_id, name, desc, price, photo):
        url, f = None, PHOTOS / f"{photo}.jpg"
        if f.exists():
            key = f"{owner_id}/{photo}.jpg"
            srv.files[f"catalog-photos/{key}"] = (f.read_bytes(), "image/jpeg")
            url = f"http://localhost:{srv.port}/storage/v1/object/public/catalog-photos/{key}"
        return db.sql_as(owner_id, "insert into public.catalog_items (name, description, price, photo_url) values (%s,%s,%s,%s) returning id",
                         [name, desc, price, url])[0][0]

    item(ak, "Boubou brodé homme", "Bazin riche, broderie à la main. Délai : 10 jours.", 55000, "boubou")
    item(ak, "Robe évasée en wax", "Wax au choix, doublure coton.", 24000, "robe")
    item(ak, "Chemise col Mao", "Coton ou wax, manches longues.", 12000, "chemise")
    item(ak, "Ensemble tailleur femme", "Veste et jupe droite, crêpe.", 47000, "tailleur")
    item(keta, "Costume sur mesure", "Deux pièces, laine légère.", 90000, "costume")
    item(keta, "Pantalon à pinces", "Tergal ou laine.", 16000, "pantalon")

    cl = account(CLIENT, "Komlan Agbeko")
    db.sql_as(cl, "select public.activate_client_role('Komlan Agbeko', '90 00 11 01')")
    req = db.sql_as(ak, "select request_id from public.pending_link_requests()")[0][0]
    db.sql_as(ak, "select public.approve_client_link(%s)", [req])
    cl2 = account("essi@exemple.test", "Essi Amouzou")
    db.sql_as(cl2, "select public.activate_client_role('Essi Amouzou', '+228 90 00 11 02')")

    db.sql_as(afi, "insert into public.payment_requests (owner_id, plan, amount, phone_number, operator, transaction_ref) values (%s,'mensuel',1,'92 00 50 60','tmoney','TM-7F21A9')", [afi])
    return {"couturier": ak, "client": cl, "commande": str(demo_order), "client_fiche": str(cids[2])}
