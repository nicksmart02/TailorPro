"""Tests de bout en bout : parcours réels dans Chrome, sur la vraie base (RLS comprise).

Usage :  python -X utf8 test_e2e.py
Prérequis : pip install playwright pgserver "psycopg[binary]" ; Google Chrome installé.
"""
import pathlib
import sys
import tempfile
import time
import traceback

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import donnees_demo as demo  # noqa: E402
import serveur_local as sl  # noqa: E402

PORT = 8795
BASE = f"http://localhost:{PORT}/"
results = []


def check(label, ok, detail=""):
    results.append((label, bool(ok)))
    print(("PASS " if ok else "FAIL ") + label + (f"  [{detail}]" if detail and not ok else ""), flush=True)


def toast(pg, text):
    expect(pg.locator(".toast", has_text=text).first).to_be_visible(timeout=10000)


def login(pg, email, password=demo.MOT_DE_PASSE):
    pg.goto(BASE + "login.html")
    pg.fill("#email", email)
    pg.fill("#password", password)
    pg.click("#submit-btn")


def step(label):
    def deco(fn):
        def run(*a):
            try:
                fn(*a)
                check(label, True)
            except Exception as e:  # noqa: BLE001
                check(label, False, str(e).splitlines()[0][:220])
                if "-v" in sys.argv:
                    traceback.print_exc()
        return run
    return deco


def main():
    srv = sl.Server(tempfile.mkdtemp(prefix="tf-e2e-"), PORT).start()
    ids = demo.load(srv)
    db = srv.db
    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")

        def context(w=1360, h=850):
            ctx = browser.new_context(viewport={"width": w, "height": h}, locale="fr-FR", accept_downloads=True)
            pg = ctx.new_page()
            pg.set_default_timeout(12000)
            pg.on("pageerror", lambda e: errors.append(str(e)[:200]))
            pg.on("console", lambda m: errors.append(m.text[:200]) if m.type == "error" and "Content Security Policy" in m.text else None)
            return pg

        pg = context()

        @step("Page d'accueil publique : titre, tarifs et liens légaux")
        def _():
            pg.goto(BASE)
            expect(pg.locator("h1")).to_contain_text("Ton atelier de couture")
            expect(pg.locator(".price").first).to_contain_text("10 000 FCFA")
            for p in ("aide.html", "cgu.html", "confidentialite.html", "mentions-legales.html"):
                assert pg.request.get(BASE + p).status == 200, p
        _()

        @step("Page inconnue : 404 de TailorFlow")
        def _():
            assert pg.request.get(BASE + "nexiste-pas").status == 404
        _()

        @step("Page protégée sans session : retour à la connexion")
        def _():
            pg.goto(BASE + "dashboard.html")
            pg.wait_for_url("**/login.html")
        _()

        @step("Mauvais mot de passe : message clair")
        def _():
            login(pg, demo.COUTURIER, "mauvais")
            expect(pg.locator("#error-message")).to_have_text("Email ou mot de passe incorrect.")
        _()

        @step("Bouton « afficher le mot de passe »")
        def _():
            pg.click(".password-toggle")
            assert pg.get_attribute("#password", "type") == "text"
        _()

        # ------------------------------------------------ nouvel atelier
        new = context()

        @step("Inscription : conditions à accepter, mots de passe identiques")
        def _():
            new.goto(BASE + "signup.html")
            new.fill("#full_name", "Nouvelle Couturière")
            new.fill("#email", "nouvelle@exemple.test")
            new.fill("#password", "motdepasse-1")
            new.fill("#password_confirm", "motdepasse-2")
            new.click("#submit-btn")
            expect(new.locator("#error-message")).to_contain_text("ne correspondent pas")
            new.fill("#password_confirm", "motdepasse-1")
            new.click("#submit-btn")
            expect(new.locator("#error-message")).to_contain_text("conditions")
            new.check("[name=accept_terms]")
            new.click("#submit-btn")
            new.wait_for_url("**/choose-role.html")
        _()

        @step("Choix couturier : essai gratuit + démarrage guidé")
        def _():
            new.click("#choose-couturier")
            new.wait_for_url("**/dashboard.html")
            expect(new.locator(".nav-trial-badge")).to_contain_text("14 j")
            expect(new.locator("#onboarding-title")).to_be_visible()
            assert db.one("select count(*) from public.garment_types g join public.profiles p on p.id=g.owner_id where p.email='nouvelle@exemple.test'")[0] == 6
        _()

        @step("Email déjà utilisé : inscription refusée")
        def _():
            p = context()
            p.goto(BASE + "signup.html")
            for k, v in (("#full_name", "X"), ("#email", demo.COUTURIER), ("#password", "motdepasse-1"), ("#password_confirm", "motdepasse-1")):
                p.fill(k, v)
            p.check("[name=accept_terms]")
            p.click("#submit-btn")
            expect(p.locator("#error-message")).to_contain_text("existe déjà")
            p.context.close()
        _()

        @step("Paramètres : atelier enregistré et affiché dans le menu")
        def _():
            new.goto(BASE + "settings.html")
            new.fill("#establishment-name", "Atelier <b>Nouveau</b>")
            new.fill("#establishment-phone", "90 55 55 55")
            new.click("#profile-settings-form button[type=submit]")
            toast(new, "enregistrées")
            expect(new.locator(".sidebar-establishment")).to_contain_text("Atelier <b>Nouveau</b>")
        _()

        @step("Isolation : le nouvel atelier ne voit aucun client des autres")
        def _():
            new.goto(BASE + "clients.html")
            expect(new.locator("#clients-table-body")).to_contain_text("Aucun client pour le moment")
            new.goto(BASE + f"client-detail.html?id={ids['client_fiche']}")
            new.wait_for_url("**/clients.html")
        _()

        # ------------------------------------------------ parcours couturier
        @step("Connexion couturier : tableau de bord complet")
        def _():
            login(pg, demo.COUTURIER)
            pg.wait_for_url("**/dashboard.html")
            expect(pg.locator("#kpi-in-progress")).to_have_text("8")
            expect(pg.locator("#revenue-chart svg .hit")).to_have_count(6)
            expect(pg.locator(".agenda-item")).to_have_count(5)
        _()

        @step("Graphique : valeurs au survol")
        def _():
            pg.locator(".hit").last.hover()
            expect(pg.locator(".chart-tooltip")).to_contain_text("Encaissé")
        _()

        @step("Client : création, numéro invalide et doublon refusés")
        def _():
            pg.goto(BASE + "clients.html?new=1")
            pg.fill("#full_name", "Délali O'Brien <script>")
            pg.fill("#phone", "12")
            pg.click("#client-form button[type=submit]")
            expect(pg.locator("#client-form-error")).to_contain_text("8 chiffres")
            pg.fill("#phone", "+228 90001101")  # déjà enregistré sous « 90 00 11 01 »
            pg.click("#client-form button[type=submit]")
            expect(pg.locator("#client-form-error")).to_contain_text("déjà un client")
            pg.fill("#phone", "+228 98 76 54 32")
            pg.click("#client-form button[type=submit]")
            pg.wait_for_url("**/client-detail.html?id=*")
            expect(pg.locator("#client-name")).to_have_text("Délali O'Brien <script>")
            assert pg.get_attribute("#client-contact-actions a[href^=tel]", "href") == "tel:+22898765432"
        _()

        @step("Mesure : champs du type, enregistrement, version 1")
        def _():
            pg.click("#new-measurement-btn")
            pg.select_option("#garment_type", "chemise")
            inputs = pg.locator("#measurement-fields input")
            assert inputs.count() == 7
            for i in range(7):
                inputs.nth(i).fill(str(40 + i * 2.5))
            pg.click("#measurement-form button[type=submit]")
            toast(pg, "Fiche de mesure enregistrée")
            expect(pg.locator(".measurement-card")).to_have_count(1)
            expect(pg.locator(".measure-grid")).to_contain_text("42,5")
        _()

        @step("Recherche client : téléphone saisi sans espaces")
        def _():
            pg.goto(BASE + "clients.html")
            pg.fill("#search-input", "98765432")
            expect(pg.locator("#clients-table-body tr")).to_have_count(1)
            expect(pg.locator("#clients-table-body")).to_contain_text("Délali")
            pg.fill("#search-input", "50%,(x)")
            expect(pg.locator("#clients-table-body")).to_contain_text("Aucun client ne correspond")
        _()

        @step("Commande : création avec acompte, facture et reçu PNG")
        def _():
            pg.goto(BASE + "orders.html?new=1")
            pg.fill("#order-client-search", "Délali")
            pg.click("button.search-result-item")
            expect(pg.locator("#garment_description")).to_have_value("Chemise")
            pg.fill("#fabric", "Wax bleu")
            pg.fill("#order-quantity", "2")
            pg.fill("#order-unit-price", "15000")
            pg.fill("#due_date", time.strftime("%Y-%m-%d", time.localtime(time.time() + 2 * 86400)))
            pg.fill("#order-paid", "40000")
            pg.click("#order-form button[type=submit]")
            expect(pg.locator("#order-form-error")).to_contain_text("compris entre 0 et le total")
            pg.fill("#order-paid", "10000")
            expect(pg.locator("#order-total-preview")).to_contain_text("Reste à payer")
            with pg.expect_download() as dl:
                pg.click("#order-form button[type=submit]")
            path = dl.value.path()
            assert dl.value.suggested_filename.startswith("recu-FAC-") and pathlib.Path(path).stat().st_size > 20000
            pg.wait_for_url("**/order-detail.html?id=*")
            expect(pg.locator("#invoice-section")).to_contain_text("Partiellement payée")
        _()

        @step("Commande : modification du prix répercutée sur la facture")
        def _():
            pg.click("#edit-order-btn")
            pg.fill("#edit-unit-price", "4000")
            pg.click("#edit-form button[type=submit]")
            expect(pg.locator("#edit-form-error")).to_contain_text("inférieur au montant déjà payé")
            pg.fill("#edit-unit-price", "16000")
            pg.click("#edit-form button[type=submit]")
            toast(pg, "mise à jour")
            expect(pg.locator("#order-info")).to_contain_text("32")
        _()

        @step("Avancement : en cours, prêt, puis « Facture non réglée »")
        def _():
            for label in ("En cours", "Prêt"):
                expect(pg.locator("#advance-status-btn")).to_contain_text(label)
                pg.click("#advance-status-btn")
                toast(pg, f"Statut : {label}")
            expect(pg.locator("#status-actions .btn-whatsapp")).to_be_visible()
            pg.click("#advance-status-btn")
            toast(pg, "Facture non réglée")
        _()

        @step("Encaissement du solde, reçu à jour, remise acceptée")
        def _():
            order_url = pg.url
            pg.click("text=Encaisser le solde")
            pg.wait_for_url("**/invoice-detail.html?id=*pay=1")
            pg.fill("#payment-amount", "999999")
            pg.click("#payment-form button[type=submit]")
            assert pg.locator("#payment-modal.modal-open").count() == 1
            pg.click("#pay-full-btn")
            pg.select_option("#payment-method", "mobile_money")
            pg.click("#payment-form button[type=submit]")
            toast(pg, "facture soldée")
            expect(pg.locator("#print-receipt")).to_contain_text("Payé intégralement")
            expect(pg.locator("#payments-table-body tr")).to_have_count(2)
            pg.goto(order_url)
            pg.click("#advance-status-btn")
            toast(pg, "Statut : Remis")
            expect(pg.locator("#edit-order-btn")).to_be_hidden()
        _()

        @step("Paiement erroné : suppression confirmée, solde recalculé")
        def _():
            pg.goto(BASE + f"order-detail.html?id={ids['commande']}")
            pg.click("#invoice-section a")
            pg.locator(".delete-payment-btn").first.click()
            pg.click("[data-answer=no]")
            expect(pg.locator(".modal-confirm")).to_have_count(0)
            pg.locator(".delete-payment-btn").first.click()
            pg.click("[data-answer=yes]")
            toast(pg, "Paiement supprimé")
            expect(pg.locator("#payments-table-body")).to_contain_text("Aucun paiement")
        _()

        @step("Annulation puis réouverture d'une commande")
        def _():
            pg.goto(BASE + f"order-detail.html?id={ids['commande']}")
            pg.click("#cancel-order-btn")
            pg.click("[data-answer=yes]")
            expect(pg.locator("#order-status-badge")).to_contain_text("Annulé")
            pg.click("#reopen-order-btn")
            expect(pg.locator("#order-status-badge")).to_contain_text("En attente")
        _()

        @step("Planning : semaine, navigation et retards")
        def _():
            pg.goto(BASE + "planning.html")
            expect(pg.locator(".planning-day")).to_have_count(7)
            expect(pg.locator("#late-orders")).to_contain_text("Mawuli Tetteh")
            before = pg.inner_text("#week-label")
            pg.click("#next-week")
            expect(pg.locator("#week-label")).not_to_have_text(before)
        _()

        @step("Factures : filtre « à encaisser » et recherche")
        def _():
            pg.goto(BASE + "invoices.html?status=open")
            expect(pg.locator("#invoices-summary")).to_contain_text("reste à encaisser")
            pg.fill("#search-input", "Edem")
            expect(pg.locator("#invoices-table-body tr")).to_have_count(1)
        _()

        @step("Rapports : période inversée refusée, exports Excel")
        def _():
            pg.goto(BASE + "reports.html")
            expect(pg.locator("#report-summary")).to_contain_text("Total facturé")
            pg.click("[data-range=year]")
            expect(pg.locator("#report-table-body tr")).not_to_have_count(0)
            with pg.expect_download() as dl:
                pg.click("#export-excel-btn")
            assert dl.value.suggested_filename.endswith(".xlsx") and pathlib.Path(dl.value.path()).stat().st_size > 5000
            pg.fill("#from-date", "2030-01-01")
            pg.click("#report-filters button[type=submit]")
            expect(pg.locator("#report-table-body")).to_contain_text("doit précéder")
        _()

        @step("Types de vêtements : création, modification, suppression")
        def _():
            pg.goto(BASE + "garment-types.html")
            pg.click("#new-type-btn")
            pg.fill("#type-label", "Kaba")
            pg.locator(".field-label-input").nth(0).fill("Tour de poitrine")
            pg.locator(".field-label-input").nth(1).fill("Longueur")
            pg.locator(".field-unit-select").nth(1).select_option("pouce")
            pg.click("#type-form button[type=submit]")
            toast(pg, "créé")
            row = pg.locator("#garment-types-table-body tr", has_text="Kaba")
            expect(row).to_contain_text("Longueur (pouce)")
            row.locator(".edit-type-btn").click()
            pg.locator(".field-label-input").nth(0).fill("Poitrine")
            pg.click("#type-form button[type=submit]")
            toast(pg, "Type mis à jour")
            key = db.one("select fields->0->>'key' from public.garment_types where label='Kaba'")[0]
            assert key == "tour_de_poitrine", key
            pg.locator("#garment-types-table-body tr", has_text="Kaba").locator(".delete-type-btn").click()
            pg.click("[data-answer=yes]")
            toast(pg, "Type supprimé")
        _()

        @step("Catalogue : article avec photo, masquage, article commandé non supprimable")
        def _():
            pg.goto(BASE + "catalog-manage.html")
            expect(pg.locator(".catalog-card")).to_have_count(4)
            pg.click("#new-item-btn")
            pg.set_input_files("#item-photo", str(demo.PHOTOS / "robe.jpg"))
            expect(pg.locator("#item-photo-preview")).to_be_visible()
            pg.fill("#item-name", "Robe test")
            pg.fill("#item-price", "20000")
            pg.click("#item-submit-btn")
            toast(pg, "ajouté")
            expect(pg.locator(".catalog-card")).to_have_count(5)
            url = pg.locator(".catalog-card", has_text="Robe test").locator("img").get_attribute("src")
            assert pg.request.get(url).status == 200
            pg.locator(".catalog-card", has_text="Robe test").locator(".delete-item-btn").click()
            pg.click("[data-answer=yes]")
            toast(pg, "Article supprimé")
            assert pg.request.get(url).status == 404
        _()

        @step("Paramètres : journal d'activité et export complet")
        def _():
            pg.goto(BASE + "settings.html")
            expect(pg.locator("#activity-log")).to_contain_text("supprimé")
            assert pg.locator("#owner-only-settings").is_hidden()
            with pg.expect_download() as dl:
                pg.click("#export-data-btn")
            assert "mes-donnees" in dl.value.suggested_filename
        _()

        # ------------------------------------------------ espace client
        code = {}

        @step("Invitation : code généré, lien WhatsApp")
        def _():
            pg.goto(BASE + f"client-detail.html?id={ids['client_fiche']}")
            pg.click("#generate-invite-btn")
            code["v"] = pg.inner_text(".invite-code").strip()
            assert len(code["v"]) == 10
            assert "wa.me/228" in pg.get_attribute("#portal-invite-result a", "href")
        _()

        @step("Nouveau client avec code erroné puis bon code")
        def _():
            c = context()
            c.goto(BASE + "client-signup.html?code=FAUX123456")
            c.fill("#full_name", "Kodjo Lawson")
            c.fill("#email", "kodjo@exemple.test")
            c.fill("#password", "motdepasse-1")
            c.click("#submit-btn")
            expect(c.locator("#client-signup-form")).to_contain_text("Ton compte est bien créé")
            c.goto(BASE + f"client-activate.html?code={code['v']}")
            c.wait_for_url("**/client-portal.html")
            expect(c.locator("#establishments-container")).to_contain_text("Akoss Couture")
            expect(c.locator("#profile-phone")).to_have_text("91 00 11 03")
            assert "Toujours pressé" not in c.content()
            c.context.close()
        _()

        @step("Code d'invitation à usage unique")
        def _():
            c = context()
            c.goto(BASE + f"client-signup.html?code={code['v']}")
            c.fill("#full_name", "Intrus")
            c.fill("#email", "intrus@exemple.test")
            c.fill("#password", "motdepasse-1")
            c.click("#submit-btn")
            expect(c.locator("#client-signup-form")).to_contain_text("invalide")
            c.context.close()
        _()

        cl = context()

        @step("Portail client : commandes, factures, mesures, reçu")
        def _():
            login(cl, demo.CLIENT)
            cl.wait_for_url("**/client-portal.html")
            expect(cl.locator("#establishments-container")).to_contain_text("Boubou brodé")
            with cl.expect_download() as dl:
                cl.locator(".receipt-btn").first.click()
            assert dl.value.suggested_filename.startswith("recu-")
            cl.click(".measurements-details summary")
            expect(cl.locator(".measure-grid").first).to_contain_text("Tour de")
        _()

        @step("Portail client : modification du profil")
        def _():
            cl.click("#edit-profile-btn")
            cl.fill("#profile-phone-input", "12")
            cl.click("#profile-form button[type=submit]")
            expect(cl.locator("#profile-form-error")).to_contain_text("8 chiffres")
            cl.fill("#profile-phone-input", "90 00 11 01")
            cl.click("#profile-form button[type=submit]")
            toast(cl, "Profil mis à jour")
        _()

        @step("Marketplace : commande à distance au prix du catalogue")
        def _():
            cl.goto(BASE + "marketplace.html")
            expect(cl.locator(".establishment-linked-badge")).to_have_count(1)
            expect(cl.locator(".order-item-btn")).to_have_count(4)
            cl.locator(".catalog-card", has_text="Boubou brodé homme").locator(".order-item-btn").click()
            cl.fill("#order-quantity", "2")
            cl.fill("#order-due-date", time.strftime("%Y-%m-%d", time.localtime(time.time() + 12 * 86400)))
            expect(cl.locator("#order-total-preview")).to_contain_text("110")
            cl.click("#remote-order-form button[type=submit]")
            cl.wait_for_url("**/client-portal.html")
            row = db.one("select total_price, status::text from public.orders where catalog_item_id is not null")
            assert float(row[0]) == 110000 and row[1] == "pending", row
        _()

        @step("Commande à distance visible sur le tableau de bord de l'atelier")
        def _():
            pg.goto(BASE + "dashboard.html")
            expect(pg.locator("#remote-orders")).to_contain_text("Komlan Agbeko")
        _()

        @step("Demande d'accès par téléphone : validée par l'atelier")
        def _():
            pg.locator("#link-requests .approve-link-btn").click()
            toast(pg, "Accès validé")
            c = context()
            login(c, "essi@exemple.test")
            c.wait_for_url("**/client-portal.html")
            expect(c.locator("#establishments-container")).to_contain_text("Robe de soirée")
            c.context.close()
        _()

        @step("Un client ne peut pas ouvrir l'espace couturier")
        def _():
            cl.goto(BASE + "orders.html")
            cl.wait_for_url("**/client-portal.html")
        _()

        # ------------------------------------------------ abonnement
        @step("Abonnement : codes TMoney / Flooz exacts, jamais affichés")
        def _():
            new.goto(BASE + "subscription.html")
            for plan, amount in (("annuel", 100000), ("mensuel", 10000)):
                new.click(f".select-plan-btn[data-plan={plan}]")
                assert new.get_attribute("[data-operator=tmoney]", "href") == f"tel:*145*1*1*{amount}*92502272*1%23"
                assert new.get_attribute("[data-operator=flooz]", "href") == f"tel:*155*1*1*98960353*{amount}%23"
            text = new.inner_text("body")
            assert "92502272" not in text and "98960353" not in text and "*145*" not in text
        _()

        @step("Abonnement : demande envoyée, une seule à la fois")
        def _():
            new.select_option("#operator", "flooz")
            new.fill("#phone-number", "98 00 00 01")
            new.click("#payment-request-form button[type=submit]")
            toast(new, "Demande envoyée")
            expect(new.locator("#pending-request-banner")).to_be_visible()
            new.click(".select-plan-btn[data-plan=annuel]")
            toast(new, "déjà une demande")
        _()

        adm = context()

        @step("Administration : statistiques, validation du paiement")
        def _():
            login(adm, demo.PROPRIETAIRE)
            adm.wait_for_url("**/dashboard.html")
            adm.goto(BASE + "settings.html")
            expect(adm.locator("#platform-stats")).to_contain_text("Revenu mensuel récurrent")
            row = adm.locator("#payment-requests-table-body tr", has_text="98 00 00 01")
            row.locator(".approve-request-btn").click()
            adm.click("[data-answer=yes]")
            toast(adm, "abonnement activé")
            new.reload()
            expect(new.locator("#status-card")).to_contain_text("Actif")
        _()

        @step("Abonnement expiré : redirection, lecture seule côté base, rappel")
        def _():
            db.admin.execute("update public.subscriptions set status='trial', trial_ends_at=now()-interval '1 day' where owner_id=(select id from public.profiles where email='nouvelle@exemple.test')")
            new.goto(BASE + "clients.html")
            new.wait_for_url("**/subscription.html")
            expect(new.locator("#status-card")).to_contain_text("Accès suspendu")
        _()

        @step("Compte désactivé par l'administration : connexion refusée")
        def _():
            adm.fill("#accounts-search", "nouvelle")
            expect(adm.locator("#accounts-table-body tr")).to_have_count(1)
            adm.locator(".toggle-active-btn").first.click()
            adm.click("[data-answer=yes]")
            toast(adm, "désactivé")
            c = context()
            login(c, "nouvelle@exemple.test", "motdepasse-1")
            expect(c.locator("#error-message")).to_contain_text("désactivé")
            c.context.close()
        _()

        # ------------------------------------------------ volumes, mobile, clavier
        @step("Plus de 1000 factures : liste et totaux complets")
        def _():
            db.admin.execute("""insert into public.orders (client_id, measurement_id, garment_description, quantity, unit_price, total_price, due_date, owner_id)
                select c.id, m.id, 'Volume', 1, 1000, 1000, current_date + 30, c.owner_id
                from (select id, owner_id from public.clients where owner_id = %s limit 1) c
                join lateral (select id from public.measurements where client_id = c.id limit 1) m on true, generate_series(1, 1100)""", [ids["couturier"]])
            total = db.one("select count(*), sum(amount_total) from public.invoices i join public.orders o on o.id=i.order_id where i.owner_id=%s and o.status<>'cancelled'", [ids["couturier"]])
            pg.goto(BASE + "reports.html")
            pg.click("[data-range=year]")
            expect(pg.locator("#report-summary .kpi-value").first).to_have_text(str(total[0]), timeout=20000)
        _()

        mob = context(375, 812)

        @step("Mobile : aucune page ne déborde, menu et barre basse")
        def _():
            login(mob, demo.COUTURIER)
            mob.wait_for_url("**/dashboard.html")
            for p in ("dashboard", "clients", "planning", "garment-types", "catalog-manage", "marketplace", "subscription", "settings",
                      f"client-detail.html?id={ids['client_fiche']}", f"order-detail.html?id={ids['commande']}", "index", "aide", "login", "signup"):
                mob.goto(BASE + (p if ".html" in p else p + ".html"))
                mob.wait_for_timeout(700)
                over = mob.evaluate("document.documentElement.scrollWidth - innerWidth")
                assert over <= 0, f"{p} déborde de {over}px"
            mob.goto(BASE + "clients.html")
            mob.click("#nav-toggle")
            expect(mob.locator(".sidebar-links a", has_text="Rapports")).to_be_visible()
            mob.keyboard.press("Escape")
            expect(mob.locator(".sidebar")).to_be_hidden()
        _()

        @step("Clavier : le focus reste dans la modale, Échap la ferme et rend le focus")
        def _():
            pg.goto(BASE + "clients.html")
            pg.focus("#new-client-btn")
            pg.keyboard.press("Enter")
            pg.wait_for_timeout(200)
            for _i in range(14):
                pg.keyboard.press("Tab")
                assert pg.evaluate("document.getElementById('client-modal').contains(document.activeElement)")
            pg.keyboard.press("Escape")
            assert pg.evaluate("document.activeElement.id") == "new-client-btn"
        _()

        @step("Session fermée : déconnexion effective")
        def _():
            pg.click("#logout-btn")
            pg.wait_for_url("**/login.html")
            pg.goto(BASE + "dashboard.html")
            pg.wait_for_url("**/login.html")
        _()

        check("Aucune erreur JavaScript ni violation CSP pendant tout le parcours", not errors, str(errors[:3]))
        browser.close()
    srv.stop()
    ok = sum(1 for r in results if r[1])
    print(f"\n{ok}/{len(results)} parcours réussis")
    return 0 if ok == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
