# Repository conventions

- **Applies to** client/src/app/repos/[repoId]/pulls/[number]/page.tsx
  On the PR detail page, key conditional sections with a section-specific prefix and the resolved PR ID. This keeps sibling React keys distinct and resets section state when the PR changes.
