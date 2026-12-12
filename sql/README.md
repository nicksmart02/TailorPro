# Migrations SQL — ordre d'exécution

À exécuter dans l'éditeur SQL de Supabase, **un fichier par requête**, dans cet ordre.

| # | Fichier | Remarque |
|---|---|---|
| 1 | `001_schema.sql` | Tables, séquences, déclencheurs de base |
| 2 | `002_rls_policies.sql` | Activation RLS |
| 3 | `003_auth_bootstrap.sql` | Profil créé à l'inscription |
| 4 | `004_profiles_email.sql` | |
| 5 | `005_protect_platform_owner.sql` | UUID du propriétaire de la plateforme |
| 6 | `006_saas_multitenancy.sql` | Isolation par atelier |
| 7 | `007_security_hardening.sql` | |
| 8 | `010_012_invoicing_and_garment_types.sql` | Facture auto, blocage remise, types de vêtements |
| 9 | `012b_subscriptions_tables.sql` | Tables d'abonnement (reconstitution, sans effet en production) |
| 10 | `013_014_subscriptions.sql` | |
| 11 | `016_017_subscriptions_completion_cleanup.sql` | |
| 12 | `018_establishment_name.sql` | |
| 13 | `019_roles_enum.sql` | **Seul** dans sa requête (nouvelles valeurs d'enum) |
| 14 | `020_client_portal.sql` | |
| 15 | `022_marketplace_and_client_roles.sql` | |
| 16 | `023_hardening_and_saas_v3.sql` | Durcissement v3, rejouable sans risque |
| 17 | `024_security_and_v4.sql` | **Correctifs de sécurité critiques, obligatoire pour le frontend v4**, rejouable sans risque |
| 18 | `025_measurement_editing.sql` | Mesures modifiables, historique des changements, mesures figées à la remise. Rejouable |

Les numéros 008, 009, 015 et 021 ont été appliqués directement en production
lors de sessions antérieures ; leur contenu est intégré aux fichiers 007, 016_017
et 022 (021 corrigeait `handle_new_user`, redéfini ensuite par 022).

La suite `tests/sql/run_tests.py` exécute exactement cet ordre sur une base vierge.
