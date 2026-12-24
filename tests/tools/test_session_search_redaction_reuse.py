"""One search strictly redacts each returned text once, without changing what is redacted."""

import json

import pytest

from agent import redact
from tests.fixtures.storage_seed import seed_messages, seed_session
from tests.gateway.fixtures.storage_handles import close_storage_handles, storage_handle
from tools.session_search_tool import session_search


def _search(db, **kwargs):
    return json.loads(session_search(db=db, persistence=db, **kwargs))


@pytest.fixture
def redacted(monkeypatch):
    """Every text handed to the redactor."""
    seen, real = [], redact.redact_sensitive_text

    def spy(text, **kwargs):
        seen.append(text)
        return real(text, **kwargs)

    monkeypatch.setattr(redact, "redact_sensitive_text", spy)
    return seen


def test_match_is_redacted_once_per_search(tmp_path, redacted):
    db = storage_handle(tmp_path)
    seed_session(db, "s_one", "cli")
    body = "needleword " + "plain filler text " * 400
    seed_messages(db, "s_one", {"role": "user", "content": body}, {"role": "assistant", "content": "ok"})
    first = _search(db, query="needleword")
    assert first["results"][0]["snippet"].startswith(">>>needleword<<<")
    assert redacted.count(body) == 1
    assert _search(db, query="needleword") == first
    assert redacted.count(body) == 2  # nothing is kept between searches


def test_neighbouring_matches_redact_shared_rows_once(tmp_path, redacted):
    db = storage_handle(tmp_path)
    seed_session(db, "s_near", "cli")
    bodies = [f"needleword entry {i} " + "filler " * 50 for i in range(8)]
    seed_messages(db, "s_near", *({"role": "user", "content": b} for b in bodies))
    out = _search(db, query="needleword", session_id="s_near", limit=8, detail="full")
    assert len(out["results"]) == 8
    assert [redacted.count(b) for b in bodies] == [1] * 8


def test_similar_messages_keep_their_own_text(tmp_path):
    db = storage_handle(tmp_path)
    seed_session(db, "s_twin", "cli")
    lead = "needleword " + "same opening words " * 30
    token = "ghp_" + "A1b2C3d4E5f6G7h8I9j0" + "K1l2M3n4O5p6Q7r8"
    seed_messages(db, "s_twin", {"role": "user", "content": f"{lead} first ending"},
                  {"role": "user", "content": f"{lead} token {token} second ending"},
                  {"role": "user", "content": f"\x1b[1m{lead}\x1b[0m third ending"})
    out = _search(db, query="needleword", session_id="s_twin", limit=3, detail="full")
    for hit in out["results"]:
        endings = [next(e for e in ("first", "second", "third") if f"{e} ending" in m["content"]) for m in hit["messages"]]
        assert endings == ["first", "second", "third"]
    assert token not in json.dumps(out)
