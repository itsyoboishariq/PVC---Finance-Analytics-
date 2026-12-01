"""Phase 4 part 2: saved workspaces, executive overview and brief."""
import json,shutil,tempfile,unittest
from fastapi.testclient import TestClient
from api import make_app
from database import DB
import overview

INPUTS={'name':'Base','revenue':100,'growth':30,'margin':-15,'gross':75,'sales':40,'rd':25,'salesOn':True,'salesTarget':45,
        'rdOn':True,'rdTarget':22,'objective':'growth','context':'all','question':''}
FLOW={'profile':{'revenue':100e6,'revenue_growth':.3,'operating_margin':-.15,'gross_margin':.75,'sales_marketing_ratio':.4,'rd_ratio':.25},
      'decisions':['sales_marketing_ratio','rd_ratio'],'proposed_ratios':{'sales_marketing_ratio':.45,'rd_ratio':.22}}


class WorkspaceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir=tempfile.mkdtemp()
        cls.c=TestClient(make_app(DB,cls.dir))
        cls.evidence=cls.c.post('/api/workspace/analyze',json=FLOW).json()
    @classmethod
    def tearDownClass(cls):shutil.rmtree(cls.dir,ignore_errors=True)

    def make(self,**extra):
        r=self.c.post('/api/workspaces',json={'name':'Base Case','inputs':INPUTS,**extra});self.assertEqual(r.status_code,201,r.text);return r.json()

    def test_crud_tags_and_listing(self):
        w=self.make(tags=['Board',' board ','q3'],notes='First pass')
        self.assertEqual(w['tags'],['Board','q3']);self.assertRegex(w['id'],r'^[a-f0-9]{32}$')
        self.assertEqual(self.c.get('/api/workspaces/'+w['id']).json()['notes'],'First pass')
        upd=self.c.put('/api/workspaces/'+w['id'],json={'name':'Aggressive GTM','tags':['gtm'],'inputs':{**INPUTS,'salesTarget':55}})
        self.assertEqual(upd.status_code,200,upd.text);self.assertEqual(upd.json()['created_at'],w['created_at'])
        listed={i['id']:i for i in self.c.get('/api/workspaces').json()['items']}
        self.assertEqual(listed[w['id']]['name'],'Aggressive GTM')
        self.assertEqual(self.c.delete('/api/workspaces/'+w['id']).status_code,200)
        self.assertEqual(self.c.get('/api/workspaces/'+w['id']).status_code,404)

    def test_stores_levers_context_evidence_pins_and_ai_notes(self):
        ev={**self.evidence,'analyst':{'headline':'Weak link','headline_evidence':['SM-ADJ'],'decision_notes':[
            {'metric':'sales_marketing_ratio','finding':'Crosses zero','finding_evidence':['SM-ADJ'],'tradeoff':'Margin','tradeoff_evidence':['R40'],'next_test':'','next_test_evidence':[]}],'next_questions':[]}}
        w=self.make(inputs={**INPUTS,'context':'rates'},evidence=ev,pinned_evidence=['SM-ADJ','P1'])
        saved=self.c.get('/api/workspaces/'+w['id']).json()
        self.assertEqual(saved['inputs']['context'],'rates');self.assertEqual(saved['inputs']['salesTarget'],45)
        self.assertEqual(saved['pinned_evidence'],['SM-ADJ','P1'])
        self.assertEqual(saved['evidence']['analyst']['headline'],'Weak link')
        self.assertTrue(saved['evidence']['highlights'] and saved['evidence']['evidence_index'])
        # Compacted: no regression rows, at most 5 example rows per action group, small file.
        self.assertNotIn('rows',saved['evidence']['decisions'][0]['relationship'])
        self.assertTrue(all(len(g['rows'])<=5 for g in saved['evidence']['decisions'][0]['strategies']['groups']))
        self.assertLess(len(json.dumps(saved['evidence'])),len(json.dumps(self.evidence))/5)

    def test_validation(self):
        bad=[{'name':'','inputs':INPUTS},{'name':'x','inputs':{**INPUTS,'revenue':0}},{'name':'x','inputs':{**INPUTS,'context':'mars'}},
             {'name':'x','inputs':INPUTS,'pinned_evidence':['<script>']},{'name':'x','inputs':INPUTS,'tags':['t']*11},
             {'name':'x','inputs':INPUTS,'unexpected':1},{'name':'x','inputs':INPUTS,'evidence':{'decisions':'nope'}}]
        for body in bad:self.assertEqual(self.c.post('/api/workspaces',json=body).status_code,422,body)
        for wid in ['../etc/passwd','..%2F..%2Fapi','ABC','0'*31]:self.assertEqual(self.c.get('/api/workspaces/'+wid).status_code,404)

    def test_duplicate_export_import_roundtrip(self):
        w=self.make(tags=['base'],evidence=self.evidence,pinned_evidence=['R40'])
        dup=self.c.post(f"/api/workspaces/{w['id']}/duplicate").json()
        self.assertEqual(dup['name'],'Base Case (copy)');self.assertNotEqual(dup['id'],w['id'])
        named=self.c.post(f"/api/workspaces/{w['id']}/duplicate",json={'name':'Conservative Runway'}).json()
        self.assertEqual(named['name'],'Conservative Runway')
        exp=self.c.get(f"/api/workspaces/{w['id']}/export")
        self.assertIn('attachment',exp.headers['content-disposition'])
        data=exp.json();self.assertEqual(data['format'],'saas-lab-workspace');self.assertNotIn('id',data['workspace'])
        imp=self.c.post('/api/workspaces/import',json=data);self.assertEqual(imp.status_code,201,imp.text)
        got=imp.json();self.assertEqual(got['name'],'Base Case (imported)');self.assertEqual(got['pinned_evidence'],['R40'])
        self.assertEqual(got['inputs'],w['inputs'])
        self.assertEqual(self.c.post('/api/workspaces/import',json={'format':'other'}).status_code,422)
        self.assertEqual(self.c.post('/api/workspaces/import',json={**data,'version':99}).status_code,422)
        self.assertEqual(self.c.post('/api/workspaces/import',json={**data,'workspace':{**data['workspace'],'inputs':{**INPUTS,'gross':500}}}).status_code,422)

    def test_overview_kpis_matrix_and_risks(self):
        w=self.make(attainment={'months':4,'revenue_actual':500,'revenue_forecast':600,'red':3,'amber':1,'through':'M4'},pinned_evidence=['SM-ADJ'])
        ov=self.c.get(f"/api/workspaces/{w['id']}/overview").json()
        k=ov['kpis']
        self.assertAlmostEqual(k['rule_of_40']['baseline'],15);self.assertAlmostEqual(k['rule_of_40']['proposed'],13)
        self.assertAlmostEqual(k['net_budget_shift']['total'],2e6)
        self.assertEqual({b['metric']:round(b['amount']) for b in k['net_budget_shift']['by_lever']},{'sales_marketing_ratio':5000000,'rd_ratio':-3000000})
        self.assertIn(k['peer_alignment']['label'],['Strong','Moderate','Weak']);self.assertEqual(k['peer_alignment']['peers'],8)
        self.assertAlmostEqual(k['forecast_attainment']['revenue_attainment'],500/600);self.assertEqual(k['forecast_attainment']['status'],'red')
        sm,rd=ov['matrix']
        self.assertEqual(sm['outcomes']['action'],'increased');self.assertEqual(rd['outcomes']['action'],'reduced')
        self.assertTrue(sm['risks']);self.assertIn('crosses zero',' '.join(sm['risks']))
        self.assertTrue(any('of forecast' in r for r in ov['risks']))
        self.assertEqual([e['id'] for e in ov['key_evidence']],['SM-ADJ'])
        # No AI notes saved, none shown.
        self.assertIsNone(ov['analyst'])

    def test_overview_recomputes_numbers_and_flags_stale_ai_notes(self):
        tampered={**self.evidence,'projection':{**self.evidence['projection'],'projected_rule_of_40':99},
                  'analyst':{'headline':'x','headline_evidence':['P1','FAKE'],'decision_notes':[],'next_questions':[]}}
        w=self.make(inputs={**INPUTS,'salesTarget':50},evidence=tampered)
        ov=self.c.get(f"/api/workspaces/{w['id']}/overview").json()
        self.assertAlmostEqual(ov['kpis']['rule_of_40']['proposed'],8)  # recomputed: 15 - (10 - 3)
        self.assertEqual(ov['analyst']['headline_evidence'],['P1'])
        self.assertTrue(ov['stale_saved_analysis'])

    def test_brief_and_pages(self):
        w=self.make(tags=['board'],notes='Discuss | Q3')
        b=self.c.get(f"/api/workspaces/{w['id']}/brief")
        self.assertEqual(b.status_code,200);self.assertIn('text/markdown',b.headers['content-type'])
        for text in ['# Executive brief: Base Case','| Rule of 40 (baseline → proposed) | 15.0 → 13.0 |','## Decision matrix','Sales & marketing','No actuals linked','Discuss / Q3','## Limitations']:
            self.assertIn(text,b.text)
        for page in ['/','/strategy','/advanced','/overview']:
            r=self.c.get(page);self.assertEqual(r.status_code,200);self.assertEqual(r.headers.get('cache-control'),'no-cache')
        self.assertIn('/static/overview.js',self.c.get('/overview').text)

    def test_helpers(self):
        self.assertEqual(overview.percentile_rank([1,2,3,4],3),.625)
        self.assertIsNone(overview.percentile_rank([],1))
        self.assertEqual([overview.alignment_label(v) for v in (.3,.8,1.5,None)],['Strong','Moderate','Weak','No peers'])
        self.assertEqual([overview.attainment_status(v) for v in (.85,.92,1.0,1.2,None)],['red','amber','green','amber','none'])
