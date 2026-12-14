# Building N3RAH BOOK for Windows (.exe) via GitHub Cloud Build

This project is pre-configured for **GitHub Actions Cloud Build** (`windows-latest`, Node.js 22 LTS, Electron + `electron-builder`). Every cloud build generates two ready-to-run Windows 64-bit executables:

- **`N3RAH-BOOK-Setup-1.0.0.exe`** — Standard Windows Installer (custom install folder, Desktop & Start Menu shortcuts, full Windows Uninstaller).
- **`N3RAH-BOOK-Portable-1.0.0.exe`** — Portable single-file `.exe` (runs directly without installation).

---

## Step-by-Step: Cloud Build on GitHub (No Windows Build Tools Needed)

### 1. Create a GitHub Repository & Push This Project
Export/download this project (or push directly from your workspace) to a new GitHub repository:

```bash
git init
git add .
git commit -m "Initial commit: N3RAH BOOK multi-tenant ERP"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo-name>.git
git push -u origin main
```

> Note: Local runtime data (`.data/`) and `.env` files are automatically excluded by `.gitignore`.

### 2. Automatic Build & Download from GitHub Actions
1. Open your repository on GitHub and click the **Actions** tab.
2. You will see **Build Windows EXE** running automatically on your push to `main` (or click **Build Windows EXE** → **Run workflow** at any time to trigger a manual build).
3. Wait ~2–3 minutes for the Windows runner to complete type-checking, frontend/server bundling, and Electron packaging.
4. Click the completed workflow run and download **`N3RAH-BOOK-Windows-EXE`** under **Artifacts**.
5. Unzip and run **`N3RAH-BOOK-Setup-1.0.0.exe`** (or **`N3RAH-BOOK-Portable-1.0.0.exe`**) on any Windows 10/11 PC.

### 3. Optional: Publish a Permanent GitHub Release
To automatically create a versioned **GitHub Release** with both `.exe` installers attached on the Releases page, push a `v*` tag:

```bash
git tag v1.0.0
git push origin v1.0.0
```

---

## Optional: Build Locally on Any Windows PC

If you ever prefer building offline on a Windows machine with **Node.js 22 LTS**:

```powershell
npm install
npm install --no-save electron electron-builder
npm run build:exe
```

Your installers will be created inside the `release\` folder.

---

## Data Storage & Optional Configuration on Windows

- **Multi-Tenant Database Storage**: Every firm's isolated database, logo, watermark, and PostgreSQL sync configuration is automatically saved outside the app install folder in:
  - `%APPDATA%\N3RAH BOOK\data\tenants.json`
  - `%APPDATA%\N3RAH BOOK\data\tenants\<firm-id>.json`
  Your data stays safe across app upgrades.
- **Optional AI Features (GST Taxpayer Lookup & AI PO Parser)**: Create a plain text file at:
  `%APPDATA%\N3RAH BOOK\.env`
  with:
  ```env
  GEMINI_API_KEY=your_gemini_api_key_here
  ```
  and restart N3RAH BOOK.
