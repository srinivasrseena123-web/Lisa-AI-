# Lisa backend

Implements Lisa's streaming chat, AI image generation, image library, chat history, projects, settings and storage endpoints.

## Local setup
1. Install Python 3.11 or newer.
2. Open a terminal in this `backend` folder.
3. Create and activate a virtual environment.
4. Run `pip install -r requirements.txt`.
5. Set `OPENROUTER_API_KEY` as a private environment variable (do not put it in frontend JavaScript).
6. Run `uvicorn main:app --host 0.0.0.0 --port 8000`.

The frontend is configured to call `/api/...` on the same domain. Serve the frontend files from the same web service or configure a reverse proxy so `/api/*` is routed to this backend.

## Deployment
Deploy the backend folder as a Python/Docker web service and add `OPENROUTER_API_KEY` in the host's private Environment Variables/Secrets panel. Attach persistent storage and set `LISA_DATA_DIR` to its mount path if you want chat and image history to survive restarts.

Chat and image models are configurable with `OPENROUTER_CHAT_MODEL` and `OPENROUTER_IMAGE_MODEL`. Image generation may cost money; check the model's current price and your account balance before use. CORS is permissive for initial testing; restrict it to Lisa's deployed domain before public production use.
