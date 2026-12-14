# N3RAH BOOK

Multi-tenant Indian GST Billing, Inventory, CRM & Manufacturing ERP for **Web**, **Windows Desktop (`.exe`)**, and **Android (`.apk`)**.

## Key Capabilities
- **Multi-Tenant Firm Workspaces & Login/Logout**: Create and switch between isolated firms with separate user accounts, roles, inventory, invoices, CRM contacts, and PostgreSQL sync settings.
- **GST Tax Invoices (4-Copy A4 Print & Vector PDF)**: Print or save all four A4 copies (*Original for Recipient*, *Duplicate for Transporter*, *Triplicate for Supplier*, *Extra Copy*) with per-firm custom logo, adjustable-opacity watermark, and compact UPI payment QR code.
- **CRM & GST Taxpayer Lookup**: Auto-fetch party details by GSTIN or party name.
- **Live PostgreSQL Sync & Snapshots**: Two-way PostgreSQL sync plus offline SQL and JSON backup/restore.

## Cloud Build Windows `.exe` & Android `.apk` via GitHub Actions

Push this repository to GitHub (`main` branch) and open the **Actions** tab to download ready-to-install builds automatically:

1. **Windows Desktop Installer (`.exe`)** — Workflow: **Build Windows EXE**
   - Outputs `N3RAH-BOOK-Setup-1.0.0.exe` and `N3RAH-BOOK-Portable-1.0.0.exe`.
   - Details: [WINDOWS_EXE_BUILD.md](./WINDOWS_EXE_BUILD.md)
2. **Android Phone App (`.apk`)** — Workflow: **Build Android APK**
   - Outputs signed `N3RAH-BOOK-v1.0.0.apk` with built-in offline on-device ERP storage plus optional Office/Cloud server connection.
   - Details: [ANDROID_APK_BUILD.md](./ANDROID_APK_BUILD.md)
3. **One-Tap GitHub Releases**: Push a version tag (`git tag v1.0.0 && git push origin v1.0.0`) to publish both the Windows `.exe` installers and the Android `.apk` directly to your repository's **Releases** page.

## Local Development

```bash
npm install
npm run dev
```

App runs on `http://localhost:3000`.
