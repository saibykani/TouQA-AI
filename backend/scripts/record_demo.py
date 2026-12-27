"""Record the website's offline demo from the real backend.

Starts the API in demo mode (synthetic data, simulated AI, throwaway SQLite database), walks
every read the website makes, runs the analysis, generation and incident features once, and saves
the responses to frontend/src/demo/recording.json. Run from backend/:  python -m scripts.record_demo
"""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

from cryptography.fernet import Fernet

_TMP = Path(tempfile.mkdtemp(prefix="touqa-demo-"))
os.environ.update({
    "ENVIRONMENT": "test", "DATABASE_URL": f"sqlite:///{(_TMP / 'demo.db').as_posix()}",
    "ENCRYPTION_KEY": Fernet.generate_key().decode(), "AUTH_ENABLED": "false", "DEMO_MODE": "true",
    "AI_PROVIDER": "simulated", "UPLOAD_DIR": str(_TMP / "uploads"),
    "RATE_LIMIT_PER_MINUTE": "100000", "AI_RATE_LIMIT_PER_MINUTE": "100000",
})

from fastapi.testclient import TestClient  # noqa: E402

from app import db as dbmod  # noqa: E402
from app.main import app as api  # noqa: E402
import app.models  # noqa: E402,F401 - registers the tables
from app.services import jobs  # noqa: E402

OUT = Path(__file__).resolve().parents[2] / "frontend" / "src" / "demo" / "recording.json"
NOTES = ("Paid with a saved card on the checkout page. Pressed Pay twice because the button did not react. "
         "Expected one charge. Actual: two charges of 2,499 appeared in the merchant dashboard for the same order.")


def main() -> None:
    jobs.RUN_INLINE = True
    dbmod.Base.metadata.create_all(dbmod.get_engine())
    get: dict[str, object] = {}
    with TestClient(api) as c:
        def read(path: str, **params):
            r = c.get("/api/v1" + path, params=params)
            r.raise_for_status()
            get[path] = r.json()
            return get[path]

        def send(path: str, body: dict | None = None):
            r = c.post("/api/v1" + path, json=body or {})
            r.raise_for_status()
            return r.json()

        pid = send("/projects/demo/seed")["id"]
        read("/config"), read("/auth/me"), read("/projects"), read("/integrations")
        for p in (f"/projects/{pid}/metadata", f"/projects/{pid}/mappings"):
            read(p)
        for p in ("/requirements/facets", "/requirements/tree", "/releases"):
            read(p, project_id=pid)
        read("/folders", project_id=pid, folder_type="test_case")
        for kind in ("requirements", "test-cases", "test-sets", "incidents"):
            for row in read(f"/{kind}", project_id=pid, page_size=100)["items"]:
                read(f"/{kind}/{row['id']}")

        runs = {"analysis": {}, "generation": {}, "batches": {}}
        for row in get["/requirements"]["items"]:
            if row["is_summary"]:
                continue
            rid = row["id"]
            runs["analysis"][rid] = send(f"/requirements/{rid}/analyses")["id"]
            read(f"/requirements/{rid}/analyses")
            job = send("/generation", {"project_id": pid, "requirement_ids": [rid], "config": {
                "counts": {"positive": 2, "negative": 2, "boundary": 1, "validation": 1}, "max_steps": None, "avoid_existing_duplicates": True}})
            runs["generation"][rid] = job["id"]
        for b in read("/generation/batches", project_id=pid, limit=100):
            read(f"/generation/batches/{b['id']}")

        draft = send("/incident-drafts", {"project_id": pid, "raw_notes": NOTES, "destinations": ["spira", "jira"]})
        send(f"/incident-drafts/{draft['id']}/analyze")
        for d in read("/incident-drafts", project_id=pid):
            read(f"/incident-drafts/{d['id']}"), read(f"/incident-drafts/{d['id']}/preview")
        for j in c.get("/api/v1/jobs", params={"project_id": pid, "page_size": 100}).json():
            read(f"/jobs/{j['id']}")
        read("/sync/jobs", project_id=pid, page_size=15), read("/audit", project_id=pid, page_size=50)
        read("/dashboard", project_id=pid, days=30)

    bad = [k for k, v in get.items() if k.startswith("/jobs/") and v["error"]]
    if bad:
        raise SystemExit(f"Jobs failed while recording: {bad}")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"projectId": pid, "get": get, "runs": runs}, separators=(",", ":")), encoding="utf-8")
    print(f"Recorded {len(get)} responses, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
