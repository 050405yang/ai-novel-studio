# AI Novel Studio · Personal derivative

> [!WARNING]
> **This personal derivative is still under development. Download with caution.**
> This repository provides v1.1.4 candidate source code only. No installer has been released here. Back up your work and test with a fictional draft under a separate operating system account. The app may open or migrate data used by the original version.

[050405yang](https://github.com/050405yang) independently maintains this derivative of [507513730/ai-novel-studio](https://github.com/507513730/ai-novel-studio), based on [revision 21f27d1](https://github.com/507513730/ai-novel-studio/tree/21f27d1f2f2c9e4dfeab1671ba038c1b5ec8419e). Credit belongs to the original authors and contributors. See [MIT](LICENSE), [NOTICE](NOTICE) and [third-party terms](THIRD_PARTY.md).

[中文](README.md) · [CodeQL](https://github.com/050405yang/ai-novel-studio/actions/workflows/codeql.yml) · [Issues](https://github.com/050405yang/ai-novel-studio/issues)

The desktop app helps writers plan chapters, track daily goals, review continuity and export drafts. You can review extracted details before accepting them.

## Run from source

Use Node.js 24 and pnpm 10.34.5 in a separate test account.

```sh
git clone https://github.com/050405yang/ai-novel-studio.git
cd ai-novel-studio
pnpm install --frozen-lockfile
pnpm dev
```

## Privacy

Model requests may send prompts, manuscript excerpts and context to your configured provider, which may charge for usage. Credential import reads local configuration. The marketplace reads the upstream GitHub directory. Search and update checks can contact external services. Keep drafts, backups, credentials, screenshots and logs private. Use synthetic examples for [bug reports](https://github.com/050405yang/ai-novel-studio/issues) and [report vulnerabilities privately](SECURITY.md).

See the [author workflow](docs/author-workflow.md) and [development guide](docs/development/local-development.md) in Chinese.
