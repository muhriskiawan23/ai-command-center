"""Local-only focused migration probe. Run from any directory with Python 3."""
import sqlite3, pathlib, hashlib
root=pathlib.Path(__file__).resolve().parents[2]
sources=[('evaluation/core-task-budget-reservation.sql','dcc98190425c58f6051466e5338ba6d24769f1dc'),('evaluation/core-agent-budget-bindings.sql','5707f788ad8a079c14b8374e6fc0f0ce138d9b00'),('evaluation/core-agent-commercial-coordination.sql','6f84df5d9b1527a77ce729e59c9d8da4ad0bc546'),('evaluation/reconciliation/core-agent-commercial-no-replace.sql','7412f97b28555f895aa9c73392fc990be5c8c81f')]
sql=[]
for path,expected in sources:
    data=(root/path).read_bytes()
    assert hashlib.sha1(b'blob '+str(len(data)).encode()+b'\0'+data).hexdigest()==expected,path
    sql.append(data.decode())
base='''CREATE TABLE users (id TEXT PRIMARY KEY,email TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',picture TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE core_workspaces (id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 180),created_at INTEGER NOT NULL,UNIQUE(user_id,id));
CREATE TABLE core_tasks (id TEXT PRIMARY KEY NOT NULL,user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,request_id TEXT NOT NULL,created_at INTEGER NOT NULL,FOREIGN KEY(user_id,workspace_id) REFERENCES core_workspaces(user_id,id) ON DELETE CASCADE,UNIQUE(user_id,workspace_id,id),UNIQUE(user_id,workspace_id,request_id));
CREATE TABLE core_task_journals (user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,plan_json TEXT NOT NULL CHECK(length(plan_json)<=65536),revision INTEGER NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 512),PRIMARY KEY(user_id,workspace_id,task_id),FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE);
CREATE TABLE core_action_approvals (user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,task_id TEXT NOT NULL,approval_id TEXT NOT NULL,proposal_digest TEXT NOT NULL CHECK(length(proposal_digest)=64 AND proposal_digest NOT GLOB '*[^0-9a-f]*'),issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL CHECK(expires_at>issued_at),consumed_at INTEGER CHECK(consumed_at>=issued_at AND consumed_at<expires_at),PRIMARY KEY(user_id,workspace_id,task_id,approval_id),FOREIGN KEY(user_id,workspace_id,task_id) REFERENCES core_tasks(user_id,workspace_id,id) ON DELETE CASCADE);'''
D='a'*64; E='b'*64
def open_db(patched):
    db=sqlite3.connect(':memory:')
    db.executescript('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF;'+base)
    db.execute("INSERT INTO users VALUES('u','qa@example.invalid','','',0,0)")
    db.execute("INSERT INTO core_workspaces VALUES('w','u','Synthetic',0)")
    db.execute("INSERT INTO core_tasks VALUES('t','u','w','r',0)")
    db.execute("INSERT INTO core_task_journals VALUES('u','w','t','[]',2)")
    db.execute("INSERT INTO core_action_approvals VALUES('u','w','t','a',?,0,10000,NULL)",(D,))
    db.commit()
    before=db.execute('SELECT * FROM core_task_journals').fetchall()
    db.executescript('BEGIN;\n'+'\n'.join(sql if patched else sql[:3])+'\nCOMMIT;')
    assert db.execute('SELECT * FROM core_task_journals').fetchall()==before
    assert db.execute('PRAGMA foreign_key_check').fetchall()==[]
    db.execute("INSERT INTO core_task_budget_reservations VALUES('u','w','t','s',2,'op',?,'2026-12-16','openai','m',10,'marker','v',?)",(D,D))
    db.execute("INSERT INTO core_agent_budget_bindings VALUES('op','u','w','t','a',?,10,10)",(D,))
    rows=[('intents',('op','u','w','t','run','req',D,D,100)),('hold_pins',('op','invoice',D)),('settlement_intents',('op','resp','receipt',D,10,100)),('settlement_acks',('op',D)),('cancel_intents',('op',2,D,'cancel-receipt',100)),('cancel_acks',('op',D))]
    for suffix,row in rows:
        db.execute(f'INSERT INTO core_agent_commercial_{suffix} VALUES('+','.join('?' for _ in row)+')',row)
    return db,rows
db,rows=open_db(False)
db.execute('INSERT OR REPLACE INTO core_agent_commercial_intents VALUES(?,?,?,?,?,?,?,?,?)',('op','u','w','t','other-run','req',D,D,100))
assert db.execute('SELECT run_id FROM core_agent_commercial_intents').fetchone()==('other-run',)
print('NEGATIVE CONTROL: immutable intent changed with recursive_triggers OFF')
db.close()
db,rows=open_db(True)
for suffix,row in rows:
    table='core_agent_commercial_'+suffix
    before=db.execute('SELECT * FROM '+table).fetchall()
    changed=list(row); changed[-1]=101 if isinstance(changed[-1],int) else E
    placeholders=','.join('?' for _ in row)
    db.execute(f'INSERT OR REPLACE INTO {table} VALUES({placeholders})',changed)
    assert db.execute('SELECT * FROM '+table).fetchall()==before
    db.execute(f'INSERT OR IGNORE INTO {table} VALUES({placeholders})',row)
    assert db.execute('SELECT * FROM '+table).fetchall()==before
    print('PASS same-key replacement and retry:',suffix)
for suffix,idx in [('intents',5),('settlement_intents',1),('settlement_intents',2),('cancel_intents',3)]:
    row=list(dict(rows)[suffix]);row[0]='other-op'
    # For settlement test isolate each alternate unique constraint.
    if suffix=='settlement_intents': row[3-idx]='alternate'
    table='core_agent_commercial_'+suffix
    before=db.execute('SELECT * FROM '+table).fetchall()
    db.execute(f'INSERT OR REPLACE INTO {table} VALUES('+','.join('?' for _ in row)+')',row)
    assert db.execute('SELECT * FROM '+table).fetchall()==before
    print('PASS alternate unique collision:',suffix,idx)
assert db.execute('PRAGMA foreign_key_check').fetchall()==[]
print('PASS foreign key integrity and existing journal preserved')
db.close()
