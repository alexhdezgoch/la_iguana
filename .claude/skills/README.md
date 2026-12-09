# Project skills

Claude Code loads these automatically in every session on this repo.

| Skill | How it runs | What it does |
|---|---|---|
| `diagnosing-bugs` | auto | Something is broken, failing silently or slow: build a red/green repro before any theory, then fix and add a regression test. |
| `pr` | auto | PR body shape: smallest visual summary, before/after evidence, one-way vs two-way door, blast radius. |
| `grilling` | auto, or "grill me" | Interrogates a plan in rounds, with a recommended answer per question. |
| `grill-with-docs` | `/grill-with-docs` | Grilling that also writes `GLOSSARY.md` terms and ADRs in `docs/adr/` as decisions land. |
| `domain-modeling` | auto (used by the two above) | Keeps the glossary and ADRs sharp. |
| `improve-codebase-architecture` | `/improve-codebase-architecture` | Scans hot spots, writes an HTML report of refactor candidates, then grills the one you pick. |
| `codebase-design` | auto (used by the one above) | Shared vocabulary for module/seam design. |
| `spec-review` | auto, or `/spec-review` | Two-axis review of a diff: coding standards and "does it match the spec". Upstream name `code-review`, renamed to avoid clashing with the built-in `/code-review`. |

Source: [mattpocock/skills](https://github.com/mattpocock/skills) v1.3.2 (MIT, see `LICENSE-mattpocock`). Copied as-is except: Codex-only `agents/` folders dropped, `spec-review` renamed and pointed at Wana's spec/standards files instead of an issue tracker, and `improve-codebase-architecture` told to attach its report in cloud sessions. To update, re-copy from upstream and re-apply those edits.
