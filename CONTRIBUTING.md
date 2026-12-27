# Contributing to WizardJS

Thanks for your interest in contributing! Bug reports, ideas, translations and code are all welcome.

## Reporting bugs and requesting features

- Search the [existing issues](https://github.com/FranciscoJBrito/WizardJS/issues) first to avoid duplicates.
- Open a new issue using the **Bug report** or **Feature request** template.
- For questions or open-ended ideas, use [Discussions](https://github.com/FranciscoJBrito/WizardJS/discussions).

## Branches

- **`develop`** is the default branch, and all pull requests go there.
- **`main`** only contains released versions. It's updated from `develop` when a new version is published.

## Development setup

**Prerequisites:** Node.js 22 (the version in [`.nvmrc`](.nvmrc)) and npm.

```bash
git clone https://github.com/<your-username>/WizardJS.git
cd WizardJS
nvm use        # or `fnm use`, picks up .nvmrc
npm install
npm run dev
```

Before opening a pull request, check that your changes don't add TypeScript or lint errors:

```bash
npx tsc --noEmit
npm run lint
```

To test a packaged build: `npm run package` (output in `out/`).

### App icons

The icons in `build/` are generated from `build-asset/icon.png` (1024×1024). If the logo changes, regenerate them:

```bash
# icon.png and icon.ico (ImageMagick)
magick build-asset/icon.png -resize 512x512 build/icon.png
magick build-asset/icon.png -define icon:auto-resize=256,128,64,48,32,16 build/icon.ico

# icon.icns (macOS only)
mkdir icon.iconset
for s in 16 32 128 256 512; do
  sips -z $s $s build-asset/icon.png --out icon.iconset/icon_${s}x${s}.png
  sips -z $((s*2)) $((s*2)) build-asset/icon.png --out icon.iconset/icon_${s}x${s}@2x.png
done
iconutil -c icns icon.iconset -o build/icon.icns && rm -r icon.iconset
```

## Pull requests

1. Fork the repository and create a branch from `develop`:
   `git checkout -b fix/short-description develop`
2. Keep each PR focused on a single fix or feature.
3. Write commit messages in English. The [Conventional Commits](https://www.conventionalcommits.org/) style is preferred (`fix: ...`, `feat: ...`, `docs: ...`).
4. Open the PR against `develop`, fill in the template and link the related issue (`Closes #123`).

## Code guidelines

- Code, comments and commit messages are in **English**.
- Every user-facing text must be translated: add the key to **all** files in `public/locales/` (`en`, `es`, `de`, `de_CH`). If you don't speak a language, add the English text and mention it in the PR so someone can help.
- Follow the existing structure in `src/renderer/` (`core/`, `ui/`, `services/`, `utils/`). [ARCHITECTURE.md](ARCHITECTURE.md) explains what each part does and how they work together.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
