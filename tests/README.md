# Tests

Tout fonctionne sans compte Supabase : un PostgreSQL embarqué (paquet Python `pgserver`) reproduit
Supabase, **y compris ses droits par défaut** (EXECUTE accordé à `anon` et `authenticated`), ce qui
permet de détecter une fonction interne exposée par erreur.

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install playwright pgserver "psycopg[binary]"
```

| Commande | Contenu |
|---|---|
| `.venv\Scripts\python -X utf8 tests\sql\run_tests.py sql .pgtest` | 17 migrations, données historiques, 91 vérifications |
| `.venv\Scripts\python -X utf8 tests\e2e\test_e2e.py` | 46 parcours dans Google Chrome |
| `.venv\Scripts\python -X utf8 tests\e2e\serveur_local.py --demo` | Application locale sur http://localhost:8787 |

`-v` affiche le détail des échecs des parcours. Les données de démonstration sont entièrement fictives.
Le serveur local ne doit jamais être exposé : jetons non signés, mots de passe en clair.
