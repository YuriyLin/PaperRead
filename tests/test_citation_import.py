import io
import json
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.parse import urlencode

from pypdf import PdfWriter
from easyread import citation_resolve, sources
from easyread.citations import graph_for
from easyread.library import Library
from easyread.server import Handler


def pdf(width):
    out = io.BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=width, height=80)
    writer.write(out)
    return out.getvalue()


class CitationImportTest(unittest.TestCase):
    def setUp(self):
        # The delayed index sync would outlive this test and open its database inside a later test's temp folder.
        sync = patch("easyread.research.index.schedule_sync")
        sync.start()
        self.addCleanup(sync.stop)
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.lib = Library(Path(self.tmp.name))
        self.origin, _ = self.lib.create_from_pdf(pdf(60), 'source.pdf')
        self.origin.update('paper', lambda p: p.update({'references':[{'id':'1', 'text':'A reference without an identifier.'}]}))
        self.fingerprint = graph_for(self.lib, self.origin.id)['references'][0]['fingerprint']
        self.jobs = Mock()
        self.handler = object.__new__(Handler)
        self.handler.app = types.SimpleNamespace(lib=self.lib, jobs=self.jobs)
        self.handler._json = lambda status, data: (status, data)

    def request(self, action, body, query=''):
        self.handler.path = '/api/p/' + self.origin.id + '/' + action + query
        self.handler._body = lambda: body
        return self.handler._post()

    def test_url_import_links_existing_or_new_pdf_and_reports_reverse_edge(self):
        self.lib.fetch = Mock(return_value=(pdf(70), 'paper.pdf', {'title_en':'A Target Research Paper'}))
        body = json.dumps({'ref':'https://example.org/paper', 'ref_id':'1', 'fingerprint':self.fingerprint}).encode()
        status, result = self.request('citation-import', body)
        self.assertEqual(status, 200)
        self.assertTrue(result['new'])
        self.assertNotIn('citation_error', result)
        self.assertEqual(graph_for(self.lib, self.origin.id)['references'][0]['target'], result['id'])
        self.assertEqual(graph_for(self.lib, result['id'])['cited_by'][0]['id'], self.origin.id)
        args, kwargs = self.jobs.enqueue.call_args
        self.assertEqual(args[0].id, result['id'])
        self.assertEqual(kwargs, {'translate_after': False, 'scope': None, 'read': False, 'model': '', 'overview': False})
        _, again = self.request('citation-import', body)
        self.assertEqual(again['id'], result['id'])
        self.assertFalse(again['new'])

    def test_translate_choice_applies_to_links_and_local_pdf_retries(self):
        self.lib.fetch = Mock(return_value=(pdf(72), 'target.pdf', {}))
        body = json.dumps({'ref':'https://example.org/target', 'translate':True,
                           'ref_id':'1', 'fingerprint':self.fingerprint}).encode()
        _, result = self.request('citation-import', body)
        self.assertEqual(result['translation'], 'queued')
        self.assertTrue(self.jobs.enqueue.call_args.kwargs['translate_after'])
        query = '?' + urlencode({'name':'target.pdf','ref_id':'1','fingerprint':self.fingerprint,'translate':'1'})
        ws = self.lib.ws(result['id'])
        ws.update('paper', lambda p: p['meta'].update(pages=[{'n':1}]))
        _, result = self.request('citation-import-pdf', pdf(72), query)
        self.assertEqual(result['translation'], 'queued')
        self.assertFalse(result['new'])
        self.assertTrue(self.jobs.enqueue.call_args.kwargs['translate_after'])

    def test_uploaded_pdf_is_linked_and_changed_reference_is_not_mislinked(self):
        query = '?' + urlencode({'name':'chosen.pdf','ref_id':'1','fingerprint':self.fingerprint})
        _, result = self.request('citation-import-pdf', pdf(75), query)
        self.assertEqual(graph_for(self.lib, self.origin.id)['references'][0]['target'], result['id'])
        self.origin.update('paper', lambda p: p['references'][0].update(text='An entirely different reference.'))
        self.assertIsNone(graph_for(self.lib, self.origin.id)['references'][0]['target'])
        _, later = self.request('citation-import-pdf', pdf(76), query)
        self.assertTrue(later['new'])
        self.assertIn('citation_error', later)
        self.assertIsNotNone(self.lib.ws(later['id']))
        self.assertIsNone(graph_for(self.lib, self.origin.id)['references'][0]['target'])

    def test_parse_citation_text_extracts_ids_title_author_and_year(self):
        acm = (
            "[1] Simone Antonelli, Danilo Avola, Luigi Cinque, Donato Crisostomi, Gian Luca Foresti. "
            "2022. Few-\nshot object detection: A survey. ACM Computing Surveys (CSUR) 54, 11s (2022), 1-37."
        )
        p1 = citation_resolve.parse_citation_text(acm)
        self.assertEqual(p1["year"], "2022")
        self.assertEqual(p1["first_author"], "antonelli")
        self.assertEqual(p1["title"], "Few-shot object detection: A survey")

        ieee = 'K. He, X. Zhang, S. Ren, and J. Sun, "Deep Residual Learning for Image Recognition," in CVPR, 2016.'
        p2 = citation_resolve.parse_citation_text(ieee)
        self.assertEqual(p2["title"], "Deep Residual Learning for Image Recognition")
        self.assertEqual(p2["year"], "2016")

        arx = "Alexey Bochkovskiy, Chien-Yao Wang. 2020. Yolov4: Optimal speed and accuracy. arXiv:2004.10934 (2020)."
        p3 = citation_resolve.parse_citation_text(arx)
        self.assertEqual(p3["arxiv"], "2004.10934")
        self.assertEqual(p3["year"], "2020")

    def test_explicit_arxiv_id_fetches_directly_without_search(self):
        text = "Alexey Bochkovskiy, Chien-Yao Wang. 2020. Yolov4: Optimal speed. arXiv:2004.10934 (2020)."
        with patch.object(sources, "fetch", return_value=(pdf(80), "2004.10934.pdf", {"arxiv": "arXiv:2004.10934"})) as fetch_mock, \
                patch.object(citation_resolve, "search_candidates") as search_mock:
            res = citation_resolve.resolve_citation(text)
        self.assertEqual(res["status"], "fetched")
        fetch_mock.assert_called_once_with("arXiv:2004.10934")
        search_mock.assert_not_called()

    def test_crossref_plus_arxiv_resolves_paywalled_acm_when_s2_fails(self):
        text = (
            "Simone Antonelli, Danilo Avola, Luigi Cinque. 2022. "
            "Few-shot object detection: A survey. ACM Computing Surveys 54, 11s (2022), 1-37."
        )
        cr_hit = [{
            "title": "Few-Shot Object Detection: A Survey",
            "authors": "Simone Antonelli, Danilo Avola, Luigi Cinque",
            "year": "2022",
            "venue": "ACM Computing Surveys",
            "doi": "10.1145/3519022",
            "arxiv": "",
            "pdf_url": "",
            "page_url": "https://doi.org/10.1145/3519022",
            "source": "Crossref",
        }]
        arx_hit = [{
            "title": "Few-Shot Object Detection: A Survey",
            "authors": "Simone Antonelli, Danilo Avola, Luigi Cinque",
            "year": "2021",
            "venue": "arXiv",
            "doi": "",
            "arxiv": "2104.00001",
            "pdf_url": "https://arxiv.org/pdf/2104.00001",
            "page_url": "https://arxiv.org/abs/2104.00001",
            "source": "arXiv",
        }]
        with patch.object(citation_resolve, "_search_crossref", return_value=cr_hit), \
                patch.object(citation_resolve, "_lookup_openalex_doi", return_value=None), \
                patch.object(citation_resolve, "_search_openalex", return_value=[]), \
                patch.object(citation_resolve, "_search_arxiv_title", return_value=arx_hit), \
                patch.object(sources, "s2_lookup", return_value=None), \
                patch.object(sources, "s2_search_title", return_value=None), \
                patch.object(sources, "fetch", return_value=(pdf(82), "2104.00001.pdf", {"arxiv": "arXiv:2104.00001"})):
            body = json.dumps({"citation_text": text, "ref_id": "1", "fingerprint": self.fingerprint}).encode()
            status, result = self.request("citation-import", body)
        self.assertEqual(status, 200)
        self.assertTrue(result["new"])
        self.assertEqual(graph_for(self.lib, self.origin.id)["references"][0]["target"], result["id"])

    def test_ambiguous_or_paywalled_candidates_return_needs_choice(self):
        text = "Some Author. 2023. Paywalled Paper Title Only. Journal 2023."
        oa_hit = [{
            "title": "Paywalled Paper Title Only",
            "authors": "Some Author",
            "year": "2023",
            "venue": "Some Journal",
            "doi": "10.1000/paywall",
            "arxiv": "",
            "pdf_url": "",
            "page_url": "https://doi.org/10.1000/paywall",
            "source": "OpenAlex",
        }]
        with patch.object(citation_resolve, "_search_crossref", return_value=[]), \
                patch.object(citation_resolve, "_search_openalex", return_value=oa_hit), \
                patch.object(citation_resolve, "_search_arxiv_title", return_value=[]), \
                patch.object(sources, "s2_lookup", return_value=None), \
                patch.object(sources, "s2_search_title", return_value=None):
            body = json.dumps({"citation_text": text, "ref_id": "1", "fingerprint": self.fingerprint}).encode()
            status, result = self.request("citation-import", body)
        self.assertEqual(status, 200)
        self.assertTrue(result["needs_choice"])
        self.assertEqual(len(result["candidates"]), 1)
        self.assertFalse(result["candidates"][0]["has_pdf"])
        self.assertIn("Paywalled Paper Title Only", result["message"])


if __name__ == '__main__':
    unittest.main()
