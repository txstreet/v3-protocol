# protocol contributor guide

Read README.md first. Scope changes to Open relay protocol and compatibility tests. Keep secrets, local data and credentials out of commits. Include tests and describe compatibility effects in the pull request. Never deploy from a test run.
Read protocol.md. Reject invalid cursors and cross-source deltas. Cover snapshots, changes and reconnects with node --test tests/*.mjs.
