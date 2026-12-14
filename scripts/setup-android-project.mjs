#!/usr/bin/env node
/**
 * Configures the generated Capacitor Android project with:
 *  1. N3Rah Book launcher icons across all Android mipmap densities
 *  2. Custom MainActivity.java exposing a safe Downloads + PrintManager bridge
 *  3. AndroidManifest.xml cleartext LAN support + legacy Android 9 download permission
 *  4. Release APK signing config in app/build.gradle so the built APK installs directly on any phone
 */
import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const androidDir = path.join(rootDir, 'android');
const appDir = path.join(androidDir, 'app');
const resDir = path.join(appDir, 'src', 'main', 'res');
const manifestPath = path.join(appDir, 'src', 'main', 'AndroidManifest.xml');
const buildGradlePath = path.join(appDir, 'build.gradle');
const mainActivityPath = path.join(
  appDir,
  'src',
  'main',
  'java',
  'com',
  'n3rah',
  'book',
  'MainActivity.java',
);

if (!fs.existsSync(appDir)) {
  console.error('Android project directory not found. Run "npx cap add android" first.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 1. Apply N3Rah Book app logo to all Android launcher icon densities
// ---------------------------------------------------------------------------
const logoCandidates = [
  path.join(rootDir, 'electron', 'icon.png'),
  path.join(rootDir, 'public', 'assets', 'aistudio', 'Gemini_Generated_Image_ptslosptslosptsl_44b2e386.png'),
];
const logoSource = logoCandidates.find((p) => fs.existsSync(p));
if (logoSource) {
  const mipmapDirs = [
    'mipmap-mdpi',
    'mipmap-hdpi',
    'mipmap-xhdpi',
    'mipmap-xxhdpi',
    'mipmap-xxxhdpi',
  ];
  for (const dirName of mipmapDirs) {
    const targetDir = path.join(resDir, dirName);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const fileName of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
      fs.copyFileSync(logoSource, path.join(targetDir, fileName));
    }
  }
  const valuesDir = path.join(resDir, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  const bgColorsPath = path.join(valuesDir, 'ic_launcher_background.xml');
  fs.writeFileSync(
    bgColorsPath,
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FFFFFF</color>\n</resources>\n`,
    'utf-8',
  );
  const drawableBgPath = path.join(resDir, 'drawable', 'ic_launcher_background.xml');
  if (fs.existsSync(drawableBgPath)) {
    fs.writeFileSync(
      drawableBgPath,
      `<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">\n    <solid android:color="#FFFFFF" />\n</shape>\n`,
      'utf-8',
    );
  }
  console.log('✓ Applied N3Rah Book launcher icons across Android mipmap densities.');
} else {
  console.warn('! Logo PNG not found; keeping default Capacitor icon.');
}

// ---------------------------------------------------------------------------
// 2. Write MainActivity.java with safe Downloads (MediaStore) + Print bridge
// ---------------------------------------------------------------------------
fs.mkdirSync(path.dirname(mainActivityPath), { recursive: true });
const mainActivityJava = `package com.n3rah.book;

import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import com.getcapacitor.BridgeActivity;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

public class MainActivity extends BridgeActivity {
    private static final Set<String> ALLOWED_MIMES = new HashSet<>(Arrays.asList(
        "application/pdf",
        "application/json",
        "text/sql",
        "text/csv",
        "text/plain"
    ));

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new N3rahAndroidBridge(), "N3rahAndroid");
        }
    }

    private class N3rahAndroidBridge {
        @JavascriptInterface
        public boolean saveFile(String base64Data, String rawFilename, String rawMimeType) {
            try {
                if (base64Data == null || base64Data.isEmpty()) return false;
                String safeName = (rawFilename == null ? "n3rah_file" : rawFilename)
                    .replaceAll("[^A-Za-z0-9._-]", "_");
                if (safeName.isEmpty() || safeName.startsWith(".")) {
                    safeName = "n3rah_export";
                }
                String mime = (rawMimeType != null && ALLOWED_MIMES.contains(rawMimeType))
                    ? rawMimeType
                    : "application/octet-stream";

                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, mime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/N3RAH BOOK");
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                        if (out == null) return false;
                        out.write(bytes);
                        out.flush();
                    }
                } else {
                    File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    File targetDir = new File(downloads, "N3RAH BOOK");
                    if (!targetDir.exists()) targetDir.mkdirs();
                    File outFile = new File(targetDir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                }

                final String display = safeName;
                runOnUiThread(() -> Toast.makeText(
                    MainActivity.this,
                    "Saved to Downloads/N3RAH BOOK/" + display,
                    Toast.LENGTH_LONG
                ).show());
                return true;
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(
                    MainActivity.this,
                    "Save failed: " + e.getMessage(),
                    Toast.LENGTH_SHORT
                ).show());
                return false;
            }
        }

        @JavascriptInterface
        public void printPage() {
            runOnUiThread(() -> {
                WebView webView = bridge != null ? bridge.getWebView() : null;
                if (webView == null) return;
                PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                if (printManager == null) return;
                PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter("N3RAH_BOOK_Invoice_A4");
                PrintAttributes attrs = new PrintAttributes.Builder()
                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                    .build();
                printManager.print("N3RAH BOOK Tax Invoice (A4)", adapter, attrs);
            });
        }
    }
}
`;
fs.writeFileSync(mainActivityPath, mainActivityJava, 'utf-8');
console.log('✓ Configured MainActivity.java with Android Downloads & A4 PrintManager bridge.');

// ---------------------------------------------------------------------------
// 3. Patch AndroidManifest.xml (cleartext LAN support + legacy Android 9 perm)
// ---------------------------------------------------------------------------
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf-8');
  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="true"',
    );
  }
  if (!manifest.includes('WRITE_EXTERNAL_STORAGE')) {
    manifest = manifest.replace(
      '<uses-permission android:name="android.permission.INTERNET" />',
      '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />',
    );
  }
  fs.writeFileSync(manifestPath, manifest, 'utf-8');
  console.log('✓ Patched AndroidManifest.xml.');
}

// ---------------------------------------------------------------------------
// 4. Patch android/app/build.gradle for signed release APK generation
// ---------------------------------------------------------------------------
if (fs.existsSync(buildGradlePath)) {
  let gradle = fs.readFileSync(buildGradlePath, 'utf-8');
  if (!gradle.includes('N3RAH_KEYSTORE_PATH')) {
    const signingBlock = `
    signingConfigs {
        release {
            def ksPath = System.getenv("N3RAH_KEYSTORE_PATH")
            if (ksPath != null && !ksPath.isEmpty()) {
                storeFile file(ksPath)
                storePassword System.getenv("N3RAH_KEYSTORE_PASSWORD")
                keyAlias System.getenv("N3RAH_KEY_ALIAS")
                keyPassword System.getenv("N3RAH_KEY_PASSWORD")
            }
        }
    }
`;
    gradle = gradle.replace('buildTypes {', `${signingBlock}\n    buildTypes {`);
    const releaseSigningSnippet = `def ksPath = System.getenv("N3RAH_KEYSTORE_PATH")\n            if (ksPath != null && !ksPath.isEmpty()) {\n                signingConfig signingConfigs.release\n            }`;
    if (/release\s*\{([\s\S]*?)minifyEnabled\s+false/.test(gradle)) {
      gradle = gradle.replace(
        /release\s*\{([\s\S]*?)minifyEnabled\s+false/,
        `release {$1minifyEnabled false\n            ${releaseSigningSnippet}`,
      );
    } else {
      gradle = gradle.replace(
        /(buildTypes\s*\{[\s\S]*?release\s*\{)/,
        `$1\n            ${releaseSigningSnippet}`,
      );
    }
    fs.writeFileSync(buildGradlePath, gradle, 'utf-8');
    console.log('✓ Configured release APK signing in android/app/build.gradle.');
  }
}
