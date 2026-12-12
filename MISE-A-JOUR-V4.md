# Passer la production en version 4

Durée : 15 minutes. **À faire en priorité** : la migration 024 ferme une faille critique
(fonctions internes appelables sans connexion, dont l'attribution d'un abonnement gratuit).

## 1. Sauvegarder
Supabase → **Database → Backups** : vérifier qu'une sauvegarde récente existe.

## 2. Appliquer la migration
Supabase → **SQL Editor → New query** : coller tout `sql/024_security_and_v4.sql`, **Run**.
Résultat attendu : `Success. No rows returned`. Le script est rejouable.

> La migration 023 doit déjà être en place (c'est le cas de la production au 30/11/2026).

## 2 bis. Appliquer la migration 025
Toujours dans **SQL Editor** : coller tout `sql/025_measurement_editing.sql`, **Run**.
Elle rend les fiches de mesures modifiables, avec historique. Rejouable.

## 3. Vérifier que la faille est fermée
Cette requête doit renvoyer **0 ligne** :

```sql
select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prorettype <> 'trigger'::regtype
  and has_function_privilege('anon', p.oid, 'execute');
```

## 4. Contrôler que personne n'en a profité
Abonnements actifs sans paiement validé (hors propriétaire et prolongations manuelles) :

```sql
select p.email, s.status, s.plan, s.current_period_end
from subscriptions s join profiles p on p.id = s.owner_id
where s.status = 'active'
  and not exists (select 1 from payment_requests r where r.owner_id = s.owner_id and r.status = 'approved');
```

## 5. Déployer le code aussitôt
Après la migration, l'ancienne interface n'affiche plus les commandes dans le portail client :
ne pas laisser d'écart entre les étapes 2 et 5.

```bash
git add -A
git commit -m "TailorFlow v4"
git push
```

`git add -A` prend aussi en compte les fichiers supprimés (`js/indexPage.js`, `js/measurementFields.js`).

## 6. Vérifier en ligne (Ctrl + Maj + R)
- [ ] L'accueil s'affiche ; « Se connecter » mène à l'espace.
- [ ] Tableau de bord : indicateurs et graphique chargés.
- [ ] Commande avec acompte → facture, reçu téléchargé.
- [ ] « Remis » sur une commande non soldée → **Facture non réglée**.
- [ ] Portail client : commandes, factures et mesures visibles.
- [ ] Administration : comptes et demandes de paiement visibles.

## 7. À compléter avant l'ouverture au public
- `mentions-legales.html`, `cgu.html`, `confidentialite.html` : passages surlignés.
- `js/config.js` → `SUPPORT` : WhatsApp et email du support (masqués tant qu'ils sont vides).
- Compte propriétaire → **Administration** → renseigner le nom d'atelier (sinon « Atelier de couture »).
- `index.html` : remplacer `og:image` par une adresse complète une fois le domaine choisi.

## Ce qui change pour les utilisateurs
| Avant | Maintenant |
|---|---|
| Menu horizontal | Barre latérale ; barre basse sur téléphone |
| L'accueil renvoyait à la connexion | Vrai site public, tarifs, vidéo, aide, pages légales |
| Code d'invitation sans limite de durée | Valable 30 jours, 10 caractères |
| Demande d'accès refusée définitivement | Renouvelable après 7 jours ; après un retrait, immédiatement |
| Client activé par code sans téléphone | Téléphone repris de la fiche, modifiable dans « Mon profil » |
| Commande annulée définitive | Peut être rouverte |
