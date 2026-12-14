# Building N3RAH BOOK for Android (.apk) via GitHub Cloud Build

This project is pre-configured with **Capacitor** and **GitHub Actions** (`.github/workflows/build-android-apk.yml`) to build a signed, directly installable Android APK:

- **`N3RAH-BOOK-v1.0.0.apk`** — Runs directly on any Android 8+ phone right after downloading and installing.

---

## How the Android APK Works

- **Works Immediately Offline (No Server Required)**: By default, the APK runs N3RAH BOOK's built-in on-device multi-tenant ERP engine using local phone storage (IndexedDB). You can create multiple firms, upload per-firm logos & watermarks, manage inventory/CRM/GST invoices, print or save **4-Copy A4 PDFs directly to `Downloads/N3RAH BOOK/`**, and export/restore JSON backups completely offline.
- **Optional Office / Cloud Server Sync**: On the APK's Login screen, tap **Change Mode** to optionally enter your deployed N3RAH BOOK Cloud or Office LAN server URL (`https://...` or `http://192.168.x.x:3000`).

---

## Build & Download the APK Directly on Your Android Phone

### 1. Push to GitHub
Push this repository to your GitHub repo (`main` or `master` branch):

```bash
git add .
git commit -m "Add Android APK cloud build and standalone mobile engine"
git push origin main
```

### 2. Download the APK on Your Android Phone
1. Open your GitHub repository in **Chrome** on your Android phone (or PC) and tap **Actions**.
2. Open the completed **Build Android APK** workflow run (wait ~2–3 minutes on first run; you can also tap **Run workflow** manually anytime).
3. Scroll to **Artifacts** and download **`N3RAH-BOOK-Android-APK`**.
4. Unzip and tap **`N3RAH-BOOK-v1.0.0.apk`** on your Android phone.
5. If prompted by Android, allow **Install unknown apps** for Chrome / Files, then tap **Install** and open **N3RAH BOOK**!

### 3. Direct One-Tap APK Download via GitHub Releases (No Unzip Needed!)
Push a version tag to attach `N3RAH-BOOK-v1.0.0.apk` directly to your repository's **Releases** page so your phone can download and install the `.apk` in one tap without unzipping:

```bash
git tag v1.0.0
git push origin v1.0.0
```

---

## Optional: Consistent Release Signing Across App Updates

By default, GitHub Actions generates a valid signing key automatically so every APK installs smoothly. If you want future updates to install **over** an existing installation without uninstalling first, generate one keystore locally (`keytool -genkeypair ...`) and add these 4 repository secrets in **GitHub → Settings → Secrets and variables → Actions**:

- `ANDROID_KEYSTORE_BASE64` (base64 of your `.jks` file)
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
