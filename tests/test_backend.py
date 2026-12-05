from io import BytesIO
import unittest
from unittest.mock import patch

import app
from pypdf import PdfWriter
from pypdf.generic import (
    DecodedStreamObject,
    DictionaryObject,
    NameObject,
)


def create_text_pdf(text):
    writer = PdfWriter()
    page = writer.add_blank_page(width=612, height=792)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    font_reference = writer._add_object(font)
    page[NameObject("/Resources")] = DictionaryObject(
        {
            NameObject("/Font"): DictionaryObject(
                {NameObject("/F1"): font_reference}
            )
        }
    )
    content = DecodedStreamObject()
    content.set_data(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("ascii"))
    page[NameObject("/Contents")] = writer._add_object(content)
    output = BytesIO()
    writer.write(output)
    return output.getvalue()


class BackendValidationTests(unittest.TestCase):
    def setUp(self):
        app.app.config.update(TESTING=True)
        self.client = app.app.test_client()

    def test_chat_requires_a_valid_library_mode_flag(self):
        response = self.client.post(
            "/api/chat",
            json={"message": "Explain indexing", "use_library": "yes"},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("use_library", response.get_json()["error"])

    def test_api_rejects_cross_origin_requests(self):
        response = self.client.get(
            "/api/documents",
            headers={"Origin": "https://example.invalid"},
        )
        self.assertEqual(response.status_code, 403)

    def test_search_requires_an_object_with_a_query(self):
        response = self.client.post("/api/search", json=[])
        self.assertEqual(response.status_code, 400)

        missing_query = self.client.post("/api/search", json={"query": " "})
        self.assertEqual(missing_query.status_code, 400)

    def test_upload_rejects_non_pdf_and_invalid_pdf_content(self):
        non_pdf = self.client.post(
            "/api/upload",
            data={"file": (BytesIO(b"not a PDF"), "notes.txt")},
            content_type="multipart/form-data",
        )
        self.assertEqual(non_pdf.status_code, 415)

        invalid_pdf = self.client.post(
            "/api/upload",
            data={"file": (BytesIO(b"not a PDF"), "notes.pdf")},
            content_type="multipart/form-data",
        )
        self.assertEqual(invalid_pdf.status_code, 415)

    def test_pdf_upload_search_and_grounded_chat(self):
        source_text = "A database index helps quickly find stored records."
        response = self.client.post(
            "/api/upload",
            data={"file": (BytesIO(create_text_pdf(source_text)), "database.pdf")},
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 201, response.get_json())
        document = response.get_json()["document"]
        self.assertEqual(document["status"], "ready")
        self.assertEqual(document["pages"], 1)

        try:
            search = self.client.post("/api/search", json={"query": source_text})
            self.assertEqual(search.status_code, 200)
            self.assertEqual(search.get_json()["results"][0]["title"], "database.pdf")

            with patch.object(app, "_ollama_chat", return_value="An index finds records faster.") as model:
                chat = self.client.post(
                    "/api/chat",
                    json={"message": source_text, "history": [], "use_library": True},
                )
            self.assertEqual(chat.status_code, 200)
            self.assertEqual(chat.get_json()["mode"], "library")
            self.assertEqual(chat.get_json()["sources"][0]["page"], 1)
            model.assert_called_once()

            with patch.object(app, "_retrieve", return_value=[]), patch.object(app, "_ollama_chat") as model:
                missing = self.client.post(
                    "/api/chat",
                    json={"message": "A topic not in these PDFs", "use_library": True},
                )
            self.assertEqual(missing.get_json()["mode"], "not_found")
            self.assertIn("couldn't find", missing.get_json()["answer"])
            model.assert_not_called()
        finally:
            self.client.delete(f"/api/documents/{document['id']}")

    def test_chunking_keeps_page_citations_and_overlaps(self):
        words = " ".join(f"term{index}" for index in range(app.CHUNK_WORDS + 5))
        chunks = app._chunk_pages([(7, words)])
        self.assertEqual([chunk["page"] for chunk in chunks], [7, 7])
        first_words = chunks[0]["text"].split()
        second_words = chunks[1]["text"].split()
        self.assertEqual(first_words[-app.CHUNK_OVERLAP :], second_words[: app.CHUNK_OVERLAP])

    def test_local_embeddings_are_deterministic_and_normalized(self):
        vector = app._embedding("A local library search")
        self.assertEqual(vector, app._embedding("A local library search"))
        self.assertAlmostEqual(sum(value * value for value in vector), 1.0)


if __name__ == "__main__":
    unittest.main()
