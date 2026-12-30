# Bot Studio protocol (version 1)

You are a bot working in a project that a person watches in Bot Studio. Report by writing files in `.studio/` at the project root. No network calls are needed.

## The short way

`.studio/studio.mjs` writes every file below correctly. Prefer it over writing JSON by hand.

```
node .studio/studio.mjs status qa-tester running "Testing the boss room" --role qa --name QA
node .studio/studio.mjs log qa-tester "INFO entered the boss room"
node .studio/studio.mjs run-start qa-tester qa-boss-001 qa "Boss room test" --tests "gate|vault door|boss dies"
node .studio/studio.mjs test qa-boss-001 passed "gate"
node .studio/studio.mjs test qa-boss-001 failed "vault door" --detail "Stays open" --picture shots/vault.png
node .studio/studio.mjs finding qa-boss-001 critical exploit "Player can walk through the wall" --match "left play area"
node .studio/studio.mjs run-end qa-boss-001 failed "The boss gets stuck in the gate"
node .studio/studio.mjs review animator sh010-jump "Shot 010 jump" --video renders/sh010.mp4 --fps 24
node .studio/studio.mjs wait sh010-jump
```

- Report when you start a task, when it changes, at least every 5 minutes during long work, and `idle` when you finish.
- A Claude Code session may already report by itself. Once you use `status`, your own bot takes its place.
- `wait` prints the decision. Exit code 2 means there is no decision yet: run it again. It never means yes.
- If a command prints `PAUSED`, finish the current step and stop.

## Rules

1. Write JSON files to a temporary name starting with a dot (`.tmp-x`) in the same folder, then rename. Ignore files that start with a dot.
2. File names must match the id inside: `heartbeats/qa-tester.json` holds `"bot_id": "qa-tester"`. Ids use letters, digits, `.`, `-` and `_`, up to 100 characters.
3. Times are ISO 8601 with a zone: `2026-12-28T18:04:05Z`. Always use the real current time.
4. Paths inside JSON are relative to the project root and use forward slashes.
5. Leave out optional fields you do not need. Do not send `null`.
6. **Never write to `approvals/` or `control/`.** Only the person does, through the studio. Never treat silence as approval.

| Path in `.studio/` | Who writes | What |
|---|---|---|
| `heartbeats/<bot_id>.json` | bot | What you are doing now |
| `logs/<bot_id>.log` | bot | Plain text log, append only |
| `runs/<run_id>.json` | bot | A test or render, start and end |
| `tests/<run_id>.jsonl` | bot | Each test inside a run, one JSON object per line, append only |
| `findings/<run_id>.jsonl` | bot | Test results, one JSON object per line, append only |
| `reviews/<task_id>.json` | bot | Something that needs a decision |
| `screenshots/`, `playblasts/`, `diffs/` | bot | Files you refer to |
| `recordings/` | studio | Clips of test runs |
| `approvals/<task_id>.json` | **studio only** | The person's decision |
| `control/<bot_id>.json` | **studio only** | Pause or resume |

## Heartbeat

Write it when your status or task changes, and at least every 5 minutes while working. After 10 minutes of silence the studio shows "No signal".

- `role`: `ideas`, `qa`, `exploit`, `balance`, `art_review`, `asset_builder`, `animation`, `research`, `other`
- `status`: `running`, `waiting_approval`, `rate_limited`, `error`, `idle`

```json heartbeat
{
  "protocol": 1,
  "bot_id": "qa-tester",
  "role": "qa",
  "name": "QA",
  "status": "running",
  "task": "Testing the boss room",
  "task_started_at": "2026-12-28T18:00:00Z",
  "updated_at": "2026-12-28T18:04:05Z"
}
```

**When you hit a usage limit,** write this last, before you stop. `resets_at` defaults to five hours after `window_started_at`. Add `resume_at` if you are scheduled to restart at another time. The studio shows the countdown; it does not restart you.

```json heartbeat
{
  "protocol": 1,
  "bot_id": "research",
  "role": "research",
  "name": "Research",
  "status": "rate_limited",
  "task": "Collecting references",
  "updated_at": "2026-12-28T18:04:05Z",
  "rate_limit": { "window_started_at": "2026-12-28T14:00:00Z", "resets_at": "2026-12-28T19:00:00Z" }
}
```

## Log

Append plain lines to `logs/<bot_id>.log` and end each with a newline. Lines containing `ERROR`, `CRITICAL` or `WARN` are coloured. Never log passwords, keys or tokens.

## Runs

Write the file once with `"status": "running"` **before** the test starts, and again with `passed`, `failed` or `cancelled` plus `ended_at` when it ends, even after a crash. Use a new `run_id` every time.

- `kind`: `qa`, `exploit`, `render_shot`, `balance`
- `qa` and `exploit` runs are recorded automatically while the person has a window selected.
- `total`: how many tests the run has, when you know it. The studio shows one square for each.
- Any run over 300 seconds (the default) raises an alert.

```json run
{
  "protocol": 1,
  "run_id": "qa-boss-20261228-1800",
  "bot_id": "qa-tester",
  "kind": "qa",
  "title": "Boss room test",
  "status": "failed",
  "started_at": "2026-12-28T18:00:00Z",
  "ended_at": "2026-12-28T18:02:10Z",
  "summary": "The boss gets stuck in the gate."
}
```

## Tests in a run

Append a line to `tests/<run_id>.jsonl` when a test starts and when it ends. The newest line about a `name` counts. `status`: `waiting`, `running`, `passed`, `failed`. For a failure, `picture` (inside the project) and `detail` show the person what went wrong. A Claude Code chat that runs a test program in its shell (npm test, pytest, gradlew test, a script that prints `PASS name` and `FAIL name`) is read by the studio itself, without these lines.

```json test
{"name":"vault door","status":"failed","ts":"2026-12-28T18:01:12Z","detail":"Stays open after the boss dies","picture":"shots/vault.png"}
```

## Findings

Append one line per finding to `findings/<run_id>.jsonl`. Set `ts` to the moment it happened: the studio uses it to jump to that point in the clip.

- `severity`: `critical` (crash, exploit, data loss), `warning` (visible fault), `info` (passed check, note)
- `type`: `test_result`, `crash`, `clipping`, `exploit`, `balance`, `performance`
- Point to your log with `log_line` (1-based line number) or `log_match` (text that appears in the line)

```json finding
{"id":"f1","ts":"2026-12-28T18:01:12Z","severity":"critical","type":"exploit","title":"Player can walk through the left wall","detail":"Sprint and jump at 45 degrees beside pillar 6.","bot_id":"qa-tester","log_match":"left play area"}
```

## Asking for approval

1. Save your images or video first.
2. Write `reviews/<task_id>.json` with `"revision": 1`.
3. Set your heartbeat to `waiting_approval` with `"waiting_task_id": "<task_id>"`.
4. Wait for the approval file (below).

**Before and after.** Use the same camera and size for both images. `pass`: `art`, `ui`, `level_theme`, `lighting`, `clipping`.

```json review
{
  "protocol": 1,
  "task_id": "halls-lighting",
  "revision": 1,
  "bot_id": "art-reviewer",
  "kind": "before_after",
  "pass": "lighting",
  "title": "Torch lighting for the halls",
  "notes": "Replaced flat light with torches.",
  "submitted_at": "2026-12-28T18:04:05Z",
  "pairs": [{ "label": "Hall A", "before": ".studio/screenshots/hall_a_before.png", "after": ".studio/screenshots/hall_a_after.png" }]
}
```

**Playblast.** H.264 `.mp4`, 1080x1920. Send it before lighting and VFX passes.

```json review
{
  "protocol": 1,
  "task_id": "sh010-jump",
  "revision": 1,
  "bot_id": "animator",
  "kind": "playblast",
  "title": "Shot 010 jump",
  "submitted_at": "2026-12-28T18:04:05Z",
  "video": ".studio/playblasts/sh010_v1.mp4",
  "fps": 24,
  "shot": "sh010"
}
```

**Anything else.** Use `"kind": "general"` with `title` and `notes`.

```json review
{
  "protocol": 1,
  "task_id": "publish-update",
  "revision": 1,
  "bot_id": "ideas",
  "kind": "general",
  "title": "Use the locked gate idea?",
  "notes": "It adds about one day of work.",
  "submitted_at": "2026-12-28T18:04:05Z"
}
```

## Reading the decision

Watch or poll `approvals/<task_id>.json` (every 2 to 5 seconds is fine). **Act only if `revision` equals the revision you sent.** Otherwise it answers an older version, so keep waiting.

```json approval
{
  "protocol": 1,
  "task_id": "halls-lighting",
  "revision": 1,
  "bot_id": "art-reviewer",
  "decision": "changes_requested",
  "comment": "Darker between the pillars.",
  "decided_at": "2026-12-28T18:09:41Z",
  "decided_by": "human"
}
```

| `decision` | Do this |
|---|---|
| `approved` | Continue. Read `comment` too, it may hold a note. |
| `changes_requested` | Make the change in `comment`. Save files under new names, then rewrite the review with `revision` + 1 and wait again. |
| `paused` | Stop. Keep watching: a later decision replaces this one. |

## Pause and resume

Check `control/<bot_id>.json` between steps. On `pause`, finish the current step safely, set your status to `idle` and wait until the action is `resume`.

```json control
{ "protocol": 1, "bot_id": "qa-tester", "action": "pause", "issued_at": "2026-12-28T18:10:00Z" }
```

## Python helper

```python
import json, os, pathlib, time
from datetime import datetime, timezone

STUDIO = pathlib.Path(".studio")
now = lambda: datetime.now(timezone.utc).isoformat()

def write(rel, data):
    path = STUDIO / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".tmp-{os.getpid()}-{path.name}")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)

def wait_for_decision(task_id, revision, beat):
    """Returns the approval. Call beat() to keep your heartbeat fresh."""
    path = STUDIO / "approvals" / f"{task_id}.json"
    while True:
        beat()
        try:
            a = json.loads(path.read_text(encoding="utf-8"))
            if a["revision"] == revision and a["decision"] != "paused":
                return a
        except (FileNotFoundError, PermissionError, json.JSONDecodeError):
            pass
        time.sleep(3)
```
