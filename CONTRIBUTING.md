# Contributing

Thanks for taking a look. This project is deliberately small and dependency-free; please
keep it that way unless there is a strong reason.

## Ground rules

- Be kind. Assume good intent. No harassment, spam or crypto shilling.
- Do not add a runtime dependency without discussing it first.
- Do not weaken the demo labelling: demo output must never look like real GPU work.
- Do not add tracking pixels, email capture or dark patterns to private mode.
- Never commit `data/`, `.env`, tokens, chat exports or personal information.

## Development

```bash
cp .env.example .env
npm run dev
npm test
npm run check
```

No `npm install` is needed at runtime.

## What to work on

- Bugs with a minimal reproduction.
- UX issues with a screenshot and the browser/OS.
- Node onboarding failures with the OS, GPU, Parallax version and logs (redact IDs).
- MCP recipes and tools.
- Documentation corrections.

Good first issues: docs typos, new landing copy, better error messages, additional tests.

## Pull requests

1. Keep the change focused.
2. Add or update tests when behavior changes.
3. Run `npm test` and `npm run check`.
4. Describe the user-visible change and any trade-offs.
5. Update docs when you change pricing, API shape, env vars or security behavior.

## Code style

- ESM only (`import`/`export`).
- 2-space indentation, double quotes, semicolons, trailing commas in multiline literals.
- Server code stays in `server/`, browser code in `web/`, MCP examples in `mcp/`.
- Escape untrusted text before HTML. Prefer `textContent` for plain text.
- Keep functions small and name things after what they do.

## Security

Do not open a public issue for a vulnerability. See [docs/SECURITY.md](docs/SECURITY.md).

## License

By contributing you agree that your contribution is licensed under the MIT License.
