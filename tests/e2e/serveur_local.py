"""Serveur de test local TailorFlow.

Reproduit, sans compte Supabase, le sous-ensemble de Supabase utilisé par
l'application : Auth, PostgREST (avec la vraie RLS) et Storage, au-dessus d'un
vrai PostgreSQL embarqué (paquet Python `pgserver`).

IMPORTANT : les droits par défaut reproduisent ceux de Supabase (EXECUTE accordé
directement à anon et authenticated sur toute nouvelle fonction), ce qui permet
de détecter les fonctions internes exposées par erreur.

Usage :  python serveur_local.py [--port 8787] [--data .pgtest] [--demo]
Ne jamais utiliser en production (jetons non signés, mots de passe en clair).
"""
import argparse
import base64
import json
import mimetypes
import os
import pathlib
import re
import shutil
import socket
import subprocess
import threading
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
from pgserver._commands import POSTGRES_BIN_PATH

EXE = ".exe" if os.name == "nt" else ""
APP = pathlib.Path(__file__).resolve().parents[2]
SQL_DIR = APP / "sql"
OWNER_ID = "f59108d8-31d6-4578-98bc-68e168ddd482"

MIGRATIONS = [
    "001_schema.sql", "002_rls_policies.sql", "003_auth_bootstrap.sql", "004_profiles_email.sql",
    "005_protect_platform_owner.sql", "006_saas_multitenancy.sql", "007_security_hardening.sql",
    "010_012_invoicing_and_garment_types.sql", "012b_subscriptions_tables.sql",
    "013_014_subscriptions.sql", "016_017_subscriptions_completion_cleanup.sql",
    "018_establishment_name.sql", "019_roles_enum.sql", "020_client_portal.sql",
    "022_marketplace_and_client_roles.sql", "023_hardening_and_saas_v3.sql", "024_security_and_v4.sql",
]

BOOTSTRAP = """
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text unique, password text, raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as
  $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant usage on schema public, storage to anon, authenticated;
grant all on storage.objects to anon, authenticated;
-- Droits par défaut identiques à Supabase :
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
"""


def _quiet(cmd, **kw):
    return subprocess.run([str(c) for c in cmd], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **kw)


class Database:
    def __init__(self, data_dir):
        self.dir = pathlib.Path(data_dir)
        if self.dir.exists():
            _quiet([POSTGRES_BIN_PATH / ("pg_ctl" + EXE), "-D", self.dir, "-m", "immediate", "stop"])
            time.sleep(1)
            shutil.rmtree(self.dir, ignore_errors=True)
        _quiet([POSTGRES_BIN_PATH / ("initdb" + EXE), "-D", self.dir, "--auth=trust", "--encoding=utf8", "--locale=C", "-U", "postgres"], check=True)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.proc = subprocess.Popen(
            [str(POSTGRES_BIN_PATH / ("postgres" + EXE)), "-D", str(self.dir), "-h", "127.0.0.1", "-p", str(self.port),
             "-c", "fsync=off", "-c", "timezone=GMT"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.uri = f"postgresql://postgres@127.0.0.1:{self.port}/postgres"
        for _ in range(80):
            try:
                self.admin = psycopg.connect(self.uri, autocommit=True, connect_timeout=5)
                break
            except psycopg.Error:
                time.sleep(0.4)
        else:
            raise SystemExit("PostgreSQL n'a pas démarré.")
        self.pool, self.lock, self.admin_lock = [], threading.Lock(), threading.Lock()
        self.fks = []

    def migrate(self, names=None):
        for n in names or MIGRATIONS:
            sql = (SQL_DIR / n).read_text(encoding="utf-8").replace('create extension if not exists "pgcrypto";', "")
            try:
                self.admin.execute(sql)
            except psycopg.Error as e:
                raise SystemExit(f"Migration {n} : {e}") from e

    def one(self, sql, params=()):
        with self.admin_lock:
            return self.admin.execute(sql, params).fetchone()

    def stop(self):
        for c in self.pool:
            c.close()
        self.admin.close()
        _quiet([POSTGRES_BIN_PATH / ("pg_ctl" + EXE), "-D", self.dir, "-m", "fast", "stop"])

    def load_foreign_keys(self):
        self.fks = self.admin.execute("""
          select c.conname, src.relname, sa.attname, dst.relname, da.attname,
                 exists(select 1 from pg_constraint u where u.conrelid = c.conrelid and u.contype in ('u','p') and u.conkey = c.conkey)
          from pg_constraint c join pg_class src on src.oid = c.conrelid join pg_class dst on dst.oid = c.confrelid
          join pg_namespace n on n.oid = src.relnamespace and n.nspname = 'public'
          join pg_attribute sa on sa.attrelid = c.conrelid and sa.attnum = c.conkey[1]
          join pg_attribute da on da.attrelid = c.confrelid and da.attnum = c.confkey[1]
          where c.contype = 'f'""").fetchall()

    def run(self, uid, fn):
        """Exécute fn(cur) dans une transaction, avec le rôle et l'identité de l'appelant."""
        with self.lock:
            conn = self.pool.pop() if self.pool else None
        conn = conn or psycopg.connect(self.uri)
        try:
            cur = conn.cursor()
            cur.execute("select set_config('request.jwt.claim.sub', %s, true)", [uid or ""])
            cur.execute("set local role " + ("authenticated" if uid else "anon"))
            out = fn(cur)
            conn.commit()
            return out
        except Exception:
            conn.rollback()
            raise
        finally:
            with self.lock:
                self.pool.append(conn)

    def sql_as(self, uid, sql, params=()):
        """Raccourci de test : exécute une requête en tant qu'utilisateur et renvoie les lignes."""
        def fn(cur):
            cur.execute(sql, params)
            return cur.fetchall() if cur.description else cur.rowcount
        return self.run(uid, fn)


# ------------------------------------------------------------------ PostgREST
IDENT = re.compile(r"^[a-z_][a-z0-9_]*$")


def q(name):
    if not IDENT.match(name):
        raise ValueError(f"identifiant invalide : {name}")
    return f'"{name}"'


def split_top(s):
    out, depth, cur, quoted = [], 0, "", False
    for ch in s:
        if ch == '"':
            quoted = not quoted
        if not quoted:
            depth += (ch == "(") - (ch == ")")
        if ch == "," and depth == 0 and not quoted:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    if cur:
        out.append(cur)
    return [x.strip() for x in out]


def parse_select(s):
    cols, embeds = [], []
    for part in split_top(re.sub(r"\s+", "", s)):
        m = re.match(r"^(?:([a-z_]+):)?([a-z_]+)((?:![a-z_]+)*)\((.*)\)$", part)
        if m:
            hints = [h for h in m.group(3).split("!") if h]
            embeds.append(dict(alias=m.group(1) or m.group(2), table=m.group(2), inner="inner" in hints,
                               hint=next((h for h in hints if h != "inner"), None), sub=parse_select(m.group(4))))
        elif part:
            cols.append(part)
    return dict(cols=cols, embeds=embeds)


OPS = {"eq": "=", "neq": "<>", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}


def literal(v):
    # PostgREST envoie des littéraux non typés : PostgreSQL déduit le type de la colonne.
    return "'" + str(v).replace("'", "''") + "'"


def condition(prefix, col, expr):
    neg = False
    op, _, val = expr.partition(".")
    if op == "not":
        neg = True
        op, _, val = val.partition(".")
    c = f"{prefix}{q(col)}"
    if op in OPS:
        sql = f"{c} {OPS[op]} {literal(val)}"
    elif op in ("like", "ilike"):
        sql = f"{c}::text {op} {literal(val.replace('*', '%'))}"
    elif op == "is":
        sql = f"{c} is " + {"null": "null", "true": "true", "false": "false"}[val]
    elif op == "in":
        vals = [literal(v.strip('"')) for v in split_top(val[1:-1])]
        sql = f"{c} in ({','.join(vals)})" if vals else "false"
    else:
        raise ValueError(f"opérateur non pris en charge : {op}")
    return f"not ({sql})" if neg else f"({sql})"


class Rest:
    RESERVED = {"select", "order", "limit", "offset", "or", "columns", "on_conflict"}

    def __init__(self, db):
        self.db = db

    def relation(self, parent, emb, a, b):
        t, hint = emb["table"], emb["hint"]
        for name, src, scol, dst, dcol, _ in self.db.fks:
            if (not hint or hint == name) and src == parent and dst == t:
                return "one", f"{b}.{q(dcol)} = {a}.{q(scol)}"
        for name, src, scol, dst, dcol, uniq in self.db.fks:
            if (not hint or hint == name) and src == t and dst == parent:
                return ("one" if uniq else "many"), f"{b}.{q(scol)} = {a}.{q(dcol)}"
        raise ValueError(f"relation introuvable : {parent} -> {t}")

    def build(self, table, sel, filters, depth=0):
        a, b = f"a{depth}", f"a{depth + 1}"
        cols, where = [], []
        for c in sel["cols"]:
            cols.append(f"{a}.*" if c == "*" else f"{a}.{q(c)}")
        for e in sel["embeds"]:
            kind, rel = self.relation(table, e, a, b)
            sub = {k.split(".", 1)[1]: v for k, v in filters.items() if k.startswith(e["alias"] + ".")}
            sc, sw = self.build(e["table"], e["sub"], sub, depth + 1)
            inner = f"select {', '.join(sc) or '1'} from public.{q(e['table'])} {b} where {' and '.join([rel] + sw)}"
            agg = "select row_to_json(x)" if kind == "one" else "select coalesce(json_agg(row_to_json(x)), '[]'::json)"
            cols.append(f"({agg} from ({inner}) x) as {q(e['alias'])}")
            if e["inner"]:
                where.append(f"exists ({inner})")
        for k, v in filters.items():
            if "." not in k and k not in self.RESERVED:
                where += [condition(a + ".", k, expr) for expr in v]
        for expr in filters.get("or", []):
            parts = []
            for p in split_top(expr.strip()[1:-1]):
                col, _, rest = p.partition(".")
                parts.append(condition(a + ".", col, rest))
            where.append("(" + " or ".join(parts) + ")")
        return cols, where

    def get(self, cur, table, qs, want_count, head):
        cols, where = self.build(table, parse_select(qs.get("select", ["*"])[0]), qs)
        w = (" where " + " and ".join(where)) if where else ""
        total = None
        if want_count:
            cur.execute(f"select count(*) from public.{q(table)} a0{w}")
            total = cur.fetchone()[0]
        if head:
            return [], total
        order = []
        for o in ",".join(qs.get("order", [])).split(","):
            if o:
                bits = o.split(".")
                order.append(f"a0.{q(bits[0])} " + ("desc" if "desc" in bits else "asc"))
        limit = min(int(qs.get("limit", ["1000"])[0]), 1000)  # plafond « max rows » par défaut de Supabase
        sql = f"select {', '.join(cols) or '1'} from public.{q(table)} a0{w}" + (" order by " + ", ".join(order) if order else "")
        cur.execute(f"select row_to_json(t) from ({sql} limit {limit} offset {int(qs.get('offset', ['0'])[0])}) t")
        return [r[0] for r in cur.fetchall()], total

    def returning(self, qs):
        cols = parse_select(qs.get("select", ["*"])[0])["cols"] or ["*"]
        return ", ".join("r.*" if c == "*" else f"r.{q(c)}" for c in cols)

    @staticmethod
    def values(body):
        ph = ["%s::jsonb" if isinstance(v, (dict, list)) else "%s" for v in body.values()]
        return ph, [json.dumps(v) if isinstance(v, (dict, list)) else v for v in body.values()]

    def where(self, qs):
        out = []
        for k, v in qs.items():
            if k not in self.RESERVED:
                out += [condition("r.", k, e) for e in v]
        return " and ".join(out).replace("%", "%%")

    def insert(self, cur, table, qs, body, rep):
        out = []
        for row in body if isinstance(body, list) else [body]:
            ph, vals = self.values(row)
            sql = f"insert into public.{q(table)} as r ({', '.join(map(q, row))}) values ({', '.join(ph)})"
            if rep:
                sql = f"with r as ({sql} returning *) select row_to_json(t) from (select {self.returning(qs)} from r) t"
            cur.execute(sql, vals)
            if rep:
                out.append(cur.fetchone()[0])
        return out

    def update(self, cur, table, qs, body, rep):
        ph, vals = self.values(body)
        sets = ", ".join(f"{q(k)} = {p}" for k, p in zip(body, ph))
        sql = f"update public.{q(table)} as r set {sets} where {self.where(qs) or 'true'}"
        if rep:
            cur.execute(f"with r as ({sql} returning r.*) select row_to_json(t) from (select {self.returning(qs)} from r) t", vals)
            rows = [r[0] for r in cur.fetchall()]
            return rows, len(rows)
        cur.execute(sql, vals)
        return [], cur.rowcount

    def delete(self, cur, table, qs):
        cur.execute(f"delete from public.{q(table)} as r where {self.where(qs) or 'false'}", [])
        return cur.rowcount

    def rpc(self, cur, fn, args):
        cur.execute("""select p.proretset, t.typname, t.typtype::text, p.proargnames[1:p.pronargs],
                         (select array_agg(format_type(x, null) order by o) from unnest(p.proargtypes) with ordinality u(x, o))
                       from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_type t on t.oid = p.prorettype
                       where n.nspname = 'public' and p.proname = %s""", [fn])
        row = cur.fetchone()
        if not row:
            raise LookupError(fn)
        setof, rett, typtype, names, types = row
        types = dict(zip(names or [], types or []))
        if any(k not in types for k in args):
            raise LookupError(fn)
        ph = ", ".join(f"{q(k)} => %s::{types[k]}" for k in args)
        vals = [json.dumps(v) if isinstance(v, dict) else v for v in args.values()]
        if setof:
            cur.execute(f"select coalesce(json_agg(row_to_json(t)), '[]'::json) from public.{q(fn)}({ph}) t", vals)
            return cur.fetchone()[0]
        if rett == "void":
            cur.execute(f"select public.{q(fn)}({ph})", vals)
            return None
        cur.execute(f"select to_json(public.{q(fn)}({ph}))", vals)
        return cur.fetchone()[0]


# ---------------------------------------------------------------------- HTTP
def make_token(uid, email):
    def enc(d):
        return base64.urlsafe_b64encode(json.dumps(d).encode()).rstrip(b"=").decode()
    payload = {"sub": uid, "email": email, "role": "authenticated", "exp": int(time.time()) + 604800}
    return ".".join([enc({"alg": "HS256", "typ": "JWT"}), enc(payload), "c2ln"])


def token_uid(token):
    try:
        part = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))["sub"]
    except Exception:  # noqa: BLE001 - clé publique ou jeton absent : appel anonyme
        return None


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128

    def handle_error(self, request, client_address):
        pass  # connexions coupées par le navigateur en changeant de page


class Server:
    def __init__(self, data_dir, port=8787, migrations=None):
        self.db = Database(data_dir)
        self.db.admin.execute(BOOTSTRAP)
        self.db.migrate(migrations)
        self.db.load_foreign_keys()
        self.db.pool = [psycopg.connect(self.db.uri) for _ in range(8)]  # préchauffé : ouvrir une connexion est lent sous Windows
        self.rest = Rest(self.db)
        self.files = {}  # chemin → (octets, type) du Storage
        self.port = port
        conf = json.loads((APP / "vercel.json").read_text(encoding="utf-8"))
        self.headers = {h["key"]: h["value"] for h in conf["headers"][0]["headers"] if h["key"] != "Strict-Transport-Security"}
        csp = self.headers.get("Content-Security-Policy", "").replace("upgrade-insecure-requests", "")
        self.headers["Content-Security-Policy"] = csp.replace("https://*.supabase.co", f"https://*.supabase.co http://localhost:{port}")
        self.http = QuietServer(("127.0.0.1", port), self._handler())

    def _handler(server):  # noqa: N805
        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def reply(self, code, body=b"", ctype="application/json", extra=None):
                if not isinstance(body, bytes):
                    body = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                for k, v in (extra or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                if self.command != "HEAD" and code != 204:
                    self.wfile.write(body)

            def handle_any(self):
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n) if n else b""
                url = urllib.parse.urlsplit(self.path)
                path = urllib.parse.unquote(url.path)
                qs = urllib.parse.parse_qs(url.query, keep_blank_values=True)
                uid = token_uid((self.headers.get("Authorization") or "").replace("Bearer ", ""))
                try:
                    if path.startswith("/auth/v1/"):
                        server.auth(self, path[9:], qs, raw, uid)
                    elif path.startswith("/rest/v1/"):
                        server.postgrest(self, path[9:], qs, raw, uid)
                    elif path.startswith("/storage/v1/object/"):
                        server.storage(self, path[19:], raw, uid)
                    else:
                        server.static(self, path)
                except psycopg.Error as e:
                    d = e.diag
                    code = d.sqlstate or "XX000"
                    http = 403 if code == "42501" else 409 if code in ("23505", "23503") else 400
                    self.reply(http, {"code": code, "message": d.message_primary or str(e), "details": d.message_detail, "hint": d.message_hint})
                except LookupError as e:
                    self.reply(404, {"code": "PGRST202", "message": f"Could not find the function {e}", "details": None, "hint": None})
                except (ConnectionError, BrokenPipeError):
                    pass
                except Exception as e:  # noqa: BLE001 - renvoyé au client de test
                    self.reply(500, {"code": "TEST500", "message": repr(e), "details": None, "hint": None})

            do_GET = do_POST = do_PATCH = do_DELETE = do_PUT = do_HEAD = handle_any

        return Handler

    # -- Auth
    @staticmethod
    def session(uid, email, meta):
        user = {"id": uid, "aud": "authenticated", "role": "authenticated", "email": email, "user_metadata": meta,
                "app_metadata": {}, "identities": [{"id": uid}], "created_at": "2026-01-01T00:00:00Z"}
        return {"access_token": make_token(uid, email), "token_type": "bearer", "expires_in": 604800,
                "expires_at": int(time.time()) + 604800, "refresh_token": uid, "user": user}

    def auth(self, h, action, qs, raw, uid):
        body = json.loads(raw or b"{}")
        cols = "select id::text, email, raw_user_meta_data from auth.users where "
        if action == "signup":
            if self.db.one("select 1 from auth.users where email = %s", [body["email"]]):
                return h.reply(422, {"code": 422, "error_code": "user_already_exists", "msg": "User already registered"})
            new, meta = str(uuid.uuid4()), body.get("data") or {}
            with self.db.admin_lock:
                self.db.admin.execute("insert into auth.users (id, email, password, raw_user_meta_data) values (%s, %s, %s, %s)",
                                      [new, body["email"], body["password"], json.dumps(meta)])
            return h.reply(200, self.session(new, body["email"], meta))
        if action == "token":
            if qs.get("grant_type") == ["refresh_token"]:
                row = self.db.one(cols + "id::text = %s", [body.get("refresh_token")])
            else:
                row = self.db.one(cols + "email = %s and password = %s", [body.get("email"), body.get("password")])
            if not row:
                return h.reply(400, {"code": 400, "error_code": "invalid_credentials", "msg": "Invalid login credentials"})
            return h.reply(200, self.session(*row))
        if action == "user":
            row = self.db.one(cols + "id::text = %s", [uid])
            if not row:
                return h.reply(401, {"code": 401, "msg": "invalid token"})
            if h.command == "PUT" and body.get("password"):
                with self.db.admin_lock:
                    self.db.admin.execute("update auth.users set password = %s where id::text = %s", [body["password"], uid])
            return h.reply(200, self.session(*row)["user"])
        return h.reply(200, {})

    # -- PostgREST
    def postgrest(self, h, target, qs, raw, uid):
        prefer = h.headers.get("Prefer") or ""
        single = "vnd.pgrst.object" in (h.headers.get("Accept") or "")
        rep = "return=representation" in prefer
        body = json.loads(raw) if raw else {}
        if target.startswith("rpc/"):
            return h.reply(200, self.db.run(uid, lambda cur: self.rest.rpc(cur, target[4:], body)))
        extra, rows, code = {}, [], 200
        if h.command in ("GET", "HEAD"):
            rows, total = self.db.run(uid, lambda cur: self.rest.get(cur, target, qs, "count=exact" in prefer, h.command == "HEAD"))
            off = int(qs.get("offset", ["0"])[0])
            extra["Content-Range"] = f"{off}-{off + max(len(rows) - 1, 0)}/{total if total is not None else '*'}"
        elif h.command == "POST":
            rows, code = self.db.run(uid, lambda cur: self.rest.insert(cur, target, qs, body, rep)), 201
        elif h.command == "PATCH":
            rows, n = self.db.run(uid, lambda cur: self.rest.update(cur, target, qs, body, rep))
            extra["Content-Range"] = f"0-{max(n - 1, 0)}/{n}"
        else:
            extra["Content-Range"] = f"*/{self.db.run(uid, lambda cur: self.rest.delete(cur, target, qs))}"
            return h.reply(204, b"", extra=extra)
        if single:
            if len(rows) != 1:
                return h.reply(406, {"code": "PGRST116", "message": "JSON object requested, multiple (or no) rows returned",
                                     "details": f"The result contains {len(rows)} rows", "hint": None})
            return h.reply(code, rows[0], extra=extra)
        return h.reply(code, rows if rep or h.command in ("GET", "HEAD") else b"", extra=extra)

    # -- Storage
    def storage(self, h, target, raw, uid):
        if h.command == "GET" and target.startswith("public/"):
            f = self.files.get(target[7:])
            return h.reply(200, f[0], f[1]) if f else h.reply(404, {"message": "not found"})
        if h.command == "DELETE":
            for p in json.loads(raw)["prefixes"]:
                self.files.pop(f"{target}/{p}", None)
            return h.reply(200, [])
        bucket, _, name = target.partition("/")
        self.db.sql_as(uid, "insert into storage.objects (bucket_id, name) values (%s, %s)", [bucket, name])
        ctype, data = h.headers.get("Content-Type", ""), raw
        if ctype.startswith("multipart/"):
            for part in raw.split(b"--" + ctype.split("boundary=")[1].encode()):
                head, _, content = part.partition(b"\r\n\r\n")
                m = re.search(rb"Content-Type: ([^\r\n]+)", head)
                if m:
                    data, ctype = content[:-2], m.group(1).decode()
        self.files[target] = (data, ctype)
        return h.reply(200, {"Key": target, "path": name})

    # -- Fichiers statiques (équivalent Vercel « cleanUrls »)
    def static(self, h, path):
        rel = path.lstrip("/") or "index.html"
        f = (APP / rel).resolve()
        if not f.is_file() and (APP / (rel + ".html")).is_file():
            f = (APP / (rel + ".html")).resolve()
        hidden = APP not in f.parents or f.relative_to(APP).parts[0] in ("tests", "sql")
        if hidden or not f.is_file():
            return h.reply(404, (APP / "404.html").read_bytes(), "text/html; charset=utf-8", self.headers)
        data = f.read_bytes()
        if f.name == "supabaseClient.js":
            data = re.sub(rb'"https://[a-z]+\.supabase\.co"', f'"http://localhost:{self.port}"'.encode(), data)
        types = {".js": "text/javascript; charset=utf-8", ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
                 ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2"}
        h.reply(200, data, types.get(f.suffix, mimetypes.guess_type(f.name)[0] or "application/octet-stream"), self.headers)

    def start(self):
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        return self

    def stop(self):
        self.http.shutdown()
        self.db.stop()


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--data", default=str(pathlib.Path(__file__).parent / ".pgtest"))
    ap.add_argument("--demo", action="store_true", help="charge des données de démonstration fictives")
    args = ap.parse_args()
    srv = Server(args.data, args.port)
    if args.demo:
        import donnees_demo
        donnees_demo.load(srv)
    print(f"TailorFlow (test local) : http://localhost:{args.port}", flush=True)
    try:
        srv.http.serve_forever()
    except KeyboardInterrupt:
        srv.stop()
