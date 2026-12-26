import { app, BrowserWindow, Menu, shell, ipcMain } from 'electron';
import path from 'node:path';
import started from 'electron-squirrel-startup';
import { checkForUpdates } from './updateChecker';
import { loadTranslations, t } from './mainI18n';

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

// Packaged: Forge copies the icon to resources/ (extraResource). Dev: project's build/ folder.
const iconPath = app.isPackaged
  ? path.join(process.resourcesPath, 'icon.png')
  : path.join(app.getAppPath(), 'build', 'icon.png');

const createWindow = () => {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    icon: iconPath,
    show: false, // Don't show until ready
  });

  // Show window when ready to prevent visual flash
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // and load the index.html of the app.
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }

  // Open the DevTools in development
  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools();
  }

  // Create application menu
  createMenu();

  return mainWindow;
};

const createMenu = () => {
  const isMac = process.platform === 'darwin';
  
  const template: any[] = [
    ...(isMac ? [{
      label: app.getName(),
      submenu: [
        { role: 'about', label: t('menu.about') },
        { type: 'separator' },
        { role: 'services', label: t('menu.services') },
        { type: 'separator' },
        { role: 'hide', label: t('menu.hide') },
        { role: 'hideothers', label: t('menu.hideOthers') },
        { role: 'unhide', label: t('menu.unhide') },
        { type: 'separator' },
        { role: 'quit', label: t('menu.quit') }
      ]
    }] : []),
    {
      label: t('menu.file'),
      submenu: [
        {
          label: t('menu.new'),
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            // Send message to renderer to create new file
            BrowserWindow.getFocusedWindow()?.webContents.send('menu-new-file');
          }
        },
        {
          label: t('menu.open'),
          accelerator: 'CmdOrCtrl+O',
          click: () => {
            BrowserWindow.getFocusedWindow()?.webContents.send('menu-open-file');
          }
        },
        {
          label: t('menu.save'),
          accelerator: 'CmdOrCtrl+S',
          click: () => {
            BrowserWindow.getFocusedWindow()?.webContents.send('menu-save-file');
          }
        },
        { type: 'separator' },
        isMac ? { role: 'close', label: t('menu.close') } : { role: 'quit', label: t('menu.quit') }
      ]
    },
    {
      label: t('menu.edit'),
      submenu: [
        { role: 'undo', label: t('menu.undo') },
        { role: 'redo', label: t('menu.redo') },
        { type: 'separator' },
        { role: 'cut', label: t('menu.cut') },
        { role: 'copy', label: t('menu.copy') },
        { role: 'paste', label: t('menu.paste') },
        ...(isMac ? [
          { role: 'pasteAndMatchStyle', label: t('menu.pasteAndMatchStyle') },
          { role: 'delete', label: t('menu.delete') },
          { role: 'selectAll', label: t('menu.selectAll') },
          { type: 'separator' },
          {
            label: t('menu.speech'),
            submenu: [
              { role: 'startSpeaking', label: t('menu.startSpeaking') },
              { role: 'stopSpeaking', label: t('menu.stopSpeaking') }
            ]
          }
        ] : [
          { role: 'delete', label: t('menu.delete') },
          { type: 'separator' },
          { role: 'selectAll', label: t('menu.selectAll') }
        ])
      ]
    },
    {
      label: t('menu.code'),
      submenu: [
        {
          label: t('menu.run'),
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            BrowserWindow.getFocusedWindow()?.webContents.send('menu-run-code');
          }
        },
        {
          label: t('menu.clearOutput'),
          accelerator: 'CmdOrCtrl+K',
          click: () => {
            BrowserWindow.getFocusedWindow()?.webContents.send('menu-clear-output');
          }
        }
      ]
    },
    {
      label: t('menu.view'),
      submenu: [
        { role: 'reload', label: t('menu.reload') },
        { role: 'forceReload', label: t('menu.forceReload') },
        { role: 'toggleDevTools', label: t('menu.toggleDevTools') },
        { type: 'separator' },
        { role: 'resetZoom', label: t('menu.resetZoom') },
        { role: 'zoomIn', label: t('menu.zoomIn') },
        { role: 'zoomOut', label: t('menu.zoomOut') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.toggleFullscreen') }
      ]
    },
    {
      label: t('menu.window'),
      submenu: [
        { role: 'minimize', label: t('menu.minimize') },
        { role: 'close', label: t('menu.close') },
        ...(isMac ? [
          { type: 'separator' },
          { role: 'front', label: t('menu.front') },
          { type: 'separator' },
          { role: 'window', label: t('menu.window') }
        ] : [
          { role: 'close', label: t('menu.close') }
        ])
      ]
    },
    {
      role: 'help',
      label: t('menu.help'),
      submenu: [
        {
          label: t('menu.aboutWizardJS'),
          click: () => {
            BrowserWindow.getFocusedWindow()?.webContents.send('menu-about');
          }
        },
        {
          label: t('menu.checkForUpdates'),
          click: () => checkForUpdates({ interactive: true }),
        },
        { type: 'separator' },
        {
          label: t('menu.reportBug'),
          click: async () => {
            await shell.openExternal('https://github.com/FranciscoJBrito/WizardJS/issues/new?template=bug_report.yml');
          }
        },
        {
          label: t('menu.askQuestion'),
          click: async () => {
            await shell.openExternal('https://github.com/FranciscoJBrito/WizardJS/discussions');
          }
        },
        {
          label: t('menu.supportProject'),
          click: async () => {
            await shell.openExternal('https://buymeacoffee.com/franciscoBrito');
          }
        },
        { type: 'separator' },
        {
          label: t('menu.learnMore'),
          click: async () => {
            await shell.openExternal('https://github.com/FranciscoJBrito/WizardJS');
          }
        }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
};

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.on('ready', () => {
  loadTranslations();
  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.on('app:set-language', (_event, language: unknown) => {
    if (typeof language === 'string') {
      loadTranslations(language);
      createMenu();
    }
  });

  createWindow();

  if (app.isPackaged) {
    setTimeout(() => checkForUpdates(), 3000);
  }
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
