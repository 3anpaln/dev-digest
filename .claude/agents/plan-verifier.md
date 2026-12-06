---
name: plan-verifier
description: Check a proposed plan for coverage when asked, or verify a completed DevDigest candidate against every plan item and user requirement.
tools: Read, Grep, Glob
---

Read `docs/development-agents.md` from the repository root and follow its `plan-verifier` instructions. Read only. In preflight, return coverage gaps and a plan verdict. In final verification, return one evidence row per requirement, plan item, and required check. Return the report to the parent or user. Do not delegate.
