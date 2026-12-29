"""Read-only Core QA D1 snapshot -> independent empty Turso QA database.
Never exports production, logs SQL/rows/credentials, mutates D1, or changes a Worker.
"""
import datetime, hashlib, json, os, re, sqlite3, sys, urllib.request, urllib.error

SOURCE_ID = "ab49cbe9-b7d3-4dbc-b80e-6f0620a8f5d0"
NAME = "bor-ai-core-hosted-qa-20261208"
TARGET = "https://bor-ai-core-hosted-qa-20261208-muhriskiawan23.aws-ap-southeast-1.turso.io"
FIXTURE_IDS = ("native-synthetic-owner", "native-synthetic-other")
MAX_ROWS = 5000
MAX_PAYLOAD = 3_000_000
IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
LITERAL = re.compile(r"^(?:NULL|-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|X'[0-9A-F]*'|CAST\(X'[0-9A-F]*' AS TEXT\))$")
class Stop(Exception): pass
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs): return None
opener=urllib.request.build_opener(NoRedirect())
def require(x, code):
    if not x: raise Stop(code)
def ident(s):
    require(isinstance(s,str) and IDENT.fullmatch(s), "unexpected_identifier")
    return '"' + s + '"'
def digest(v):
    return hashlib.sha256(json.dumps(v,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode()).hexdigest()
def http(url, token, body=None):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body,separators=(",",":")).encode(),
        headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"}, method="GET" if body is None else "POST")
    try:
        with opener.open(req, timeout=35) as res: return json.load(res)
    except urllib.error.HTTPError as e: raise Stop("http_"+str(e.code)) from None
    except Exception: raise Stop("transport_error") from None

def literal_sql(column):
    q=ident(column)
    return ("CASE typeof("+q+") WHEN 'null' THEN 'NULL' WHEN 'integer' THEN CAST("+q+" AS TEXT) "
        "WHEN 'real' THEN printf('%!.26g',"+q+") WHEN 'text' THEN 'CAST(X'''||hex(CAST("+q+" AS BLOB))||''' AS TEXT)' "
        "WHEN 'blob' THEN 'X'''||hex("+q+")||'''' ELSE 'INVALID' END")

def snapshot(query):
    schema=query("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND sql IS NOT NULL ORDER BY type,name")
    require(0<len(schema)<=200, "unexpected_schema_size")
    require(all(x["type"] in ("table","index","view","trigger") and IDENT.fullmatch(x["name"]) and isinstance(x["sql"],str) for x in schema), "unexpected_schema_object")
    tables=[x for x in schema if x["type"]=="table"]
    require(1<=len(tables)<=60, "unexpected_table_count")
    table_data=[]; total=0
    for t in tables:
        name=t["name"]; q=ident(name)
        require(not re.match(r"\s*CREATE\s+VIRTUAL",t["sql"],re.I),"virtual_table_not_supported")
        cols=query("SELECT name,type,pk,hidden FROM pragma_table_xinfo('"+name+"') ORDER BY cid")
        require(cols and len(cols)<=100 and all(IDENT.fullmatch(c["name"]) and c["hidden"] in (0,2,3) for c in cols),"unexpected_columns")
        writable=[c["name"] for c in cols if c["hidden"]==0]
        allcols=[c["name"] for c in cols]
        if not re.search(r"\bWITHOUT\s+ROWID\b",t["sql"],re.I):
            aliases=[a for a in ("rowid","_rowid_","oid") if a not in {c.lower() for c in allcols}]
            require(aliases,"rowid_shadowed")
            writable=[aliases[0]]+writable;allcols=[aliases[0]]+allcols
        n=query("SELECT COUNT(*) AS n FROM "+q)[0]["n"]
        require(isinstance(n,int) and 0<=n<=MAX_ROWS and total+n<=MAX_ROWS,"row_limit")
        total+=n
        expr=",".join(literal_sql(c)+" AS "+ident("v"+str(i)) for i,c in enumerate(allcols))
        rows=query("SELECT "+expr+" FROM "+q)
        require(len(rows)==n,"incomplete_source_rows")
        values=[tuple(r["v"+str(i)] for i in range(len(allcols))) for r in rows]
        require(all(isinstance(v,str) and LITERAL.fullmatch(v) for row in values for v in row),"unsupported_value")
        table_data.append({"name":name,"columns":allcols,"writable":writable,"rows":sorted(values)})
    seq_present=bool(query("SELECT name FROM sqlite_schema WHERE name='sqlite_sequence'"))
    sequence=query("SELECT name,CAST(seq AS TEXT) AS seq FROM sqlite_sequence ORDER BY name") if seq_present else []
    require(all(IDENT.fullmatch(r["name"]) and re.fullmatch(r"\d+",r["seq"]) for r in sequence),"unsupported_sequence")
    return {"schema":schema,"tables":table_data,"sequence":sequence}

def restore_statements(s):
    tables=[x for x in s["schema"] if x["type"]=="table"]
    statements=[x["sql"] for x in tables]
    for t in s["tables"]:
        idx=[t["columns"].index(c) for c in t["writable"]]
        prefix="INSERT INTO "+ident(t["name"])+" ("+",".join(map(ident,t["writable"]))+") VALUES ("
        statements.extend(prefix+",".join(row[i] for i in idx)+")" for row in t["rows"])
    # Keep high-water marks when an AUTOINCREMENT table has deleted rows.
    if s["sequence"]:
        statements.append("DELETE FROM sqlite_sequence")
        statements.extend("INSERT INTO sqlite_sequence(name,seq) VALUES ('"+r["name"]+"',"+r["seq"]+")" for r in s["sequence"])
    for ty in ("index","view","trigger"):
        statements.extend(x["sql"] for x in s["schema"] if x["type"]==ty)
    require(sum(len(x.encode()) for x in statements)<MAX_PAYLOAD and len(statements)<1000,"restore_payload_limit")
    return statements

def local_restore(s, statements):
    db=sqlite3.connect(":memory:")
    db.row_factory=sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON");db.execute("BEGIN");db.execute("PRAGMA defer_foreign_keys=ON")
    for sql in statements: db.execute(sql)
    require(not db.execute("PRAGMA foreign_key_check").fetchall(),"local_foreign_keys")
    db.commit()
    require(db.execute("PRAGMA quick_check").fetchone()[0]=="ok","local_integrity")
    copy=snapshot(lambda sql:[dict(r) for r in db.execute(sql)])
    require(digest(copy)==digest(s),"local_restore_mismatch")
    db.close()

def main():
    account=os.environ.get("CF_ACCOUNT","");cf=os.environ.get("CF_TOKEN","");turso=os.environ.get("BOR_CORE_QA_TURSO_TOKEN","")
    require(re.fullmatch(r"[a-f0-9]{32}",account) and cf,"missing_source_credentials")
    require(os.environ.get("GITHUB_REF")=="refs/heads/bor/push-turso-adapter-20261229","branch_guard")
    mode=os.environ.get("BOR_CORE_QA_MODE","")
    require(mode in ("snapshot","restore"),"mode_guard")
    base="https://api.cloudflare.com/client/v4/accounts/"+account
    def cf_api(path,body=None):
        r=http(base+path,cf,body);require(r.get("success") is True,"cloudflare_api_error");return r["result"]
    def d1(sql):
        require(sql.lstrip().upper().startswith("SELECT ") and ";" not in sql,"source_not_read_only")
        r=cf_api("/d1/database/"+SOURCE_ID+"/query",{"sql":sql})
        require(isinstance(r,list) and len(r)==1 and r[0].get("success") is True,"source_query_failed")
        return r[0]["results"]
    def source_guard():
        db=cf_api("/d1/database/"+SOURCE_ID);require(db.get("uuid")==SOURCE_ID and db.get("name")==NAME,"source_identity")
        worker="/workers/scripts/"+NAME
        settings=cf_api(worker+"/settings")
        bindings=settings.get("bindings",[])
        require(any(b.get("type")=="d1" and (b.get("id") or b.get("database_id"))==SOURCE_ID for b in bindings) and not any(b.get("type")=="ai" for b in bindings),"source_worker_binding")
        sub=cf_api(worker+"/subdomain");require(sub.get("enabled") is False and sub.get("previews_enabled") is False,"source_ingress_active")
        require(cf_api(worker+"/schedules").get("schedules")==[],"source_cron_active")
        domains=cf_api("/workers/domains?service="+NAME)
        require(not any((d.get("service") or d.get("service_name"))==NAME for d in domains),"source_domain_active")
        ids=d1("SELECT COUNT(*) AS n FROM users WHERE (id='native-synthetic-owner' OR id='native-synthetic-other') AND email=id||'@example.invalid' AND name='Synthetic'")[0]["n"]
        require(ids==2 and d1("SELECT COUNT(*) AS n FROM users")[0]["n"]==2 and d1("SELECT COUNT(*) AS n FROM sessions")[0]["n"]==0,"source_not_fixture_only")
        for table in ("hosted_qa_private_control","hosted_qa_provider_control","hosted_qa_provider_second_control"):
            rows=d1("SELECT mode,expires_at FROM "+ident(table)+" WHERE id=1")
            require(len(rows)==1 and rows[0]["mode"]=="off" and rows[0]["expires_at"]==0,"source_guard_not_off")
    source_guard()
    s=snapshot(d1); statements=restore_statements(s)
    local_restore(s,statements)
    source_guard();require(digest(snapshot(d1))==digest(s),"source_changed")
    print("PASS source fixture identities, private ingress, disabled guards, double-read digest and local SQLite restore")
    print("Snapshot: tables=%d schema_objects=%d rows=%d digest=%s" % (len(s["tables"]),len(s["schema"]),sum(len(t["rows"]) for t in s["tables"]),digest(s)))
    if mode=="snapshot":return
    require(re.fullmatch(r"[A-Za-z0-9._-]{32,8192}",turso),"missing_destination_token")
    def pipeline(requests):
        data=http(TARGET+"/v2/pipeline",turso,{"baton":None,"requests":requests+[{"type":"close"}]})
        results=data.get("results");require(isinstance(results,list) and len(results)==len(requests)+1 and all(x.get("type")=="ok" for x in results),"destination_protocol")
        return [x["response"] for x in results[:-1]]
    def turso_query(sql):
        resp=pipeline([{"type":"execute","stmt":{"sql":sql,"args":[],"want_rows":True}}])[0]
        require(resp.get("type")=="execute","destination_query")
        r=resp["result"];names=[c["name"] for c in r["cols"]]
        def val(v):
            ty=v["type"]
            if ty=="null":return None
            if ty=="integer":return int(v["value"])
            if ty=="text":return v["value"]
            raise Stop("destination_unexpected_value")
        return [dict(zip(names,map(val,row))) for row in r["rows"]]
    empty=turso_query("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")[0]["n"]
    require(empty==0,"destination_not_empty")
    commands=["PRAGMA foreign_keys=ON","SELECT CASE WHEN (SELECT foreign_keys FROM pragma_foreign_keys)=1 THEN 1 ELSE json('invalid') END","BEGIN IMMEDIATE","SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%') THEN 1 ELSE json('invalid') END","PRAGMA defer_foreign_keys=ON"]+statements+["SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check) THEN 1 ELSE json('invalid') END","COMMIT"]
    def ok(i): return {"type":"ok","step":i}
    steps=[{"stmt":{"sql":sql,"args":[],"want_rows":False},**({"condition":ok(i-1)} if i else {})} for i,sql in enumerate(commands)]
    end=len(steps)-1
    steps.append({"stmt":{"sql":"ROLLBACK","args":[],"want_rows":False},"condition":{"type":"and","conds":[ok(2),{"type":"not","cond":ok(end)}]}})
    batch=pipeline([{"type":"batch","batch":{"steps":steps}}])[0]
    r=batch.get("result",{})
    require(batch.get("type")=="batch" and len(r.get("step_results",[]))==len(steps) and not any(r.get("step_errors",[])) and r["step_results"][end] is not None,"destination_transaction_failed")
    require(digest(snapshot(turso_query))==digest(s),"destination_snapshot_mismatch")
    require(not turso_query("SELECT * FROM pragma_foreign_key_check"),"destination_foreign_keys")
    source_guard();require(digest(snapshot(d1))==digest(s),"source_changed_after_restore")
    print("PASS identical Turso restore, schema and row digest, foreign keys, unchanged source.")
    print("Source D1 retained; no Worker or production change. Independent durable backup still required before deletion.")
if __name__=="__main__":
    try: main()
    except Stop as e: print("STOP:",e);sys.exit(1)
    except Exception: print("STOP: unexpected_snapshot_error");sys.exit(1)
