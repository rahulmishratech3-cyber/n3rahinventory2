'use strict';

const { app, BrowserWindow, dialog, Menu, shell } = require('electron');
const http = require('http');
const net = require('net');
const path = require('path');

let mainWindow = null;

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function findAvailablePort(preferredPort) {
  return new Promise((resolve, reject) => {
    const tester = net.createServer();
    tester.unref();
    tester.on('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.on('error', reject);
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const assignedPort = typeof addr === 'object' && addr ? addr.port : 3000;
        fallback.close(() => resolve(assignedPort));
      });
    });
    tester.listen(preferredPort, '127.0.0.1', () => {
      tester.close(() => resolve(preferredPort));
    });
  });
}

function waitForServer(url, timeoutMs = 20000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    function ping() {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          retry();
        }
      });
      req.on('error', retry);
      req.setTimeout(1500, () => {
        req.destroy();
        retry();
      });
    }

    function retry() {
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error('Timed out waiting for N3RAH BOOK local server to start.'));
        return;
      }
      setTimeout(ping, 200);
    }

    ping();
  });
}

async function startEmbeddedServer() {
  const port = await findAvailablePort(3000);
  const appRoot = app.getAppPath();
  const userDataDir = app.getPath('userData');

  process.env.NODE_ENV = 'production';
  process.env.HOST = '127.0.0.1';
  process.env.PORT = String(port);
  process.env.N3RAH_DATA_DIR = path.join(userDataDir, 'data');
  process.env.N3RAH_DIST_DIR = path.join(appRoot, 'dist');
  process.env.N3RAH_ENV_FILE = path.join(userDataDir, '.env');

  const serverBundlePath = path.join(appRoot, 'dist-server', 'server.cjs');
  require(serverBundlePath);

  const serverUrl = `http://127.0.0.1:${port}`;
  await waitForServer(`${serverUrl}/api/health`);
  return serverUrl;
}

function createWindow(serverUrl) {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    title: 'N3RAH BOOK — Multi-Tenant GST Billing & Inventory',
    icon: path.join(app.getAppPath(), 'electron', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: '#f8fafc',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  Menu.setApplicationMenu(null);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(serverUrl);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const serverUrl = await startEmbeddedServer();
      createWindow(serverUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('Failed to launch N3RAH BOOK:', err);
      dialog.showErrorBox('N3RAH BOOK Startup Error', `Unable to start the local N3RAH BOOK server:\n\n${msg}`);
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
