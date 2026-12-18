"""Exact migration, disposable in-memory SQLite; synthetic payment evidence only.
No real payment authorization, provider calls, D1/Workerd or customer data.
"""
import hashlib, json, pathlib, re, sqlite3, unittest
ROOT=pathlib.Path(__file__).resolve().parents[2]
SQL=(ROOT/'commercial/billing/migrations/0001_dana_commercial.sql').read_bytes()
if hashlib.sha1(b'blob '+str(len(SQL)).encode()+b'\0'+SQL).hexdigest()!='983c4b561c0ef7b08ec576ed65ab777b7a27e95e':raise RuntimeError('migration hash mismatch')
SELECTOR=(ROOT/'evaluation/core-agent-commercial-lot-selection.mjs').read_bytes()
if hashlib.sha1(b'blob '+str(len(SELECTOR)).encode()+b'\0'+SELECTOR).hexdigest()!='8dbc8a56ffd7cd6e884b496038b3e9d6a3d48038':raise RuntimeError('selector hash mismatch')
HOLD_SQL=re.search(r"if\(schema==='commercial-v1'\)return `([^`]+)`",SELECTOR.decode()).group(1)
NOW=1796904000000; PERIOD=2592000000; OWNER='100001'; DIGEST='a'*64
class FullSchema(unittest.TestCase):
 def setUp(self):
  self.db=sqlite3.connect(':memory:');self.db.row_factory=sqlite3.Row;self.db.execute('PRAGMA foreign_keys=ON');self.db.executescript(SQL.decode())
 def tearDown(self): self.db.close()
 def x(self,q,*p):return self.db.execute(q,p)
 def count(self,t):return self.x(f'SELECT count(*) FROM {t}').fetchone()[0]
 def reserve(self,i='basic',owner=OWNER,sku='basic',at=NOW,upgrade=False):
  price,amount,units=(3990000,73381,500000) if sku=='basic' else (9990000,183727,2000000)
  cat='official-20261209-v1'
  if upgrade:price,amount,cat=6000000,110346,'upgrade-pro-20261212-v1'
  self.x('INSERT INTO dana_review_invoice VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',i,owner,sku,'attempt-'+i,'merchant','client','hosted',cat,price,amount,units,'18391',at,at+900000,None,None)
  return self.x('SELECT * FROM dana_review_invoice WHERE invoice_id=?',i).fetchone()
 def notice(self,i):
  at=i['issued_ms']; inv=i['invoice_id']; ref='ref-'+inv
  self.x('INSERT INTO dana_review_create_dispatch VALUES(?,?,?,?,?,?,?)',inv,i['owner_id'],'merchant','client','ext-'+inv,DIGEST,at)
  self.x('INSERT INTO dana_review_create_observation VALUES(?,?,?,?)',inv,ref,DIGEST,at)
  self.x('INSERT INTO dana_commercial_notice VALUES(?,?,?,?,?,?,?,?)',inv,'merchant','client',i['attempt_id'],ref,i['amount_idr'],DIGEST,at)
  self.x('INSERT INTO dana_production_review_claim VALUES(?,?,?,?,?)','merchant',i['attempt_id'],ref,inv,i['amount_idr'])
  self.db.commit()
 def settle(self,i,starts=None,wrong_grant=False,proof=True):
  inv=i['invoice_id'];at=i['issued_ms'];ref='ref-'+inv;starts=at if starts is None else starts
  ev=dict(commercialEntitlement=False,authorization='not_granted',invoiceId=inv,merchantId='merchant',attemptId=i['attempt_id'],providerReference=ref,amountIdr=i['amount_idr'],ownerId=i['owner_id'],sku=i['sku'],clientId='client',mode='hosted',catalogVersion=i['catalog_version'],issuedMs=at,expiresMs=i['expires_ms'],paidAtMs=at)
  with self.db:
   self.x('INSERT INTO dana_production_review_candidate VALUES(?,?,?,?,?)',inv,'merchant',i['attempt_id'],ref,json.dumps(ev))
   if proof:self.x('INSERT INTO dana_commercial_payment_proof VALUES(?,?,?,?,?,?)',inv,DIGEST,'b'*64,at,at,'dana-production-signed-notify-query')
   self.x('INSERT INTO dana_review_settlement VALUES(?,?,?,?,?)',inv,'merchant',ref,i['owner_id'],i['sku'])
   self.x('INSERT INTO dana_review_grant VALUES(?,?,?,?,?,?)',inv,i['owner_id'],i['grant_units']+int(wrong_grant),starts,starts+PERIOD,at)
 def seed(self,**kw):i=self.reserve(**kw);self.notice(i);self.settle(i);return i
 def hold(self,r='agent:r',at=NOW+1,owner=OWNER,units=10):
  quote=json.dumps(dict(provider='openai-responses',model='model',version='v1',modality='text',maxUnitsCost=units))
  return self.x(HOLD_SQL,r,'model','v1',quote,units,at,owner,at,at,units).rowcount
 def outcome(self,r='agent:r',i='basic',at=NOW+2,kind='measured',units=3,receipt='receipt'):
  return self.x('INSERT INTO dana_review_meter_outcome VALUES(?,?,?,?,?,?,?,?)',r,i,OWNER,'openai-responses',receipt,kind,units,at)
 def bal(self,i='basic'):return tuple(self.x('SELECT spent_units,held_units FROM dana_review_meter_balance WHERE invoice_id=?',i).fetchone())
 def upgrade(self,at=NOW+1000):
  with self.db:
   self.x('INSERT INTO dana_commercial_upgrade_offers VALUES(?,?,?,?,?,?,?,?,?,?)','offer','basic',OWNER,'merchant','client',500000,110346,6000000,at,at+120000)
   self.x('INSERT INTO dana_commercial_upgrade_orders VALUES(?,?,?)','pro','offer',at)
   i=self.reserve(i='pro',sku='pro',at=at,upgrade=True)
  return i
 def test_01_install_and_identity(self):
  self.assertEqual(tuple(self.x('SELECT * FROM bor_commercial_identity').fetchone()),(1,'bor-dana-commercial-v1',1));self.assertEqual(self.x('PRAGMA integrity_check').fetchone()[0],'ok');self.assertEqual(self.x('PRAGMA foreign_key_check').fetchall(),[])
  with self.assertRaises(sqlite3.IntegrityError):self.x("UPDATE bor_commercial_identity SET service='x'")
 def test_02_dirty_install_refused(self):
  d=sqlite3.connect(':memory:');self.addCleanup(d.close);d.execute('CREATE TABLE existing_customer_data(id INTEGER)')
  with self.assertRaises(sqlite3.IntegrityError):d.executescript(SQL.decode())
 def test_03_proof_fence(self):
  i=self.reserve();self.notice(i)
  with self.assertRaisesRegex(sqlite3.IntegrityError,'commercial settlement proof required'):self.settle(i,proof=False)
  self.assertEqual([self.count(t) for t in ['dana_review_settlement','dana_review_grant','dana_ledger_receipt','dana_production_review_candidate']],[0]*4)
 def test_04_atomic_grant_failure_and_retry(self):
  i=self.reserve();self.notice(i)
  with self.assertRaisesRegex(sqlite3.IntegrityError,'grant mismatch'):self.settle(i,wrong_grant=True)
  self.assertEqual([self.count(t) for t in ['dana_production_review_candidate','dana_commercial_payment_proof','dana_review_settlement','dana_review_grant','dana_ledger_receipt']],[0]*5)
  self.settle(i);self.assertEqual(self.count('dana_ledger_receipt'),1);self.assertEqual(self.x('SELECT grant_units FROM bor_commercial_credit_lots').fetchone()[0],500000)
  with self.assertRaises(sqlite3.IntegrityError):self.settle(i)
  self.assertEqual(self.count('dana_review_grant'),1)
 def test_05_upgrade_and_replaced_lot(self):
  self.seed();i=self.upgrade();at=i['issued_ms']
  with self.assertRaisesRegex(sqlite3.IntegrityError,'meter hold not eligible'):self.hold(at=at)
  self.notice(i);self.settle(i);self.assertEqual(self.x("SELECT ends_ms FROM bor_commercial_credit_lots WHERE order_id='basic'").fetchone()[0],at)
  self.assertEqual(self.hold(at=at),1);self.assertEqual(self.bal(),(0,0));self.assertEqual(self.bal('pro'),(0,10))
 def test_06_renewal_future_period_and_owner(self):
  self.seed();i=self.reserve(i='renewal',at=NOW+1000);self.notice(i);self.settle(i,starts=NOW+PERIOD)
  self.assertEqual(self.hold(owner='999999'),0);self.hold(r='early',at=NOW+1);self.assertEqual(self.bal(),(0,10));self.assertEqual(self.bal('renewal'),(0,0));self.hold(r='next',at=NOW+PERIOD);self.assertEqual(self.bal('renewal'),(0,10))
 def test_07_exact_debit_replay(self):
  self.seed();self.hold();self.outcome();self.assertEqual(self.bal(),(3,0))
  with self.assertRaises(sqlite3.IntegrityError):self.outcome()
  self.assertEqual(self.bal(),(3,0))
 def test_08_expiry_retains_hold(self):
  self.seed();self.hold(at=NOW+PERIOD-1);self.assertEqual(self.hold(r='late',at=NOW+PERIOD),0)
  with self.assertRaisesRegex(sqlite3.IntegrityError,'usage not eligible'):self.outcome(at=NOW+PERIOD)
  self.assertEqual(self.bal(),(0,10));self.assertEqual(self.count('dana_review_meter_outcome'),0)
 def test_09_reversal_retains_hold(self):
  self.seed();self.hold();self.x('INSERT INTO dana_ledger_reversal VALUES(?,?,?,?,?,?)','basic','event','refund',73381,NOW+2,0)
  with self.assertRaises(sqlite3.IntegrityError):self.outcome(at=NOW+3)
  self.assertEqual(self.bal(),(0,10));self.assertEqual(self.count('dana_review_meter_outcome'),0)
 def test_10_no_charge_evidence_row_only(self):
  self.seed();self.hold();self.outcome(at=NOW+PERIOD,kind='verified_no_charge',units=0);self.assertEqual(self.bal(),(0,0));self.assertEqual(self.count('dana_review_usage'),0)
 def test_11_direct_usage_denied(self):
  self.seed();self.hold()
  with self.assertRaisesRegex(sqlite3.IntegrityError,'meter outcome required'):self.x('INSERT INTO dana_review_usage VALUES(?,?,?,?,?)','agent:r','basic',OWNER,3,NOW+2)
  self.assertEqual(self.bal(),(0,10))
 def test_12_upgrade_blocked_by_hold(self):
  self.seed();self.hold();self.db.commit();
  with self.assertRaisesRegex(sqlite3.IntegrityError,'upgrade offer changed'):self.upgrade()
  self.assertEqual(self.count('dana_commercial_upgrade_orders'),0);self.assertEqual(self.bal(),(0,10))
if __name__=='__main__':unittest.main(verbosity=2)
