# WizardJS Architecture

A map of the codebase for new contributors: the main components, how they talk to each other, and where to make common changes. For setup and PR rules, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Overview

WizardJS is an Electron app. You type JavaScript or TypeScript in a Monaco editor on the left and the results appear on the right, line by line, about a second after you stop typing. The UI uses no framework: the renderer is plain DOM code driven by one orchestrator class.

Three facts explain most of the code:

- **Almost everything lives in the renderer.** The main process only creates the window, builds the native menu and checks for updates. Editing, running code, tabs, settings and file open/save all happen in the renderer.
- **User code runs in the renderer itself**, through `new Function`, after being rewritten to add loop guards and line tracking. There is no worker, iframe or separate process.
- **All state is in `localStorage`**, under two keys: settings and open tabs.

| Layer | Technology |
|---|---|
| Shell | Electron, Electron Forge with the Vite plugin |
| Editor | Monaco Editor |
| Running code | TypeScript compiler API (transpile and parse), `@babel/code-frame` for error frames |
| Translations | i18next in the renderer, a small JSON reader in the main process |

## Macro components

The app is two processes joined by a narrow preload bridge. Inside the renderer, `WizardJSApp` is the hub: the UI modules call it through callbacks, and it calls the core classes. The core classes do not know about each other.

```mermaid
flowchart TB
  main["Main process<br/>window, native menu, update check"]
  preload["Preload bridge<br/>window.electronAPI"]

  subgraph RENDERER["Renderer process"]
    ui["UI modules<br/>toolbar, tabs, settings panel, output"]
    app["WizardJSApp<br/>orchestrator"]
    core["Core and services<br/>editors, tabs, execution engine, settings"]
    ui -- "user actions" --> app
    app -- "results" --> ui
    app --> core
  end

  storage[("localStorage<br/>settings and open tabs")]

  main <-- "inter-process communication (IPC)" --> preload
  preload <--> app
  core --> storage
```

Read it as three rules:

1. The main process never touches app state. It only sends `menu-*` events down and answers two requests.
2. A user action ends in the same place whatever its source (toolbar button, native menu, keyboard). For most actions that place is a `WizardJSApp` method. Two are handled elsewhere: Clear output calls `clearOutput` in `ui/Output.ts` directly, and opening Settings is handled inside `ui/SettingsPanel.ts`.
3. Persistence goes straight from the renderer to `localStorage`, without passing through the main process.

## What each component does

Paths are relative to `src/`.

| Component | File | Responsibility |
|---|---|---|
| Main entry | `main.ts` | Creates the `BrowserWindow` (context isolation on, Node integration off), builds the translated native menu, registers the two IPC handlers, starts the update check shortly after launch in packaged builds |
| Main translations | `mainI18n.ts` | Reads the same `public/locales` JSON files as the renderer, for menu labels and native dialogs |
| Update checker | `updateChecker.ts` | Asks the GitHub Releases API for the latest version, shows a dialog and opens the release page. It never installs anything |
| Preload bridge | `preload.ts` | Exposes `window.electronAPI`: `getVersion`, `setLanguage` and one `onMenu…` listener per menu event |
| Orchestrator | `renderer/app/WizardJSApp.ts` | Owns one instance of each core class, mounts every UI module, and holds all the actions: run, stop, new, open, save, close tab, switch tab, apply settings, auto-run timer |
| Execution engine | `renderer/core/ExecutionEngine.ts` | Decides whether code is complete enough to run, rewrites it, runs it, and turns errors into code frames. The largest file |
| Editor manager | `renderer/core/EditorManager.ts` | Creates and disposes one Monaco editor per tab and reports content changes |
| Tabs manager | `renderer/core/TabsManager.ts` | Holds each tab's title, content, saved content and dirty flag; saves and restores them |
| Themes | `renderer/core/Themes.ts` | Defines the Monaco themes and the matching UI colours for the rest of the window |
| Monaco config | `renderer/core/MonacoConfig.ts` | Turns Monaco's own diagnostics off and sets compiler options |
| Output | `renderer/ui/Output.ts` | Renders results beside the source line that produced them, with type colouring, errors and security notices |
| Settings panel | `renderer/ui/SettingsPanel.ts` | Binds each control in the panel to `SettingsStore`, and handles opening and closing the panel (button, `Esc`, `⌘,` / `Ctrl+,`) |
| Tabs view | `renderer/ui/TabsView.ts` | Builds the tab strip and the editor/output pane for each tab; handles click to switch, close and add |
| Toolbar | `renderer/ui/Toolbar.ts` | Connects the toolbar buttons to orchestrator callbacks |
| Split resizer | `renderer/ui/SplitResizer.ts` | Drag handle between editor and output |
| Settings store | `renderer/services/SettingsStore.ts` | Loads defaults merged with saved settings; `save` writes a partial update |
| Renderer translations | `renderer/services/I18n.ts` | Starts i18next, fills every element marked `data-i18n` or `data-title-i18n`, and handles the language selector |
| Code guards | `renderer/utils/codeGuards.ts` | Regex checks: balanced brackets, unfinished statements, blocked APIs |
| TS helpers | `renderer/utils/tsHelpers.ts` | `transpileTS` and `createSource`, thin wrappers over the TypeScript compiler |
| Config | `renderer/config/` | `constants.ts` (storage keys, delays, limits, default settings), `types.ts`, and the `electronAPI` type declaration |

The static page structure (toolbar, settings panel, confirm dialog) is in `index.html` at the repository root, and all styling is in `src/index.css`. UI modules find their elements by `id`, so a new control means editing both `index.html` and the module that binds it.

## How things interact

### Startup

```mermaid
sequenceDiagram
  participant M as main.ts
  participant P as preload.ts
  participant A as WizardJSApp
  participant T as TabsManager
  participant E as EditorManager
  participant LS as localStorage

  M->>M: loadTranslations, register IPC handlers
  M->>M: createWindow and createMenu
  M->>P: load preload, expose electronAPI
  M->>A: load index.html, renderer/index.ts runs
  A->>A: new SettingsStore, configureMonaco, registerThemes
  A->>T: restoreTabs
  T->>LS: read wizardjs-tabs
  alt saved tabs exist
    T-->>A: tabs and active tab id
  else first launch
    A->>T: initFirstTab with welcome code
  end
  A->>A: add tab and pane DOM
  A->>E: create one Monaco editor per tab
  A->>A: mount toolbar, resizer, i18n, settings, tabs, shortcuts, menu listeners
  A->>P: setLanguage with saved language
  P->>M: app:set-language, menu rebuilt
```

The editors are created inside a short `setTimeout`, after the tab DOM exists, because Monaco needs a real container element to attach to. The same pattern appears in `newFile`, `openFile` and `switchTo`.

### Typing code and seeing a result

This is the core loop of the app.

```mermaid
sequenceDiagram
  actor U as User
  participant E as EditorManager
  participant A as WizardJSApp
  participant T as TabsManager
  participant X as ExecutionEngine
  participant O as Output

  U->>E: types in Monaco
  E->>A: onContentChange with tab id
  A->>T: update dirty flag
  A->>A: restart auto-run timer (AUTO_RUN_DELAY)
  Note over A: timer fires when typing pauses
  A->>T: persistTabs
  A->>X: isReady(code)?
  alt auto-run on and code looks complete
    A->>O: clearOutput
    A->>X: run(code, sink)
    X-->>A: sink(type, args) for each buffered line
    A->>O: appendOutput or appendSecurity
    O->>O: render values beside their source line
  else incomplete or auto-run off
    Note over A: nothing runs
  end
```

The Run button, `Code > Run` in the menu and `⌘R` / `Ctrl+R` skip the timer and the `isReady` check and call `executeCode` directly.

### Inside `ExecutionEngine.run`

```mermaid
flowchart TD
  start(["run(rawCode, sink)"]) --> danger{"Uses a blocked API?<br/>codeGuards.containsDangerousCode"}
  danger -- yes --> sec["sink security notice, stop"]
  danger -- no --> nobody{"Loop with no body?"}
  nobody -- yes --> err1["sink error with code frame, stop"]
  nobody -- no --> abortPrev["Abort the previous run"]
  abortPrev --> inst1["instrumentConsoleCalls<br/>add the line number to every console call"]
  inst1 --> inst2["instrumentTopLevelExpressions<br/>wrap bare expressions in recordResult(value, line)"]
  inst2 --> ists{"Looks like TypeScript?"}
  ists -- yes --> transpile["transpileTS"]
  ists -- no --> wrap
  transpile --> wrap["wrap<br/>inject the loop guard into while and for loops"]
  wrap --> exec["new Function(console, AbortSignal, recordResult, code)<br/>called with a mock console"]
  exec --> ok{"Threw?"}
  ok -- no --> flush["Flush buffered logs to sink, in order"]
  ok -- yes --> friendly["friendly: map the error back to the user's line,<br/>build a code frame, sink error"]
```

Points that are easy to miss when changing this file:

- **Instrumentation happens before transpiling**, on the user's original text, so line numbers in the output match what the user sees.
- **Simple calls show no result.** `instrumentTopLevelExpressions` leaves a statement alone when it starts with a plain function or method call (see `isVoidFunctionCall`), so a bare `foo()` or `arr.map(...)` prints nothing, even when it returns a value. This avoids a stream of `undefined` for calls made only for their effect. The exceptions are `new` and a short list of built-ins such as `Math.`, `JSON.`, `Array` and `parseInt`.
- **Output is buffered.** The mock console and `recordResult` push into an array; the sink is called only after the user code has finished. A run that throws shows the error and none of the earlier logs.
- **Line numbers travel as the first argument.** `console.log(x)` on line 4 becomes `console.log({__line:4}, x)`, and `Output` uses that number to place the value beside line 4.
- **Execution is synchronous on the UI thread.** While user code is running, timers and click handlers cannot fire. What ends a runaway loop is `__loopGuard`, which throws after a fixed number of iterations, together with the output and time limits checked inside each console call (`MAX_OUTPUT_LINES`, `EXECUTION_TIMEOUT`).
- **The blocked API check is a list of regexes** (`fetch`, `setTimeout`, `localStorage`, `document.`, `window.`, `eval(`, `import`, `require(` and similar). It matches text, including text inside strings and comments. It is a guard against accidents, not a sandbox.

### One action, three entry points

```mermaid
flowchart LR
  btn["Toolbar button<br/>ui/Toolbar"] --> act
  menu["Native menu item<br/>main.ts"] -- "webContents.send menu-*" --> bridge["preload.ts<br/>electronAPI.onMenu..."] --> act
  key["Keydown in the window<br/>WizardJSApp, SettingsPanel"] --> act
  act["WizardJSApp method<br/>executeCode, newFile, openFile, saveFile, stopExecution"]
```

| Action | Toolbar | Native menu accelerator | Renderer keydown |
|---|---|---|---|
| Run | yes | `⌘R` / `Ctrl+R` | `⌘R` / `Ctrl+R` |
| Stop | yes | | `⌘.` / `Ctrl+.` |
| New file | yes | `⌘N` / `Ctrl+N` | |
| New tab | add-tab button | | `⌘T` / `Ctrl+T` |
| Open | yes | `⌘O` / `Ctrl+O` | |
| Save | yes | `⌘S` / `Ctrl+S` | |
| Clear output | yes | `⌘K` / `Ctrl+K` | |
| Settings | yes | | `⌘,` / `Ctrl+,` |

A shortcut handled by a menu accelerator lives in `main.ts`; one handled by keydown lives in the renderer. Check both places before adding a new one.

### Changing a setting

```mermaid
sequenceDiagram
  actor U as User
  participant S as SettingsPanel
  participant St as SettingsStore
  participant LS as localStorage
  participant A as WizardJSApp
  participant E as Monaco editors

  U->>S: changes a control
  S->>St: save(partial)
  St->>LS: write wizardjs-settings
  S->>A: onChange
  A->>St: get
  A->>E: updateOptions on every editor
  A->>A: set --theme-* CSS variables on the page
```

Two settings take a different route. Auto-run only saves, because the timer reads it on its next tick. Compact output calls `Output.setCompactOutput` directly and redraws the open panels.

### Changing the language

This is the only user action that crosses into the main process.

```mermaid
sequenceDiagram
  actor U as User
  participant I as I18n.ts
  participant St as SettingsStore
  participant P as preload.ts
  participant M as main.ts

  U->>I: picks a language
  I->>I: i18next changeLanguage, refill data-i18n elements
  I->>P: electronAPI.setLanguage
  P->>M: app:set-language
  M->>M: loadTranslations, rebuild native menu
  I->>St: save language
```

### Opening and saving files

`openFile` and `saveFile` in `WizardJSApp` use the browser File System Access API (`showOpenFilePicker`, `showSaveFilePicker`) from the renderer. The main process is not involved, and no file handle is kept: a tab remembers only the file name, so every save opens the save dialog again.

## State and persistence

| State | Lives in | Persisted as | Written when |
|---|---|---|---|
| Settings (theme, font, tab size, auto-run, language and so on) | `SettingsStore` | `localStorage` key `wizardjs-settings` | On every change in the settings panel |
| Tabs (title, content, saved content, dirty flag, file name), active tab, tab counter | `TabsManager` | `localStorage` key `wizardjs-tabs` | After each typing pause, on tab switch, open, save, close, and before the window unloads |
| Live editor text | Monaco editors in `EditorManager` | Copied into `TabsManager` by `WizardJSApp.persistTabs` | Same moments as tabs |
| Output lines per tab | Module-level maps in `Output.ts` | Not persisted | Rebuilt on every run |
| Translations | i18next in the renderer, a plain object in `mainI18n.ts` | `public/locales/<lang>/translation.json` | Read at startup and on language change |

The editor text is the source of truth while the app is open; `TabsManager` holds a copy that is refreshed just before each save to `localStorage`. A tab is dirty when its editor text differs from `savedContent`, and that comparison is redone on restore, so unsaved changes survive a restart.

Note that `I18n.ts` creates its own `SettingsStore` instance, separate from the one `WizardJSApp` owns. Both write to the same `localStorage` key.

## Where to change what

| To do this | Touch these |
|---|---|
| Add a setting | `config/types.ts` (`AppSettings`), `config/constants.ts` (`DEFAULT_SETTINGS`), the control in `index.html`, its binding in `ui/SettingsPanel.ts`, and `WizardJSApp.applyEditorSettings` if it affects the editor. Add its label to every locale file |
| Add user-facing text | A key in every `public/locales/*/translation.json`; in HTML use `data-i18n="key"`, in code use `t('key')` from i18next |
| Add a language | A new folder under `public/locales/`, an option in the `language-select` control in `index.html`, and a branch in `resolveLocale` in `mainI18n.ts` |
| Add a theme | `core/Themes.ts` (Monaco theme and UI colours) and an option in the `theme-select` control in `index.html` |
| Add a keyboard shortcut | A menu accelerator in `main.ts` (plus a `menu-*` event in `preload.ts` and a listener in `WizardJSApp.setupMenuListeners`), or a keydown branch in `WizardJSApp.setupKeyboardShortcuts`. Update the README table |
| Add a native menu item | The template in `createMenu` in `main.ts`, with a `menu.*` key in every locale file |
| Change how code is run or guarded | `core/ExecutionEngine.ts` and `utils/codeGuards.ts`; limits are in `config/constants.ts` |
| Change how results look | `ui/Output.ts` for structure, `src/index.css` for styling, `Themes.ts` for the value colours |
| Change tab behaviour | `core/TabsManager.ts` for data, `ui/TabsView.ts` for DOM, `WizardJSApp` for the actions that tie them together |
| Expose a main-process capability to the renderer | An `ipcMain` handler in `main.ts`, a method in `preload.ts`, and its type in `config/electron.d.ts` |

## Suggested reading order

1. `src/renderer/app/WizardJSApp.ts`, top to bottom: the constructor shows how everything is wired, and each method is one user action.
2. `src/main.ts` and `src/preload.ts`: the whole main-process side and the bridge.
3. `src/renderer/core/ExecutionEngine.ts`, starting at `run` and following the calls outward.
4. `src/renderer/ui/Output.ts`: how the engine's results become what the user sees.
5. `index.html`: the element ids the UI modules bind to.
