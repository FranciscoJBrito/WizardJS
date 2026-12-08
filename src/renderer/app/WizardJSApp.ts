import { SettingsStore } from "../services/SettingsStore";
import { configureMonaco } from "../core/MonacoConfig";
import { registerThemes, getThemeUIColors } from "../core/Themes";
import { EditorManager } from "../core/EditorManager";
import { TabsManager } from "../core/TabsManager";
import { mountSettingsUI } from "../ui/SettingsPanel";
import { mountToolbar } from "../ui/Toolbar";
import { mountSplitResizer } from "../ui/SplitResizer";
import {
  addPaneDom,
  addTabDom,
  mountTabsHandlers,
  removeTabDom,
  switchTo,
  updateTabDirty,
} from "../ui/TabsView";
import { appendOutput, clearOutput, appendSecurity } from "../ui/Output";
import { AUTO_RUN_DELAY } from "../config/constants";
import { ExecutionEngine } from "../core/ExecutionEngine";
import type { ElectronAPI } from "../config/electron";
import "../config/electron.d.ts";
import { mountLanguageHandler } from "../services/I18n";
import { t } from "i18next";

export class WizardJSApp {
  private store = new SettingsStore();
  private editors = new EditorManager(() => this.store.get());
  private tabs = new TabsManager();
  private engine = new ExecutionEngine();
  private autoRunTimeout = new Map<string, any>();

  constructor() {
    configureMonaco();
    registerThemes();
    
    // Configurar callback global para auto-run en todos los editores
    this.editors.setOnContentChange((tabId) => {
      this.updateDirtyState(tabId);
      this.scheduleAutoRun(tabId);
    });

    const restored = this.tabs.restoreTabs();
    if (restored) {
      for (const { id, data } of restored.tabs) {
        addTabDom(id, data.title);
        addPaneDom(id);
        updateTabDirty(id, this.tabs.get(id)?.isDirty ?? false);
      }
      setTimeout(() => {
        for (const { id, data } of restored.tabs) {
          this.editors.create(id, data.content);
        }
        this.switchTo(restored.activeTabId);
        this.applyEditorSettings();
      }, 10);
    } else {
      const first = this.tabs.initFirstTab(this.getWelcomeCode());
      addTabDom(first, "Untitled-1");
      addPaneDom(first);
      setTimeout(() => {
        this.editors.create(first, this.tabs.get(first)!.content);
        this.switchTo(first);
        this.applyEditorSettings();
      }, 10);
    }

    mountToolbar(
      () => this.executeCode(),
      () => clearOutput(this.tabs.active()),
      () => this.newFile(),
      () => this.openFile(),
      () => this.saveFile(),
      () => this.stopExecution()
    );
    
    // Inicializar split resizer (usa event delegation, funciona con elementos dinámicos)
    mountSplitResizer();
    mountLanguageHandler();
    mountSettingsUI(this.store, () => this.applyEditorSettings());
    mountTabsHandlers(
      this.tabs,
      this.editors,
      (id) => this.switchTo(id),
      (id) => this.closeTab(id)
    );
    this.setupKeyboardShortcuts();
    this.setupMenuListeners();

    window.addEventListener("beforeunload", () => {
      this.persistTabs();
    });
  }

  private setupMenuListeners() {
    const api = window.electronAPI;
    if (!api) return; // No disponible fuera de Electron
    
    api.onMenuNewFile(() => this.newFile());
    api.onMenuOpenFile(() => this.openFile());
    api.onMenuSaveFile(() => this.saveFile());
    api.onMenuRunCode(() => this.executeCode());
    api.onMenuClearOutput(() => clearOutput(this.tabs.active()));
    api.onMenuAbout(() => this.showAbout(api));
  }

  private async showAbout(api: ElectronAPI) {
    const version = await api.getVersion();
    alert(`WizardJS v${version}\n\nThe Ultimate JavaScript & TypeScript Playground\n\n${t('createdBy')}`);
  }

  private applyEditorSettings() {
    const s = this.store.get();
    const lineHeight = 24;

    this.editors.forEach((e) => {
      e.updateOptions({
        theme: s.theme,
        fontSize: s.fontSize,
        fontFamily: s.fontFamily,
        lineHeight: lineHeight,
        wordWrap: s.wordWrap ? "on" : "off",
        minimap: { enabled: s.minimap },
        lineNumbers: s.lineNumbers ? "on" : "off",
      });
      // Indentation is a model option: editor-level tabSize doesn't affect open documents
      e.getModel()?.updateOptions({ tabSize: s.tabSize, insertSpaces: true });
    });

    const tc = getThemeUIColors(s.theme);
    const root = document.documentElement;
    root.style.setProperty("--theme-bg", tc.background);
    root.style.setProperty("--theme-fg", tc.foreground);
    root.style.setProperty("--theme-border", tc.border);
    root.style.setProperty("--theme-line-number", tc.lineNumber);
    root.style.setProperty("--theme-panel-bg", tc.panelBg);
    root.style.setProperty("--theme-hover-bg", tc.hoverBg);
    root.style.setProperty("--theme-string", tc.string);
    root.style.setProperty("--theme-number", tc.number);
    root.style.setProperty("--theme-boolean", tc.boolean);
    root.style.setProperty("--theme-nullish", tc.nullish);
    root.style.setProperty("--theme-object", tc.object);
    root.style.setProperty("--theme-func", tc.func);
    root.style.setProperty("--theme-result", tc.result);
    root.style.setProperty("--theme-error", tc.error);
    root.style.setProperty("--theme-warning", tc.warning);
    root.style.setProperty("--theme-info", tc.info);
    root.style.setProperty("--theme-security", tc.security);
    root.style.setProperty("--theme-security-bg", tc.securityBg);
    root.style.setProperty("--theme-error-bg", tc.errorBg);

    document.querySelectorAll(".output-container").forEach((el) => {
      const h = el as HTMLElement;
      h.style.setProperty("--editor-font-family", `"${s.fontFamily}", monospace`);
      h.style.setProperty("--editor-font-size", `${s.fontSize}px`);
      h.style.setProperty("--editor-line-height", `${lineHeight}px`);
    });
  }

  private scheduleAutoRun(tabId: string) {
    const t = this.autoRunTimeout.get(tabId);
    if (t) clearTimeout(t);
    const handle = setTimeout(() => {
      const ed = this.editors.get(tabId);
      if (!ed) return;
      const code = ed.getValue();
      this.persistTabs();
      if (this.store.get().autoRunEnabled && this.engine.isReady(code))
        this.executeCode();
    }, AUTO_RUN_DELAY);
    this.autoRunTimeout.set(tabId, handle);
  }

  private updateDirtyState(tabId: string) {
    const td = this.tabs.get(tabId);
    const ed = this.editors.get(tabId);
    if (!td || !ed) return;
    const isDirty = ed.getValue() !== td.savedContent;
    if (td.isDirty !== isDirty) {
      this.tabs.set(tabId, { isDirty });
      updateTabDirty(tabId, isDirty);
    }
  }

  private markClean(tabId: string) {
    const ed = this.editors.get(tabId);
    const content = ed ? ed.getValue() : "";
    this.tabs.set(tabId, { isDirty: false, savedContent: content });
    updateTabDirty(tabId, false);
  }

  private persistTabs() {
    // Sync editor content to tab data before persisting
    for (const id of this.tabs.allIds()) {
      const ed = this.editors.get(id);
      if (ed) this.tabs.set(id, { content: ed.getValue() });
    }
    this.tabs.persistTabs();
  }

  private switchTo(id: string) {
    this.tabs.setActive(id);
    switchTo(id);
    setTimeout(() => {
      this.editors.get(id)?.layout?.();
      this.applyEditorSettings();
    }, 50);
    this.persistTabs();
  }

  private newFile() {
    const id = this.tabs.create();
    addTabDom(id, `Untitled-${id.split("-")[1]}`);
    addPaneDom(id);
    setTimeout(() => {
      this.editors.create(id, "");
      this.switchTo(id);
      this.persistTabs();
    }, 50);
  }

  private async closeTab(id: string) {
    if (this.tabs.size() <= 1) return;
    const td = this.tabs.get(id);
    if (td?.isDirty) {
      const result = await this.showCloseConfirm(
        t('saveChangesConfirm', { title: td.title })
      );
      // Keep the tab open if the user cancels, or cancels/fails the save dialog
      if (result === "cancel" || (result === "save" && !(await this.saveFile(id)))) {
        this.editors.get(this.tabs.active())?.focus();
        return;
      }
    }
    this.editors.dispose(id);
    this.tabs.remove(id);
    removeTabDom(id);
    if (this.tabs.active() === id) {
      const rest = this.tabs.allIds();
      if (rest.length) this.switchTo(rest[0]);
    }
    this.persistTabs();
    this.editors.get(this.tabs.active())?.focus();
  }

  private showCloseConfirm(message: string): Promise<"save" | "dontsave" | "cancel"> {
    return new Promise((resolve) => {
      const overlay = document.getElementById("confirmDialog")!;
      const msgEl = document.getElementById("confirmMessageText")!;
      const saveBtn = document.getElementById("confirmSave")!;
      const dontSaveBtn = document.getElementById("confirmDontSave")!;
      const cancelBtn = document.getElementById("confirmCancel")!;
      const subtitleEl = document.getElementById("confirmSubtitle")!;
      msgEl.textContent = message;
      subtitleEl.textContent = t('changesWillBeLost');
      saveBtn.textContent = t('save');
      dontSaveBtn.textContent = t('dontSave');
      cancelBtn.textContent = t('cancel');
      overlay.style.display = "flex";
      const cleanup = (result: "save" | "dontsave" | "cancel") => {
        overlay.style.display = "none";
        saveBtn.removeEventListener("click", onSave);
        dontSaveBtn.removeEventListener("click", onDontSave);
        cancelBtn.removeEventListener("click", onCancel);
        resolve(result);
      };
      const onSave = () => cleanup("save");
      const onDontSave = () => cleanup("dontsave");
      const onCancel = () => cleanup("cancel");
      saveBtn.addEventListener("click", onSave);
      dontSaveBtn.addEventListener("click", onDontSave);
      cancelBtn.addEventListener("click", onCancel);
      saveBtn.focus();
    });
  }

  private executeCode() {
    const ed = this.editors.get(this.tabs.active());
    if (!ed) return;
    const code = ed.getValue();
    clearOutput(this.tabs.active());
    this.engine.run(code, (type, args) => {
      if (type === "security")
        appendSecurity(this.tabs.active(), String(args[0]));
      else appendOutput(this.tabs.active(), type, args);
    });
  }

  private stopExecution() {
    this.engine.abort();
    appendSecurity(this.tabs.active(), t('executionStoppedByUser'));
  }

  private async openFile() {
    try {
      // File System Access API
      const [fileHandle] = await (window as any).showOpenFilePicker({
        types: [
          {
            description: "JavaScript/TypeScript Files",
            accept: {
              "text/javascript": [".js", ".mjs"],
              "text/typescript": [".ts", ".tsx"],
            },
          },
          {
            description: "All Files",
            accept: { "*/*": [] },
          },
        ],
        multiple: false,
      });
      const file = await fileHandle.getFile();
      const content = await file.text();
      const name = file.name;

      // Crear nuevo tab con el contenido del archivo
      const id = this.tabs.create();
      this.tabs.set(id, { title: name, content, isDirty: false, file: name, savedContent: content });
      addTabDom(id, name);
      addPaneDom(id);
      setTimeout(() => {
        this.editors.create(id, content);
        this.switchTo(id);
        // Actualizar título del tab en el DOM
        const tabEl = document.querySelector(`[data-tab-id="${id}"].tab .tab-title`);
        if (tabEl) tabEl.textContent = name;
        this.persistTabs();
      }, 50);
    } catch (err: any) {
      // Usuario canceló o error
      if (err.name !== "AbortError") {
        console.error("Error opening file:", err);
      }
    }
  }

  /** Saves the given tab (the active one by default). Resolves to false if cancelled or failed. */
  private async saveFile(tabId: string = this.tabs.active()): Promise<boolean> {
    const ed = this.editors.get(tabId);
    const td = this.tabs.get(tabId);
    if (!ed || !td) return false;

    const content = ed.getValue();
    const suggestedName = td.file || td.title || "untitled.ts";

    try {
      const fileHandle = await (window as any).showSaveFilePicker({
        suggestedName,
        types: [
          {
            description: "TypeScript File",
            accept: { "text/typescript": [".ts"] },
          },
          {
            description: "JavaScript File",
            accept: { "text/javascript": [".js"] },
          },
        ],
      });
      const writable = await fileHandle.createWritable();
      await writable.write(content);
      await writable.close();

      // Actualizar estado del tab
      const fileName = fileHandle.name;
      this.tabs.set(tabId, { title: fileName, file: fileName, isDirty: false });
      this.markClean(tabId);

      // Actualizar título en el DOM
      const tabEl = document.querySelector(`[data-tab-id="${tabId}"].tab .tab-title`);
      if (tabEl) tabEl.textContent = fileName;
      this.persistTabs();
      return true;
    } catch (err: any) {
      if (err.name !== "AbortError") {
        console.error("Error saving file:", err);
      }
      return false;
    }
  }
  private setupKeyboardShortcuts() {
    document.addEventListener("keydown", (e) => {
      const isMac = navigator.platform.toUpperCase().includes("MAC");
      const cmdOrCtrl = isMac ? e.metaKey : e.ctrlKey;
      if (cmdOrCtrl && e.key === "r") {
        e.preventDefault();
        this.executeCode();
      } else if (cmdOrCtrl && e.key === "t") {
        e.preventDefault();
        this.newFile();
      } else if (cmdOrCtrl && e.key === ".") {
        e.preventDefault();
        this.stopExecution();
      }
    });
  }

  private getWelcomeCode() {
    return `// Welcome to WizardJS! 🧙‍♂️
// Write JavaScript or TypeScript and see results instantly

function greet(name: string): string {
  return \`Hello, \${name}! Welcome to WizardJS.\`;
}

const message = greet("Developer");
console.log(message);

// Try editing this code - it runs automatically!
const numbers = [1, 2, 3, 4, 5];
const doubled = numbers.map(n => n * 2);
doubled`;
  }
}
