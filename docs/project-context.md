# Project Context

Open **Workspace → Project Context** for the active repository. The catalog shows Markdown from the synced default branch. Paths distinguish files with the same name, and the displayed commit identifies the source for previews. The catalog shows up to 5,000 files. A saved attachment can remain eligible after it falls outside that list.

**Serializes as** groups published documents by their configured type. Expand **Used by N agents** to see agents that attach the document directly or inherit it from an enabled skill. The footer shows the published document count, estimated document tokens, and the time of the catalog scan. Use **Refresh documents** to rescan the synced revision in place after a repository sync. Large catalogs or unreadable files can leave the token estimate partial.

Use an agent's **Context** tab or a skill's **Project context to use** section to choose and order attachments for the active project. The agent estimate includes enabled skills. Direct selections come first, followed by skill selections in skill order. Each path contributes once. The estimate shows the contribution of the Project Context section to one review request.

A PR review reads the attachments at the PR's recorded base commit. Open **Agent runs**, select the run trace, and expand **Project context — attached specs (untrusted)** in **Prompt Assembly** to see the text supplied to the reviewer. The row shows the serialized block's tokens per review request when the run recorded that count. Run history records any context failure and identifies the relevant agent or skill configuration.

Each document has a 256 KiB read limit. Studio and the executor support up to 5,000 attachments per selection and enforce a 16 MiB processing limit covering Markdown and prompt framing. The full review request must fit the model's usable input budget when that budget is known.

## Drafts and publication

Use **New document**, **Upload**, or **Edit** to create a draft. Studio stores drafts in the installation under the current identity and project. Download the Markdown and publish it through your normal repository workflow. An attachment can use a new path once it appears in the repository catalog. Saved edits to an existing document stay in the draft until published and included in a PR's base commit.

## Configured roots

The default catalog recognizes Markdown under `specs/`, `docs/`, and `insights/` at any depth. Set `PROJECT_CONTEXT_ROOTS` on the API to replace these roots for a repository. The environment variable is a JSON object keyed by `owner/repo`, with an optional `*` fallback. Each value is an ordered array of path patterns and display types.

```json
{
  "acme/payments-api": [
    { "pattern": "**/.devdigest/specs/**/*.md", "type": "Specs" },
    { "pattern": "architecture/**/*.md", "type": "Architecture" }
  ]
}
```

## Future work

The default local installation uses one seeded identity across browsers. Anyone using that installation through the default provider acts as the same draft author. Add multi-user sign-in with distinct authenticated identities and workspace memberships so people using one installation can keep drafts private from each other. GitHub credentials and synced checkouts are currently shared within an installation. Scope those resources to the authenticated workspace when introducing isolated multi-user repository access. [Local identity provider](../server/src/adapters/auth/local.ts) · [Git checkout adapter](../server/src/adapters/git/simple-git.ts)
