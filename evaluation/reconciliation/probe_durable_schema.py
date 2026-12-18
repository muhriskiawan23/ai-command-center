"""Exact SQL migration; file-backed SQLite concurrency rehearsal, no live services."""
import concurrent.futures, pathlib, sqlite3, tempfile, threading, unittest
import probe_full_schema as full
SQL,NOW,OWNER,PERIOD=full.SQL,full.NOW,full.OWNER,full.PERIOD

class DurableSchema(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
  self.path=pathlib.Path(self.tmp.name)/'isolated.sqlite'
  self.f=full.FullSchema(); self.f.db=self.connect(); self.f.db.executescript(SQL.decode()); self.f.seed(); self.f.db.commit()
  self.addCleanup(lambda:self.f.db.close())
 def connect(self):
  d=sqlite3.connect(self.path,timeout=5);d.row_factory=sqlite3.Row;d.execute('PRAGMA foreign_keys=ON');return d
 def peer(self):
  f=full.FullSchema();f.db=self.connect();return f
 def reopen(self):self.f.db.close();self.f.db=self.connect()
 def race(self,fn):
  barrier=threading.Barrier(2)
  def run(i):
   p=self.peer()
   try:
    barrier.wait(timeout=5)
    with p.db:fn(p,i)
    return 'committed'
   except sqlite3.IntegrityError:return 'rejected'
   finally:p.db.close()
  with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:return list(pool.map(run,range(2)))
 def test_concurrent_capacity(self):
  # Hold SQL returns zero rows rather than throwing when capacity is exhausted.
  def action(p,i):
   if p.hold(r=f'agent:hold{i}',units=300000)!=1:raise sqlite3.IntegrityError('no available lot')
  self.assertCountEqual(self.race(action),['committed','rejected']);self.reopen();self.assertEqual(self.f.bal(),(0,300000));self.assertEqual(self.f.count('dana_review_meter_hold'),1)
 def test_concurrent_identical_outcome(self):
  self.f.hold();self.f.db.commit()
  self.assertCountEqual(self.race(lambda p,i:p.outcome()),['committed','rejected']);self.reopen();self.assertEqual(self.f.bal(),(3,0));self.assertEqual(self.f.count('dana_review_usage'),1)
 def test_uncommitted_debit_disappears_after_close(self):
  self.f.hold();self.f.db.commit();self.f.outcome();self.assertEqual(self.f.bal(),(3,0));self.reopen();self.assertEqual(self.f.bal(),(0,10));self.assertEqual(self.f.count('dana_review_meter_outcome'),0)
  self.f.outcome();self.f.db.commit();self.reopen();self.assertEqual(self.f.bal(),(3,0))
 def test_upgrade_race_with_hold(self):
  def action(p,i):
   if i==0:
    if p.hold(at=NOW+1000)!=1:raise sqlite3.IntegrityError('no hold')
   else:p.upgrade()
  self.assertCountEqual(self.race(action),['committed','rejected']);self.reopen();self.assertEqual(self.f.count('dana_review_meter_hold')+self.f.count('dana_commercial_upgrade_orders'),1)
 def test_restart_retains_expired_hold(self):
  self.f.hold(at=NOW+PERIOD-1);self.f.db.commit();self.reopen()
  with self.assertRaises(sqlite3.IntegrityError):self.f.outcome(at=NOW+PERIOD)
  self.assertEqual(self.f.bal(),(0,10));self.assertEqual(self.f.count('dana_review_meter_outcome'),0);self.assertEqual(self.f.x('PRAGMA integrity_check').fetchone()[0],'ok');self.assertEqual(self.f.x('PRAGMA foreign_key_check').fetchall(),[])
if __name__=='__main__':unittest.main(verbosity=2)
