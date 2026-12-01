"""Phase 3: transparent peer matching, Rule of 40 projection and traceable evidence."""
import json,unittest
from unittest.mock import patch,MagicMock
from fastapi.testclient import TestClient
from api import app
import service,workspace

PROFILE={'revenue':100e6,'revenue_growth':.3,'operating_margin':-.15,'gross_margin':.75,'sales_marketing_ratio':.4,'rd_ratio':.25}
FLOW={'profile':PROFILE,'decisions':['sales_marketing_ratio','rd_ratio'],'proposed_ratios':{'sales_marketing_ratio':.45,'rd_ratio':.22},
      'objective':'growth','event_id':'all','question':'','use_ai':False}


class MatchExplanationTests(unittest.TestCase):
    def test_reasons_carry_shares_status_and_rationale(self):
        r=service.similar({'profile':PROFILE,'limit':3})
        for item in r['items']:
            m=item['match']
            self.assertAlmostEqual(sum(x['share_of_distance'] for x in m['reasons']),1.0)
            self.assertEqual(len(m['measure_status']),len(r['features_used']))
            self.assertEqual(sorted(m['observed_measures']+m['missing_measures']),sorted(x['label'] for x in m['measure_status']))
            self.assertIn('later outcomes were not used',m['rationale'])
            self.assertIn(item['period_end'],m['rationale'])
            # The rationale names the two closest measures, which are the first reasons.
            self.assertIn(m['reasons'][0]['label'].lower().replace(' (log scale)',''),m['rationale'])

    def test_missing_measures_are_reported_as_missing(self):
        weights={'log_revenue':1,'revenue_growth':1,'operating_margin':1,'gross_margin':1,'sales_marketing_ratio':1,'rd_ratio':1}
        r=service.similar({'profile':PROFILE,'weights':weights,'limit':50,'stage_only':False})
        partial=[x for x in r['items'] if x['match']['missing_measures']]
        for item in partial:
            observed=[s for s in item['match']['measure_status'] if s['observed']]
            self.assertEqual(len(observed),len(item['match']['reasons']))
            self.assertIn(f"{len(observed)} of 6 selected measures observed",item['match']['rationale'])


class ProjectionTests(unittest.TestCase):
    def test_rule_of_40_holds_revenue_and_growth_fixed(self):
        p=workspace.projection(PROFILE,{'sales_marketing_ratio':.45,'rd_ratio':.22})
        self.assertAlmostEqual(p['current_rule_of_40'],15.0)
        self.assertAlmostEqual(p['spend_shift_pp'],2.0)
        self.assertAlmostEqual(p['projected_operating_margin'],-.17)
        self.assertAlmostEqual(p['projected_rule_of_40'],13.0)
        self.assertAlmostEqual(p['budget_shift_total'],2e6)
        self.assertIn('Not a forecast',p['note'])


class EvidenceTraceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.result=TestClient(app).post('/api/workspace/analyze',json=FLOW).json()

    def test_every_highlight_cites_existing_evidence(self):
        ids={e['id'] for e in self.result['evidence_index']}
        self.assertEqual(len(ids),len(self.result['evidence_index']),'Evidence IDs must be unique')
        self.assertTrue(self.result['highlights'])
        for h in self.result['highlights']:
            self.assertTrue(h['evidence'],h['text'])
            self.assertTrue(set(h['evidence'])<=ids,h)

    def test_index_covers_peers_regressions_groups_and_budget(self):
        ids={e['id'] for e in self.result['evidence_index']}
        self.assertTrue({'P1','R40','SM-BUDGET','SM-ADJ','SM-UNADJ','SM-INC','SM-HELD','SM-RED','RD-ADJ'}<=ids)
        peer=next(e for e in self.result['evidence_index'] if e['id']=='P1')
        self.assertEqual(peer['row_id'],self.result['peers']['items'][0]['row_id'])
        self.assertTrue(peer['source_url'].startswith('https://www.sec.gov/'))

    def test_regression_evidence_states_whether_range_crosses_zero(self):
        rel=self.result['decisions'][0]['relationship']['adjusted']
        detail=next(e for e in self.result['evidence_index'] if e['id']=='SM-ADJ')['detail']
        lo,hi=rel['ci95_pp']
        self.assertIn('crosses zero' if lo<=0<=hi else 'excludes zero',detail)

    def test_attach_citations_drops_unknown_and_flags_unsupported(self):
        parsed={'headline':'Spend carefully','headline_evidence':['P1','FAKE'],
                'decision_notes':[{'metric':'sales_marketing_ratio','finding':'Supported','finding_evidence':['SM-ADJ','SM-ADJ'],
                                   'tradeoff':'Invented','tradeoff_evidence':['NOPE'],'next_test':'','next_test_evidence':[]}],'next_questions':None}
        out=workspace.attach_citations(parsed,['P1','SM-ADJ'])
        self.assertEqual(out['headline_evidence'],['P1'])
        note=out['decision_notes'][0]
        self.assertEqual(note['finding_evidence'],['SM-ADJ'])
        self.assertEqual(note['tradeoff_evidence'],[])
        self.assertEqual(note['unsupported'],['tradeoff'])
        self.assertFalse(out['unsupported_headline'])
        self.assertEqual(out['next_questions'],[])

    def test_ai_must_cite_from_the_evidence_index(self):
        reply={'headline':'Sales spending shows a weak link once controls are added.','headline_evidence':['SM-ADJ'],
               'decision_notes':[{'metric':'sales_marketing_ratio','finding':'Adjusted estimate crosses zero.','finding_evidence':['SM-ADJ'],
                                  'tradeoff':'Margin falls with spend.','tradeoff_evidence':['R40','SM-BUDGET'],
                                  'next_test':'Check peers.','next_test_evidence':['P1']}],'next_questions':['What about R&D?']}
        resp=MagicMock();resp.json.return_value={'status':'completed','output':[{'type':'message','content':[{'type':'output_text','text':json.dumps(reply)}]}]}
        with patch('workspace.reasoning.load_config',return_value={'OPENAI_API_KEY':'test-secret','OPENAI_MODEL':'test-model'}),patch('workspace.httpx.Client') as client:
            client.return_value.__enter__.return_value.post.return_value=resp
            r=TestClient(app).post('/api/workspace/analyze',json={**FLOW,'use_ai':True})
        self.assertEqual(r.status_code,200,r.text)
        body=r.json();self.assertNotIn('test-secret',r.text)
        sent=client.return_value.__enter__.return_value.post.call_args.kwargs['json']
        schema=sent['text']['format']['schema']
        allowed=schema['properties']['headline_evidence']['items']['enum']
        self.assertEqual(allowed,[e['id'] for e in body['evidence_index']])
        note_schema=schema['properties']['decision_notes']['items']
        self.assertTrue({'finding_evidence','tradeoff_evidence','next_test_evidence'}<=set(note_schema['required']))
        self.assertIn('evidence_index',json.loads(sent['input']))
        note=body['analyst']['decision_notes'][0]
        self.assertEqual(note['tradeoff_evidence'],['R40','SM-BUDGET']);self.assertEqual(note['unsupported'],[])


class PageShellTests(unittest.TestCase):
    def test_every_page_uses_the_shared_shell(self):
        c=TestClient(app)
        for page in ['/','/strategy','/advanced']:
            html=c.get(page).text
            self.assertIn('/static/shell.css',html);self.assertIn('/static/shell.js',html);self.assertIn('/static/evidence.js',html)
        for asset in ['shell.css','shell.js','evidence.js']:self.assertEqual(c.get('/static/'+asset).status_code,200)


class BridgeReceiverTests(unittest.TestCase):
    def test_pages_load_the_model_bridge_and_accept_small_revenue(self):
        c=TestClient(app)
        for page in ['/strategy','/advanced']:self.assertIn('/static/bridge.js',c.get(page).text)
        js=c.get('/static/bridge.js').text
        # Only the financial model app's local origins are trusted, and the sender must be the opener.
        self.assertIn("'http://127.0.0.1:8000'",js);self.assertIn('e.source!==window.opener',js)
        self.assertNotIn('localStorage',js)
        small=c.post('/api/similar-companies',json={'profile':{'revenue':7406,'revenue_growth':2.14,'gross_margin':.78,'operating_margin':.39,'sales_marketing_ratio':.24}})
        self.assertEqual(small.status_code,200,small.text);self.assertTrue(small.json()['items'])
