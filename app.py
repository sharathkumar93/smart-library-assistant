import hashlib
import logging
import math
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

import chromadb
import ollama
from chromadb.config import Settings
from flask import Flask, jsonify, request, send_from_directory
from pypdf import PdfReader
from werkzeug.utils import secure_filename


ROOT = Path(__file__).resolve().parent
BUILT_FRONTEND_DIR = ROOT / "dist"
DATA_DIR = Path(os.environ.get("SMARTLIB_DATA_DIR", ROOT / "backend_data")).resolve()
UPLOAD_DIR = DATA_DIR / "uploads"
DATABASE_PATH = DATA_DIR / "library.sqlite3"
COLLECTION_NAME = "smartlib_documents"
MODEL_NAME = os.environ.get("SMARTLIB_OLLAMA_MODEL", "llama3.2:3b")
OLLAMA_HOST = "http://127.0.0.1:11434"
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_REQUEST_BYTES = MAX_UPLOAD_BYTES + 1024 * 1024
CHUNK_WORDS = 220
CHUNK_OVERLAP = 35
EMBEDDING_DIMENSIONS = 384
RETRIEVAL_DISTANCE_LIMIT = 0.8
MAX_CHAT_CHARS = 2000
MAX_HISTORY_CHARS = 2000

DATA_DIR.mkdir(parents=True, exist_ok=True)
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = MAX_REQUEST_BYTES
ollama_client = ollama.Client(host=OLLAMA_HOST)
vector_client = chromadb.PersistentClient(
    path=str(DATA_DIR / "vector_db"),
    settings=Settings(anonymized_telemetry=False),
)
vector_collection = vector_client.get_or_create_collection(
    name=COLLECTION_NAME,
    metadata={"hnsw:space": "cosine"},
    embedding_function=None,
)


@contextmanager
def _connect_database():
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def _initialize_database():
    with _connect_database() as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS documents (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                stored_name TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                pages INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                chunks INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                error TEXT
            )
            """
        )


_initialize_database()


def _now():
    return datetime.now(timezone.utc).isoformat()


def _document_response(row):
    return {
        "id": row["id"],
        "title": row["title"],
        "size_bytes": row["size_bytes"],
        "pages": row["pages"],
        "status": row["status"],
        "chunks": row["chunks"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "error": row["error"],
    }


def _get_document(document_id):
    with _connect_database() as connection:
        return connection.execute(
            "SELECT * FROM documents WHERE id = ?", (document_id,)
        ).fetchone()


def _embedding(text):
    vector = [0.0] * EMBEDDING_DIMENSIONS
    words = re.findall(r"\w+", text.lower())
    features = words + [f"{left}_{right}" for left, right in zip(words, words[1:])]
    for feature in features:
        digest = hashlib.blake2b(feature.encode("utf-8"), digest_size=8).digest()
        number = int.from_bytes(digest, "big")
        index = number % EMBEDDING_DIMENSIONS
        vector[index] += 1.0 if number & (1 << 63) else -1.0
    magnitude = math.sqrt(sum(value * value for value in vector))
    if magnitude:
        vector = [value / magnitude for value in vector]
    return vector


def _chunk_pages(page_texts):
    chunks = []
    stride = CHUNK_WORDS - CHUNK_OVERLAP
    for page_number, text in page_texts:
        words = text.split()
        for start in range(0, len(words), stride):
            part = " ".join(words[start : start + CHUNK_WORDS]).strip()
            if part:
                chunks.append({"page": page_number, "text": part})
            if start + CHUNK_WORDS >= len(words):
                break
    return chunks


def _extract_pdf(path):
    reader = PdfReader(str(path))
    if reader.is_encrypted:
        raise ValueError("This PDF is password-protected and cannot be indexed.")
    pages = []
    for page_number, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            pages.append((page_number, text))
    if not pages:
        raise ValueError(
            "No selectable text was found. Scanned PDFs need OCR before upload."
        )
    return len(reader.pages), _chunk_pages(pages)


def _document_path(row):
    candidate = (UPLOAD_DIR / row["stored_name"]).resolve()
    if candidate.parent != UPLOAD_DIR.resolve():
        raise ValueError("Stored document path is invalid.")
    return candidate


def _index_document(document_id):
    row = _get_document(document_id)
    if row is None:
        raise ValueError("Document no longer exists.")
    path = _document_path(row)
    page_count, chunks = _extract_pdf(path)

    vector_collection.delete(where={"document_id": document_id})
    if chunks:
        vector_collection.add(
            ids=[f"{document_id}:{index}" for index in range(len(chunks))],
            embeddings=[_embedding(chunk["text"]) for chunk in chunks],
            documents=[chunk["text"] for chunk in chunks],
            metadatas=[
                {
                    "document_id": document_id,
                    "title": row["title"],
                    "page": chunk["page"],
                    "chunk_index": index,
                }
                for index, chunk in enumerate(chunks)
            ],
        )
    with _connect_database() as connection:
        connection.execute(
            """
            UPDATE documents
            SET pages = ?, chunks = ?, status = 'ready', updated_at = ?, error = NULL
            WHERE id = ?
            """,
            (page_count, len(chunks), _now(), document_id),
        )
    return _get_document(document_id)


def _retrieve(query, limit=3):
    if vector_collection.count() == 0:
        return []
    query_embedding = _embedding(query)
    if not any(query_embedding):
        return []
    result = vector_collection.query(
        query_embeddings=[query_embedding],
        n_results=min(limit, vector_collection.count()),
        include=["documents", "metadatas", "distances"],
    )
    matches = []
    for text, metadata, distance in zip(
        result["documents"][0],
        result["metadatas"][0],
        result["distances"][0],
    ):
        if distance <= RETRIEVAL_DISTANCE_LIMIT:
            matches.append(
                {
                    "text": text,
                    "title": metadata["title"],
                    "document_id": metadata["document_id"],
                    "page": metadata["page"],
                    "distance": distance,
                }
            )
    return matches


def _ollama_status():
    try:
        response = ollama_client.list()
    except Exception:
        return {
            "connected": False,
            "model_available": False,
            "model": MODEL_NAME,
            "error": (
                "Ollama is not responding at 127.0.0.1:11434. Start Ollama and try again."
            ),
        }

    models = getattr(response, "models", None)
    if models is None and isinstance(response, dict):
        models = response.get("models", [])
    names = []
    for model in models or []:
        name = getattr(model, "model", None) or getattr(model, "name", None)
        if name is None and isinstance(model, dict):
            name = model.get("model") or model.get("name")
        if name:
            names.append(name)
    available = MODEL_NAME in names
    return {
        "connected": True,
        "model_available": available,
        "model": MODEL_NAME,
        "models": names,
        "error": None if available else (
            f"Model '{MODEL_NAME}' is not installed. Pull that model in Ollama, then retry."
        ),
    }


def _validate_chat_history(history):
    if not isinstance(history, list):
        raise ValueError("history must be an array of chat messages.")
    clean_history = []
    for message in history[-20:]:
        if not isinstance(message, dict) or message.get("role") not in ("user", "assistant"):
            raise ValueError("Each history item must have a user or assistant role.")
        content = message.get("content")
        if not isinstance(content, str) or len(content) > 4000:
            raise ValueError("Each history message must be text under 4,000 characters.")
        clean_history.append({"role": message["role"], "content": content})
    selected = []
    character_count = 0
    for message in reversed(clean_history[-4:]):
        if character_count + len(message["content"]) > MAX_HISTORY_CHARS:
            break
        selected.append(message)
        character_count += len(message["content"])
    return list(reversed(selected))


def _ollama_chat(messages):
    try:
        response = ollama_client.chat(
            model=MODEL_NAME,
            messages=messages,
            options={"num_ctx": 2048, "num_predict": 384},
        )
        return response["message"]["content"]
    except Exception as error:
        message = str(error).lower()
        if getattr(error, "status_code", None) == 404 or (
            "model" in message and "not found" in message
        ):
            raise RuntimeError(
                f"Model '{MODEL_NAME}' is not installed. Pull it in Ollama and retry."
            ) from error
        raise RuntimeError(
            "Could not reach the local Ollama model. Make sure Ollama is running and "
            f"'{MODEL_NAME}' is available."
        ) from error


@app.get("/")
def home():
    frontend_dir = BUILT_FRONTEND_DIR if BUILT_FRONTEND_DIR.is_dir() else ROOT
    return send_from_directory(frontend_dir, "index.html")


@app.get("/<path:filename>")
def frontend_file(filename):
    if Path(filename).suffix.lower() not in {".html", ".css", ".js"}:
        return jsonify({"error": "Not found."}), 404
    frontend_dir = BUILT_FRONTEND_DIR if BUILT_FRONTEND_DIR.is_dir() else ROOT
    return send_from_directory(frontend_dir, filename)


@app.before_request
def restrict_api_to_local_origin():
    if not request.path.startswith("/api/"):
        return None
    if request.remote_addr not in {"127.0.0.1", "::1"}:
        return jsonify({"error": "The local API only accepts loopback connections."}), 403
    origin = request.headers.get("Origin")
    if origin and origin not in {
        "http://127.0.0.1:5000",
        "http://localhost:5000",
    }:
        return jsonify({"error": "Cross-origin API requests are not allowed."}), 403
    return None


@app.get("/api/health")
def health():
    status = _ollama_status()
    return jsonify(
        {
            "status": "ok",
            "ollama_connected": status["connected"],
            "model": status["model"],
            "model_available": status["model_available"],
            "error": status["error"],
        }
    )


@app.get("/api/models")
def models():
    status = _ollama_status()
    response = {
        "connected": status["connected"],
        "configured_model": status["model"],
        "model_available": status["model_available"],
        "models": status.get("models", []),
    }
    if status["error"]:
        response["error"] = status["error"]
    return jsonify(response), 200 if status["connected"] else 503


@app.post("/api/chat")
def chat():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    question = payload.get("message")
    if not isinstance(question, str) or not question.strip() or len(question) > MAX_CHAT_CHARS:
        return jsonify({"error": "message must contain 1–2,000 characters."}), 400
    try:
        history = _validate_chat_history(payload.get("history", []))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    use_library = payload.get("use_library", True)
    if not isinstance(use_library, bool):
        return jsonify({"error": "use_library must be true or false."}), 400
    try:
        matches = _retrieve(question.strip(), limit=2) if use_library else []
    except Exception:
        logging.exception("Could not retrieve document context for chat.")
        return jsonify({"error": "Document retrieval is temporarily unavailable."}), 503
    with _connect_database() as connection:
        ready_documents = connection.execute(
            "SELECT COUNT(*) FROM documents WHERE status = 'ready'"
        ).fetchone()[0]

    if use_library and ready_documents and not matches:
        return jsonify(
            {
                "answer": (
                    "I couldn't find information relevant to this question in your "
                    "uploaded documents. Try a different question, or turn off "
                    "“Use my library” for a general AI answer."
                ),
                "mode": "not_found",
                "grounded": False,
                "sources": [],
            }
        )

    if matches:
        context = "\n\n".join(
            f"[Source: {item['title']}, page {item['page']}]\n{item['text']}"
            for item in matches
        )
        system_prompt = (
            "Answer the student's question using only the supplied excerpts. If the "
            "excerpts do not answer it, say that the information was not found. Do not "
            "invent facts or citations. Keep the answer clear and concise. Source "
            "citations are provided separately by the application.\n\n"
            f"UPLOADED DOCUMENT EXCERPTS:\n{context}"
        )
        mode = "library"
    else:
        system_prompt = (
            "You are SmartLib, a helpful study assistant running locally. Answer "
            "clearly and concisely. This is a general AI answer, not grounded in "
            "uploaded library documents."
        )
        mode = "general"

    try:
        answer = _ollama_chat(
            [{"role": "system", "content": system_prompt}, *history,
             {"role": "user", "content": question.strip()}]
        )
    except RuntimeError as error:
        return jsonify({"error": str(error)}), 503

    sources = []
    seen_sources = set()
    for item in matches:
        key = (item["document_id"], item["page"])
        if key not in seen_sources:
            seen_sources.add(key)
            sources.append(
                {
                    "document_id": item["document_id"],
                    "title": item["title"],
                    "page": item["page"],
                }
            )
    return jsonify(
        {
            "answer": answer,
            "mode": mode,
            "grounded": bool(matches),
            "sources": sources,
        }
    )


@app.post("/api/upload")
def upload():
    uploaded_file = request.files.get("file")
    if uploaded_file is None or not uploaded_file.filename:
        return jsonify({"error": "Choose a PDF file to upload."}), 400
    original_name = secure_filename(uploaded_file.filename)
    if not original_name or Path(original_name).suffix.lower() != ".pdf":
        return jsonify({"error": "Only PDF files are supported."}), 415
    if request.content_length and request.content_length > MAX_REQUEST_BYTES:
        return jsonify({"error": "PDF files must be 50 MB or smaller."}), 413

    header = uploaded_file.stream.read(5)
    uploaded_file.stream.seek(0)
    if header != b"%PDF-":
        return jsonify({"error": "The selected file is not a valid PDF."}), 415

    document_id = str(uuid.uuid4())
    stored_name = f"{document_id}.pdf"
    destination = UPLOAD_DIR / stored_name
    try:
        uploaded_file.save(destination)
        size_bytes = destination.stat().st_size
    except OSError:
        logging.exception("Could not save an uploaded PDF to local storage.")
        destination.unlink(missing_ok=True)
        return jsonify({"error": "Could not store the PDF locally. Check available disk space."}), 500
    if size_bytes > MAX_UPLOAD_BYTES:
        destination.unlink(missing_ok=True)
        return jsonify({"error": "PDF files must be 50 MB or smaller."}), 413

    now = _now()
    try:
        with _connect_database() as connection:
            connection.execute(
                """
                INSERT INTO documents
                    (id, title, stored_name, size_bytes, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'processing', ?, ?)
                """,
                (document_id, original_name, stored_name, size_bytes, now, now),
            )
    except sqlite3.Error:
        logging.exception("Could not catalog an uploaded PDF.")
        destination.unlink(missing_ok=True)
        return jsonify({"error": "Could not save the document record locally."}), 500
    try:
        row = _index_document(document_id)
    except Exception as error:
        logging.exception("PDF indexing failed for document %s.", document_id)
        vector_collection.delete(where={"document_id": document_id})
        with _connect_database() as connection:
            connection.execute("DELETE FROM documents WHERE id = ?", (document_id,))
        destination.unlink(missing_ok=True)
        message = str(error) if isinstance(error, ValueError) else (
            "The PDF could not be processed. Check that it is readable and try again."
        )
        return jsonify({"error": message}), 422
    return jsonify({"document": _document_response(row)}), 201


@app.get("/api/documents")
def documents():
    query = request.args.get("q", "").strip()
    with _connect_database() as connection:
        rows = connection.execute(
            """
            SELECT * FROM documents
            WHERE title LIKE ? COLLATE NOCASE
            ORDER BY created_at DESC
            """,
            (f"%{query}%",),
        ).fetchall()
    return jsonify({"documents": [_document_response(row) for row in rows]})


@app.delete("/api/documents/<document_id>")
def delete_document(document_id):
    row = _get_document(document_id)
    if row is None:
        return jsonify({"error": "Document not found."}), 404
    vector_collection.delete(where={"document_id": document_id})
    path = _document_path(row)
    with _connect_database() as connection:
        connection.execute("DELETE FROM documents WHERE id = ?", (document_id,))
    path.unlink(missing_ok=True)
    return jsonify({"deleted": document_id})


@app.post("/api/search")
def search():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    query = payload.get("query")
    if not isinstance(query, str) or not query.strip() or len(query) > 1000:
        return jsonify({"error": "query must contain 1–1,000 characters."}), 400
    try:
        matches = _retrieve(query.strip(), limit=10)
    except Exception:
        logging.exception("Document search failed.")
        return jsonify({"error": "Document search is temporarily unavailable."}), 503
    return jsonify(
        {
            "results": [
                {
                    "document_id": item["document_id"],
                    "title": item["title"],
                    "page": item["page"],
                    "text": item["text"],
                    "score": round(1 - item["distance"], 4),
                }
                for item in matches
            ]
        }
    )


@app.post("/api/reindex")
def reindex():
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    requested_id = payload.get("document_id")
    if requested_id is not None and not isinstance(requested_id, str):
        return jsonify({"error": "document_id must be a string."}), 400
    with _connect_database() as connection:
        if requested_id:
            rows = connection.execute(
                "SELECT id FROM documents WHERE id = ?", (requested_id,)
            ).fetchall()
            if not rows:
                return jsonify({"error": "Document not found."}), 404
        else:
            rows = connection.execute(
                "SELECT id FROM documents ORDER BY created_at DESC"
            ).fetchall()
    results = []
    for row in rows:
        document_id = row["id"]
        with _connect_database() as connection:
            connection.execute(
                "UPDATE documents SET status = 'processing', error = NULL WHERE id = ?",
                (document_id,),
            )
        try:
            indexed = _index_document(document_id)
            results.append(_document_response(indexed))
        except Exception:
            logging.exception("Re-index failed for document %s.", document_id)
            with _connect_database() as connection:
                connection.execute(
                    """
                    UPDATE documents
                    SET status = 'failed', error = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    ("PDF could not be indexed.", _now(), document_id),
                )
            failed = _get_document(document_id)
            results.append(_document_response(failed))
    return jsonify({"documents": results, "reindexed": len(results)})


@app.errorhandler(413)
def request_too_large(_error):
    return jsonify({"error": "The request exceeds the 50 MB upload limit."}), 413


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
