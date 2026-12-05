# smart-library-assistant (SmartLib AI)

SmartLib keeps the existing multi-page website and serves it with Vite during development. Supabase Auth handles account sign-in, while uploaded PDFs, the SQLite document catalog, Chroma vector index, and Ollama inference remain local to this computer. The Flask backend binds to `127.0.0.1`, rejects cross-origin API requests, and does not expose Ollama or its API to the network.

## Run on Windows

1. Make sure Ollama is running and the `llama3.2:3b` model is already available:

   ```powershell
   ollama list
   ```

2. From the project folder, install the Python and JavaScript dependencies:

   ```powershell
   .\.venv\Scripts\python.exe -m pip install -r requirements.txt
   npm install
   ```

3. In a terminal, start the Flask API:

   ```powershell
   .\.venv\Scripts\python.exe app.py
   ```

4. In a second terminal, start Vite:

   ```powershell
   npm run dev
   ```

5. Open [http://127.0.0.1:5173](http://127.0.0.1:5173). Do not open HTML files directly. Vite proxies local `/api` requests to Flask.

Supabase Auth uses the project URL and publishable key from `.env.local`. That file is ignored by Git; `.env.example` contains placeholders. In the Supabase dashboard, configure the site URL and allowed redirect URLs for `http://127.0.0.1:5173/**` (and `http://127.0.0.1:5000/**` when using a production build served by Flask). Email/password sign-up and password recovery use the configured Supabase email provider. Enable Google as an Auth provider if you want Google sign-in.

To create a production frontend build, run `npm run build`, then start Flask as usual. Flask serves the built files from `dist/`.

The configured Ollama model defaults to `llama3.2:3b`. To use another model already installed locally, set `SMARTLIB_OLLAMA_MODEL` before starting Flask. Set `SMARTLIB_DATA_DIR` to change the local storage directory.

## API

- `GET /api/health` and `GET /api/models` report local Ollama/model status.
- `POST /api/chat` accepts `{ "message", "history", "use_library" }`.
- `POST /api/upload` accepts a PDF in the multipart `file` field (up to 50 MB).
- `GET /api/documents?q=...` lists or title-filters uploaded PDFs.
- `DELETE /api/documents/<id>` removes a PDF and its indexed chunks.
- `POST /api/search` accepts `{ "query" }` and returns matching excerpts with page citations.
- `POST /api/reindex` re-extracts and indexes the stored PDFs.

PDF text extraction is local. Scanned, image-only PDFs are reported as unsupported until OCR is added. Embeddings are deterministic local feature vectors and are stored in ChromaDB; no embedding model or other AI model is downloaded.

Run the backend tests with:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests
```
