"""Backup only the previously verified Core QA Turso snapshot; never write remotely."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import sqlite3
import subprocess
import tempfile

base = runpy.run_path(str(Path(__file__).with_name('restore-turso.py')))
Stop, require, snapshot, digest, restore_statements, http, TARGET = (base[k] for k in ('Stop','require','snapshot','digest','restore_statements','http','TARGET'))
EXPECTED = '071fee1066789242f9b3a6a609a755d65f4e59f38f707fe7f5e365191212e41e'
BRANCH = 'refs/heads/bor/push-turso-adapter-20261229'

def remote_query(token, sql):
    require(sql.lstrip().upper().startswith('SELECT ') and ';' not in sql, 'not_read_only')
    payload = {'baton': None, 'requests': [{'type':'execute','stmt':{'sql':sql,'args':[],'want_rows':True}}, {'type':'close'}]}
    response = http(TARGET+'/v2/pipeline', token, payload).get('results', [])
    require(len(response)==2 and all(x.get('type')=='ok' for x in response), 'remote_protocol')
    result = response[0]['response']['result']
    names = [c['name'] for c in result['cols']]
    def val(v):
        if v['type']=='null': return None
        if v['type']=='integer': return int(v['value'])
        if v['type']=='text': return v['value']
        raise Stop('unexpected_remote_value')
    return [dict(zip(names,map(val,row))) for row in result['rows']]

def validate_file(path, expected):
    with sqlite3.connect(path.as_uri()+'?mode=ro', uri=True) as db:
        db.row_factory = sqlite3.Row
        require(db.execute('PRAGMA integrity_check').fetchone()[0]=='ok','archive_integrity')
        require(not db.execute('PRAGMA foreign_key_check').fetchall(),'archive_foreign_keys')
        actual = snapshot(lambda sql: [dict(r) for r in db.execute(sql)])
        require(digest(actual)==expected,'archive_digest_mismatch')
    return hashlib.sha256(path.read_bytes()).hexdigest()

def backup(s, passphrase, out, work_root, expected):
    require(digest(s)==expected,'snapshot_changed')
    require(len(passphrase)>=16 and '\n' not in passphrase and '\r' not in passphrase and '\0' not in passphrase,'backup_passphrase_missing_or_weak')
    out.mkdir(mode=0o700,exist_ok=False)
    with tempfile.TemporaryDirectory(prefix='core-qa-private-',dir=work_root) as temp:
        temp = Path(temp)
        raw, recovered, home = temp/'source.sqlite3',temp/'recovered.sqlite3',temp/'gnupg'
        home.mkdir(mode=0o700)
        with sqlite3.connect(raw) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute('BEGIN')
            db.execute('PRAGMA defer_foreign_keys=ON')
            for sql in restore_statements(s): db.execute(sql)
            require(not db.execute('PRAGMA foreign_key_check').fetchall(),'local_foreign_keys')
            db.commit()
        clear_hash = validate_file(raw,expected)
        archive = out/'core-qa.sqlite3.gpg'
        # Passphrase is fed via stdin, never command arguments, output or artifact.
        env = {k:v for k,v in os.environ.items() if k not in ('BOR_BACKUP_PASSPHRASE','BOR_CORE_QA_TURSO_TOKEN')}
        common = ['gpg','--homedir',str(home),'--batch','--no-tty','--pinentry-mode','loopback','--no-symkey-cache','--passphrase-fd','0']
        def gpg(args):
            result = subprocess.run(common+args,input=passphrase.encode()+b'\n',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env=env,timeout=60)
            require(result.returncode==0,'archive_gpg_failed')
        gpg(['--symmetric','--cipher-algo','AES256','--s2k-mode','3','--s2k-digest-algo','SHA256','--s2k-count','65011712','--output',str(archive),str(raw)])
        gpg(['--decrypt','--output',str(recovered),str(archive)])
        require(validate_file(recovered,expected)==clear_hash,'archive_roundtrip_bytes')
        # Plaintext files are removed with the private temporary directory, before upload.
    manifest = {'database':'bor-ai-core-hosted-qa-20261208','format':'GnuPG AES-256 symmetric SQLite','snapshot_sha256':expected,'encrypted_sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'tables':len(s['tables']),'schema_objects':len(s['schema']),'rows':sum(len(t['rows']) for t in s['tables']),'decrypt_restore_verified':True,'source_cloudflare_modified':False,'turso_modified':False,'retention_days':7}
    (out/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    return manifest

def main():
    os.umask(0o077)
    require(os.environ.get('GITHUB_REF')==BRANCH,'branch_guard')
    token = os.environ.get('BOR_CORE_QA_TURSO_TOKEN','')
    passphrase = os.environ.get('BOR_BACKUP_PASSPHRASE','')
    require(re.fullmatch(r'[A-Za-z0-9._-]{32,8192}',token),'missing_destination_token')
    require(len(passphrase)>=16 and not any(c in passphrase for c in '\r\n\0'),'backup_passphrase_missing_or_weak')
    runner = Path(os.environ['RUNNER_TEMP']).resolve(strict=True)
    s = snapshot(lambda sql: remote_query(token,sql))
    require(digest(s)==EXPECTED,'snapshot_changed')
    require(not remote_query(token,'SELECT * FROM pragma_foreign_key_check'),'remote_foreign_keys')
    manifest = backup(s,passphrase,runner/'core-qa-encrypted',runner,EXPECTED)
    print('PASS verified Turso snapshot, local SQLite integrity and foreign keys, encrypted archive decrypt/restore and byte comparison')
    print('Backup:',json.dumps(manifest,sort_keys=True))

if __name__=='__main__':
    try: main()
    except Stop as e: print('STOP:',e); raise SystemExit(1)
    except Exception: print('STOP: unexpected_backup_error'); raise SystemExit(1)
