# Instructions for coding agents

Copy this file to the root of the repository the Software Factory works on and fill it in. The
factory's implementer and reviewer read it before every change, so anything a new teammate would need
to know belongs here.

## Project

- What the code does, in two or three sentences.
- Language, framework, and supported versions.
- Where the main modules live.

## Rules

- Conventions a reviewer would otherwise have to point out, for example: "Use the existing HTTP
  client in `lib/http.ts`; do not add new dependencies."
- Files or areas the factory must not change, for example generated code, migrations, or pricing.
- How to handle public API or CLI changes, for example: "Keep existing output unchanged unless the
  issue asks for it."
- Add or update tests for every behavior change.

## Checks

Commands that must pass before a pull request opens. Pass the same command to
`setup/setup_factory.py --check-command`.

```bash
npm test
npm run lint
```
